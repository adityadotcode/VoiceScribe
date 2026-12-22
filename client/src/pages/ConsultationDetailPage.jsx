/**
 * ConsultationDetailPage — Phase 3C.1 / Phase 5C / Phase 5E / Phase 6B
 *
 * Phase 6B adds:
 *   - "Export PDF" action for effective approved consultations (approved + not superseded).
 *   - Fetches patient demographics (apiGetPatient) in parallel with the consultation
 *     load so the PDF can include name, DOB, sex, and medical record ID.
 *   - Uses generateConsultationPdf() from services/pdfExport.js (jsPDF, client-side).
 *   - Approved corrections are exportable; superseded originals are not.
 *   - Export does not mutate any consultation data.
 */

import { useEffect, useReducer, useState, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiGetConsultation, apiCreateCorrection, apiApproveConsultation } from '../services/api/consultations.js';
import { apiGetPatient } from '../services/api/patients.js';
import { generateConsultationPdf } from '../services/pdfExport.js';
import ChangeSummaryPanel from '../components/consultation/ChangeSummaryPanel.jsx';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric',
  });
}

function formatDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

const ENCOUNTER_LABELS = {
  in_person:    'In person',
  telemedicine: 'Telemedicine',
  upload:       'File upload',
};

const LANG_LABELS = {
  'en-IN': 'English (India)',
  'hi-IN': 'Hindi',
  'en-US': 'English (US)',
  'en-GB': 'English (UK)',
};

const SPEAKER_META = {
  spk_0: 'Speaker A',
  spk_1: 'Speaker B',
};

function FieldRow({ label, value }) {
  if (!value && value !== 0) return null;
  return (
    <div className="cd-field-row">
      <dt className="cd-field-label">{label}</dt>
      <dd className="cd-field-value">{value}</dd>
    </div>
  );
}

function ListField({ label, items }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="cd-field-row cd-field-row--wide">
      <dt className="cd-field-label">{label}</dt>
      <dd className="cd-field-value">
        <ul className="cd-inline-list">
          {items.filter(Boolean).map((item, i) => (
            <li key={i} className="cd-inline-item">{item}</li>
          ))}
        </ul>
      </dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CorrectionEditor — inline note edit form (Phase 5C)
// ---------------------------------------------------------------------------
/**
 * Reducer for the mutable correction note fields.
 * Each action targets a single field by name.
 */
function noteReducer(state, action) {
  switch (action.type) {
    case 'SET_STRING':
      return { ...state, [action.field]: action.value };
    case 'SET_ARRAY': {
      // Store comma-separated user input as an array
      const arr = action.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return { ...state, [action.field]: arr };
    }
    case 'RESET':
      return action.note;
    default:
      return state;
  }
}

function CorrectionEditor({ sourceNote, sourceId, patientId, onCancel, onSuccess }) {
  const [noteState, dispatch] = useReducer(
    noteReducer,
    // Seed from source note — flatten arrays to comma-separated strings for
    // textarea editing, then re-split on submit.
    {
      chief_complaint:       sourceNote?.chief_complaint       ?? '',
      duration:              sourceNote?.duration              ?? '',
      history:               sourceNote?.history               ?? '',
      assessment:            sourceNote?.assessment            ?? '',
      follow_up:             sourceNote?.follow_up             ?? '',
      // Arrays stored as comma-joined strings inside the reducer;
      // converted to arrays when building the payload.
      symptoms:              (sourceNote?.symptoms             ?? []).join(', '),
      observations:          (sourceNote?.observations         ?? []).join(', '),
      medications_mentioned: (sourceNote?.medications_mentioned ?? []).join(', '),
      // Lab tests — preserved as comma-joined string for textarea editing,
      // re-split on submit; not-applicable flag preserved as-is.
      lab_tests_recommended:    (sourceNote?.lab_tests_recommended ?? []).join(', '),
      lab_tests_not_applicable: sourceNote?.lab_tests_not_applicable ?? null,
    }
  );

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  function setStr(field, value) {
    dispatch({ type: 'SET_STRING', field, value });
  }

  function buildNotePayload() {
    return {
      chief_complaint:       noteState.chief_complaint,
      duration:              noteState.duration,
      history:               noteState.history,
      assessment:            noteState.assessment,
      follow_up:             noteState.follow_up,
      symptoms:              noteState.symptoms
        .split(',').map((s) => s.trim()).filter(Boolean),
      observations:          noteState.observations
        .split(',').map((s) => s.trim()).filter(Boolean),
      medications_mentioned: noteState.medications_mentioned
        .split(',').map((s) => s.trim()).filter(Boolean),
      // Lab tests — split comma-joined string back to array; preserve not-applicable flag.
      lab_tests_recommended:    (noteState.lab_tests_recommended ?? '')
        .split(',').map((s) => s.trim()).filter(Boolean),
      lab_tests_not_applicable: noteState.lab_tests_not_applicable ?? null,
      // Preserve unedited fields from source
      missing_information:   sourceNote?.missing_information ?? [],
      uncertain_fields:      sourceNote?.uncertain_fields    ?? [],
      patient:               sourceNote?.patient             ?? {},
    };
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setSubmitError('');

    try {
      const notePayload = buildNotePayload();
      const data = await apiCreateCorrection(sourceId, notePayload);
      if (!data.success) {
        setSubmitError(data.message || 'Could not create correction.');
        setSubmitting(false);
        return;
      }
      // Navigate to the new correction draft
      const newId = data.consultation?._id;
      if (newId) {
        onSuccess(newId);
      } else {
        setSubmitError('Correction created but ID was missing. Please reload.');
        setSubmitting(false);
      }
    } catch {
      setSubmitError('Network error — could not create correction.');
      setSubmitting(false);
    }
  }

  return (
    <div className="cd-correction-editor" role="region" aria-label="Correction editor">
      <div className="cd-correction-editor-header">
        <h2 className="cd-correction-editor-title">Create correction</h2>
        <p className="cd-correction-editor-note">
          The original approved consultation will remain unchanged. A new draft
          correction will be created with your edits.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="cd-correction-form">
        {/* Chief complaint */}
        <div className="cd-cf-field">
          <label htmlFor="cf-chief" className="cd-cf-label">
            Chief complaint <span className="cd-cf-required" aria-hidden="true">*</span>
          </label>
          <input
            id="cf-chief"
            type="text"
            className="cd-cf-input"
            value={noteState.chief_complaint}
            onChange={(e) => setStr('chief_complaint', e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        {/* Symptoms — comma-separated */}
        <div className="cd-cf-field">
          <label htmlFor="cf-symptoms" className="cd-cf-label">
            Symptoms <span className="cd-cf-hint">(comma-separated)</span>
          </label>
          <input
            id="cf-symptoms"
            type="text"
            className="cd-cf-input"
            value={noteState.symptoms}
            onChange={(e) => setStr('symptoms', e.target.value)}
            disabled={submitting}
            placeholder="e.g. cough, fatigue"
          />
        </div>

        {/* Duration */}
        <div className="cd-cf-field">
          <label htmlFor="cf-duration" className="cd-cf-label">Duration / onset</label>
          <input
            id="cf-duration"
            type="text"
            className="cd-cf-input"
            value={noteState.duration}
            onChange={(e) => setStr('duration', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* History */}
        <div className="cd-cf-field">
          <label htmlFor="cf-history" className="cd-cf-label">Relevant history</label>
          <textarea
            id="cf-history"
            className="cd-cf-textarea"
            rows={2}
            value={noteState.history}
            onChange={(e) => setStr('history', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* Observations */}
        <div className="cd-cf-field">
          <label htmlFor="cf-observations" className="cd-cf-label">
            Observations <span className="cd-cf-hint">(comma-separated)</span>
          </label>
          <input
            id="cf-observations"
            type="text"
            className="cd-cf-input"
            value={noteState.observations}
            onChange={(e) => setStr('observations', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* Assessment */}
        <div className="cd-cf-field">
          <label htmlFor="cf-assessment" className="cd-cf-label">Assessment</label>
          <textarea
            id="cf-assessment"
            className="cd-cf-textarea"
            rows={2}
            value={noteState.assessment}
            onChange={(e) => setStr('assessment', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* Medications mentioned */}
        <div className="cd-cf-field">
          <label htmlFor="cf-meds" className="cd-cf-label">
            Medications mentioned <span className="cd-cf-hint">(comma-separated)</span>
          </label>
          <input
            id="cf-meds"
            type="text"
            className="cd-cf-input"
            value={noteState.medications_mentioned}
            onChange={(e) => setStr('medications_mentioned', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* Follow-up */}
        <div className="cd-cf-field">
          <label htmlFor="cf-followup" className="cd-cf-label">Follow-up</label>
          <input
            id="cf-followup"
            type="text"
            className="cd-cf-input"
            value={noteState.follow_up}
            onChange={(e) => setStr('follow_up', e.target.value)}
            disabled={submitting}
          />
        </div>

        {/* Lab tests recommended */}
        <div className="cd-cf-field">
          <label htmlFor="cf-lab-tests" className="cd-cf-label">
            Lab tests recommended <span className="cd-cf-hint">(comma-separated)</span>
          </label>
          <input
            id="cf-lab-tests"
            type="text"
            className="cd-cf-input"
            value={noteState.lab_tests_recommended}
            onChange={(e) => setStr('lab_tests_recommended', e.target.value)}
            disabled={submitting}
            placeholder="e.g. CBC, urine analysis, chest X-ray"
          />
        </div>

        {/* Not applicable */}
        <div className="cd-cf-field">
          <label className="cd-cf-label cd-cf-label--checkbox">
            <input
              type="checkbox"
              className="cd-cf-checkbox"
              checked={noteState.lab_tests_not_applicable === true}
              onChange={(e) => {
                const checked = e.target.checked;
                dispatch({ type: 'SET_STRING', field: 'lab_tests_not_applicable', value: checked });
                // Mutual exclusion: selecting N/A clears the test list.
                if (checked) dispatch({ type: 'SET_STRING', field: 'lab_tests_recommended', value: '' });
              }}
              disabled={submitting}
            />
            <span>Not applicable — no lab tests recommended</span>
          </label>
        </div>

        {submitError && (
          <div className="cd-cf-error" role="alert">{submitError}</div>
        )}

        <div className="cd-cf-actions">
          <button
            type="button"
            className="cd-cf-cancel-btn"
            onClick={onCancel}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="cd-cf-submit-btn"
            disabled={submitting || !noteState.chief_complaint.trim()}
          >
            {submitting ? 'Creating correction…' : 'Create correction draft'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CorrectionApprovalPanel — inline approval UI (Phase 5E)
// ---------------------------------------------------------------------------
/**
 * Shown inside ConsultationDetailPage when the loaded consultation is a
 * correction draft (status === 'draft' && correctionOf != null).
 *
 * States:
 *   idle        — "Approve correction" button shown
 *   confirming  — inline confirmation with warning text + confirm/cancel buttons
 *   approving   — spinner / disabled state while PUT is in-flight
 *   error       — error message with retry option
 *
 * On success the parent re-fetches the consultation so all banners update.
 *
 * Props:
 *   consultationId  {string}  _id of the correction draft to approve
 *   note            {object}  current note (required by PUT endpoint for chief_complaint)
 *   onSuccess       {fn}      called after successful approval (no args)
 */
function CorrectionApprovalPanel({ consultationId, note, onSuccess }) {
  const [panelState, setPanelState] = useState('idle'); // idle | confirming | approving | error
  const [errorMsg,   setErrorMsg]   = useState('');

  // ── Lab tests resolution (Prompt 2 approval gate) ───────────────────────
  // A correction created from a LEGACY consultation carries
  // lab_tests_recommended: [] and lab_tests_not_applicable: null.  The
  // backend approval gate rejects that unresolved state, so the panel must
  // let the doctor resolve the section here before approving.  Values are
  // seeded from the stored correction note — never from the live profile —
  // and forwarded with the approval PUT exactly like the review screen does.
  const [labTestsText, setLabTestsText] = useState(() =>
    Array.isArray(note?.lab_tests_recommended)
      ? note.lab_tests_recommended.join(', ')
      : ''
  );
  const [labNotApplicable, setLabNotApplicable] = useState(() =>
    note?.lab_tests_not_applicable === true
  );

  const labTestList = labTestsText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const labResolved = labNotApplicable || labTestList.length > 0;

  function handleLabNotApplicableToggle(e) {
    const checked = e.target.checked;
    setLabNotApplicable(checked);
    // Mutual exclusion: selecting N/A clears the test list.
    if (checked) setLabTestsText('');
  }

  /** Note payload carrying the doctor-resolved lab tests section. */
  function buildApprovalNote() {
    return {
      ...note,
      lab_tests_recommended:    labNotApplicable ? [] : labTestList,
      lab_tests_not_applicable: labNotApplicable ? true : null,
    };
  }

  function handleRequestApprove() {
    setPanelState('confirming');
    setErrorMsg('');
  }

  function handleCancelConfirm() {
    setPanelState('idle');
    setErrorMsg('');
  }

  async function handleConfirmApprove() {
    setPanelState('approving');
    setErrorMsg('');
    try {
      const data = await apiApproveConsultation(consultationId, buildApprovalNote());
      if (!data.success) {
        // 409 "already approved" is handled gracefully — treat as success so
        // the parent re-fetches and shows the approved state.
        if (data.message && /already approved/i.test(data.message)) {
          onSuccess();
          return;
        }
        setErrorMsg(data.message || 'Could not approve the correction.');
        setPanelState('error');
      } else {
        onSuccess();
      }
    } catch {
      setErrorMsg('Network error — could not approve the correction.');
      setPanelState('error');
    }
  }

  if (panelState === 'idle') {
    return (
      <section className="cd-approval-panel cd-approval-panel--idle" aria-label="Approve correction">
        <p className="cd-approval-hint">
          Review the corrected note above, then approve to make it the effective version of this encounter.
        </p>

        {/* Lab tests resolution — required by the approval gate */}
        <div className="cd-cf-field">
          <label htmlFor="cap-lab-tests" className="cd-cf-label">
            Lab tests recommended <span className="cd-cf-hint">(comma-separated)</span>
          </label>
          <input
            id="cap-lab-tests"
            type="text"
            className="cd-cf-input"
            value={labTestsText}
            onChange={(e) => {
              setLabTestsText(e.target.value);
              // Adding tests implicitly deselects Not applicable.
              if (labNotApplicable) setLabNotApplicable(false);
            }}
            placeholder="e.g. CBC, urine analysis, chest X-ray"
            aria-label="Lab tests recommended"
          />
        </div>
        <div className="cd-cf-field">
          <label className="cd-cf-label cd-cf-label--checkbox">
            <input
              type="checkbox"
              className="cd-cf-checkbox"
              checked={labNotApplicable}
              onChange={handleLabNotApplicableToggle}
              aria-label="Not applicable — no lab tests recommended"
            />
            <span>Not applicable — no lab tests recommended</span>
          </label>
        </div>
        {!labResolved && (
          <p className="cd-cf-error" role="alert">
            Resolve the lab tests section before approving: add at least one
            recommended test or select &quot;Not applicable&quot;.
          </p>
        )}

        <button
          type="button"
          className="cd-approve-btn"
          onClick={handleRequestApprove}
          disabled={!labResolved}
          title={!labResolved ? 'Resolve the lab tests section to enable approval.' : undefined}
        >
          ✅ Approve correction
        </button>
      </section>
    );
  }

  if (panelState === 'confirming') {
    return (
      <section className="cd-approval-panel cd-approval-panel--confirming" aria-label="Approve correction">
        <p className="cd-approval-confirm-title">Confirm approval</p>
        <p className="cd-approval-confirm-body">
          Approving this correction will make it the <strong>effective clinical record</strong> for
          this encounter. The original consultation remains on file and is not deleted.
        </p>
        <div className="cd-approval-actions">
          <button
            type="button"
            className="cd-cf-cancel-btn"
            onClick={handleCancelConfirm}
          >
            Cancel
          </button>
          <button
            type="button"
            className="cd-approve-btn"
            onClick={handleConfirmApprove}
          >
            ✅ Confirm — approve correction
          </button>
        </div>
      </section>
    );
  }

  if (panelState === 'approving') {
    return (
      <section className="cd-approval-panel" aria-label="Approve correction">
        <p className="cd-approval-hint" aria-live="polite">Approving correction…</p>
        <button type="button" className="cd-approve-btn" disabled>
          Approving…
        </button>
      </section>
    );
  }

  // error
  return (
    <section className="cd-approval-panel" aria-label="Approve correction">
      <div className="cd-cf-error" role="alert">{errorMsg}</div>
      <div className="cd-approval-actions">
        <button
          type="button"
          className="cd-cf-cancel-btn"
          onClick={handleCancelConfirm}
        >
          Cancel
        </button>
        <button
          type="button"
          className="cd-approve-btn"
          onClick={handleConfirmApprove}
        >
          ✅ Retry approval
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// ConsultationDetailPage
// ---------------------------------------------------------------------------
export default function ConsultationDetailPage() {
  const { id }   = useParams();
  const navigate = useNavigate();

  const [consultation, setConsultation] = useState(null);
  const [loading,      setLoading]      = useState(true);
  const [notFound,     setNotFound]     = useState(false);
  const [error,        setError]        = useState('');

  // Phase 5C — correction editor visibility
  const [showCorrectionEditor, setShowCorrectionEditor] = useState(false);

  // Phase 6B — patient demographics for PDF export
  const [patient,      setPatient]      = useState(null);

  // Phase 6B — PDF export state
  const [exporting,    setExporting]    = useState(false);
  const [exportError,  setExportError]  = useState('');

  // Phase 5E — re-usable fetch function so approval can trigger a silent refresh
  const fetchConsultation = useCallback((consultationId) => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError('');
    setConsultation(null);
    setShowCorrectionEditor(false);
    setExportError('');

    apiGetConsultation(consultationId)
      .then((data) => {
        if (cancelled) return;
        if (!data.success) {
          setNotFound(true);
        } else {
          setConsultation(data.consultation);
          // Phase 6B — fetch patient demographics in parallel for PDF export.
          // A failure here is non-blocking; the page renders fine without it.
          const pid = data.consultation?.patientId;
          if (pid) {
            apiGetPatient(pid)
              .then((pData) => {
                if (!cancelled && pData?.success) setPatient(pData.patient ?? pData.data ?? null);
              })
              .catch(() => { /* patient fetch failure is non-fatal */ });
          }
        }
      })
      .catch(() => {
        if (!cancelled) setError('Network error — could not load consultation.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    return fetchConsultation(id);
  }, [id, fetchConsultation]);

  const c    = consultation;
  const note = c?.note ?? {};

  function handleBack() {
    if (c?.patientId) {
      navigate(`/patients/${c.patientId}`);
    } else {
      navigate(-1);
    }
  }

  function handleCorrectionSuccess(newId) {
    navigate(`/consultation/${newId}`);
  }

  // Phase 5E — after correction approval succeeds, re-fetch in-place so all
  // banners update (draft→approved, correction banner, approved-at meta).
  function handleApprovalSuccess() {
    fetchConsultation(id);
  }

  // Phase 6B — PDF export
  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    setExportError('');
    try {
      await generateConsultationPdf(consultation, patient);
    } catch (err) {
      setExportError('Could not generate PDF — ' + (err?.message ?? 'unknown error'));
    } finally {
      setExporting(false);
    }
  }

  // ── Loading ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="cd-page">
        <p className="cd-loading" aria-live="polite">Loading consultation…</p>
      </div>
    );
  }

  // ── Not found ────────────────────────────────────────────────────────────
  if (notFound) {
    return (
      <div className="cd-page">
        <div className="cd-page-header">
          <button type="button" className="pt-back-btn" onClick={() => navigate(-1)}>
            ← Back
          </button>
        </div>
        <div className="cd-not-found" role="alert">
          <p className="cd-not-found-headline">Consultation not found.</p>
          <p className="cd-not-found-sub">
            It may have been deleted or you may not have access to it.
          </p>
        </div>
      </div>
    );
  }

  // ── Error ────────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="cd-page">
        <div className="cd-page-header">
          <button type="button" className="pt-back-btn" onClick={() => navigate(-1)}>
            ← Back
          </button>
        </div>
        <div className="pt-error" role="alert">
          {error}
          <button
            type="button"
            className="pt-retry-btn"
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  // ── Success ──────────────────────────────────────────────────────────────
  const isApproved        = c.status === 'approved';
  const isDraft           = c.status === 'draft';
  const isCorrection      = Boolean(c.correctionOf);
  const isSuperseded      = Boolean(c.supersededBy);

  // A correction draft is eligible for approval when:
  //  - it is a draft (not yet approved), AND
  //  - it is a correction (correctionOf is set)
  const isCorrectionDraft = isDraft && isCorrection;

  // A regular draft (not a correction) — eligible for review & approve
  // via the ClinicalNoteReview workflow on /dashboard.
  const isRegularDraft = isDraft && !isCorrection;

  // A consultation is eligible for correction when:
  //  - it is approved, AND
  //  - it has not already been superseded by a correction
  const canCorrect = isApproved && !isSuperseded;

  // An approved correction has been through the approval flow and is now effective
  const isApprovedCorrection = isApproved && isCorrection;

  // Phase 6B — A consultation can be exported when it is approved AND not superseded.
  // An approved correction (effective version) is exportable; a superseded original is not.
  const canExport = isApproved && !isSuperseded;

  const consultationId =
    typeof c._id === 'object' ? c._id.toString() : (c._id ?? id);

  return (
    <div className="cd-page">
      {/* Page header */}
      <div className="cd-page-header">
        <button type="button" className="pt-back-btn" onClick={handleBack}>
          {c.patientId ? '← Back to patient' : '← Back'}
        </button>
        <h1 className="cd-page-title">
          {isCorrectionDraft
            ? 'Correction draft'
            : isApprovedCorrection
              ? 'Approved correction'
              : 'Consultation'}
        </h1>

        {/* Correct consultation action — Phase 5C */}
        {canCorrect && !showCorrectionEditor && (
          <button
            type="button"
            className="cd-correct-btn"
            onClick={() => setShowCorrectionEditor(true)}
            aria-label="Correct this consultation"
          >
            ✏️ Correct consultation
          </button>
        )}

        {/* Export PDF action — Phase 6B */}
        {canExport && (
          <button
            type="button"
            className="cd-export-btn"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? 'Generating PDF…' : '⬇ Export PDF'}
          </button>
        )}

        {/* Milestone 5 — Review & approve action for regular (non-correction) drafts.
            Navigates to /dashboard which loads the consultation into the existing
            ClinicalNoteReview editor for editing and approval. */}
        {isRegularDraft && (
          <button
            type="button"
            className="cd-approve-btn"
            onClick={() => navigate('/dashboard', { state: { openConsultationId: consultationId } })}
          >
            ✅ Review & approve
          </button>
        )}
      </div>

      {/* Phase 6B — export error (non-blocking, shown below header) */}
      {exportError && (
        <div className="cd-banner cd-banner--export-error" role="alert">
          {exportError}
        </div>
      )}

      {/* Status / correction banners — Phase 5E enhances these */}
      {isApproved && !isSuperseded && !isCorrection && (
        <div className="cd-banner cd-banner--approved" role="status">
          ✅ Approved note
        </div>
      )}
      {isRegularDraft && (
        <div className="cd-banner cd-banner--draft" role="status">
          ✏️ Draft — this consultation has not been approved yet.
          Click "Review & approve" above to edit and finalize.
        </div>
      )}
      {isApprovedCorrection && (
        <div className="cd-banner cd-banner--approved-correction" role="status">
          ✅ Approved correction — this is the effective version of this encounter.
          {' '}
          <Link to={`/consultation/${c.correctionOf}`} className="cd-banner-link">
            View original
          </Link>
        </div>
      )}
      {isCorrectionDraft && (
        <div className="cd-banner cd-banner--correction" role="status">
          ✏️ Correction draft — this is a correction of an earlier consultation.
          {' '}
          <Link to={`/consultation/${c.correctionOf}`} className="cd-banner-link">
            View original
          </Link>
        </div>
      )}
      {isSuperseded && (
        <div className="cd-banner cd-banner--superseded" role="status">
          ⚠️ This note has been superseded by a correction.
          {' '}
          <Link to={`/consultation/${c.supersededBy}`} className="cd-banner-link">
            View correction
          </Link>
        </div>
      )}

      {/* Inline correction editor — Phase 5C */}
      {showCorrectionEditor && (
        <CorrectionEditor
          sourceNote={c.note}
          sourceId={consultationId}
          patientId={c.patientId}
          onCancel={() => setShowCorrectionEditor(false)}
          onSuccess={handleCorrectionSuccess}
        />
      )}

      {/* Correction approval panel — Phase 5E
          Only shown for a correction draft (draft + correctionOf set).
          The CorrectionEditor and this panel are mutually exclusive:
          the editor is for creating a new correction from an approved doc,
          this panel is for approving an already-created correction draft. */}
      {isCorrectionDraft && !showCorrectionEditor && (
        <CorrectionApprovalPanel
          consultationId={consultationId}
          note={note}
          onSuccess={handleApprovalSuccess}
        />
      )}

      {/* Meta card */}
      <section className="cd-card" aria-label="Consultation metadata">
        <dl className="cd-meta-grid">
          <FieldRow label="Consultation date" value={formatDate(c.consultationDate ?? c.createdAt)} />
          <FieldRow label="Encounter type"    value={ENCOUNTER_LABELS[c.encounterType] ?? c.encounterType} />
          <FieldRow label="Status"            value={c.status} />
          <FieldRow label="Created"           value={formatDateTime(c.createdAt)} />
          {isApproved && (
            <FieldRow label="Approved at" value={formatDateTime(c.approvedAt)} />
          )}
        </dl>
      </section>

      {/* Clinical note */}
      <section className="cd-card" aria-label="Clinical note">
        <h2 className="cd-card-title">Clinical note</h2>
        <dl className="cd-fields">
          <FieldRow label="Chief complaint"  value={note.chief_complaint} />
          <FieldRow label="Duration / onset" value={note.duration} />
          <FieldRow label="History"          value={note.history} />
          <FieldRow label="Assessment"       value={note.assessment} />
          <FieldRow label="Follow-up"        value={note.follow_up} />
          <ListField label="Symptoms"               items={note.symptoms} />
          <ListField label="Observations"           items={note.observations} />
          <ListField label="Medications mentioned"  items={note.medications_mentioned} />
          <ListField label="Lab tests recommended" items={note.lab_tests_recommended} />
          {note.lab_tests_not_applicable === true && (
            <div className="cd-field-row">
              <dt className="cd-field-label">Lab tests</dt>
              <dd className="cd-field-value cd-field-value--na">
                Not applicable — confirmed by doctor
              </dd>
            </div>
          )}
          <ListField label="Missing information"    items={note.missing_information} />
          <ListField label="Uncertain fields"       items={note.uncertain_fields} />
        </dl>

        {/* Legacy note.patient inline fields (V1 compatibility) */}
        {(note.patient?.name || note.patient?.age || note.patient?.sex) && (
          <div className="cd-legacy-patient">
            <p className="cd-legacy-label">Noted patient info (from transcript)</p>
            <dl className="cd-fields">
              <FieldRow label="Name" value={note.patient?.name} />
              <FieldRow label="Age"  value={note.patient?.age} />
              <FieldRow label="Sex"  value={note.patient?.sex} />
            </dl>
          </div>
        )}
      </section>

      {/* Detected languages */}
      {Array.isArray(c.detectedLanguages) && c.detectedLanguages.length > 0 && (
        <section className="cd-card" aria-label="Detected languages">
          <h2 className="cd-card-title">Detected languages</h2>
          <ul className="cd-lang-list">
            {c.detectedLanguages.map(({ code, duration }) => (
              <li key={code} className="cd-lang-item">
                <span className="cd-lang-name">{LANG_LABELS[code] ?? code}</span>
                {duration != null && (
                  <span className="cd-lang-duration">~{Math.round(duration)} s</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Speaker utterances */}
      {Array.isArray(c.speakerUtterances) && c.speakerUtterances.length > 0 && (
        <section className="cd-card" aria-label="Speaker utterances">
          <h2 className="cd-card-title">Conversation</h2>
          <p className="cd-speaker-notice">
            Speaker roles are as assigned during the consultation review.
          </p>
          <ol className="cd-utterance-list">
            {c.speakerUtterances.map((u, i) => {
              const role  = c.speakerRoleMapping?.[u.speaker];
              const label = SPEAKER_META[u.speaker] ?? u.speaker;
              const m     = Math.floor(u.startTime / 60);
              const s     = Math.floor(u.startTime % 60);
              const time  = `${m}:${String(s).padStart(2, '0')}`;
              return (
                <li key={i} className={`cd-utterance cd-utterance--${u.speaker}`}>
                  <div className="cd-utterance-header">
                    <span className="cd-utterance-speaker">{label}</span>
                    {role && role !== 'Unknown' && (
                      <span className="cd-utterance-role">{role}</span>
                    )}
                    <span className="cd-utterance-time">{time}</span>
                  </div>
                  <p className="cd-utterance-text">{u.text}</p>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Raw transcript */}
      {c.transcript && (
        <section className="cd-card" aria-label="Transcript">
          <h2 className="cd-card-title">Transcript</h2>
          <p className="cd-transcript-hint">Read-only — original transcription output.</p>
          <div className="cd-transcript-box" tabIndex={0}>
            {c.transcript}
          </div>
        </section>
      )}

      {/* Change summary — Phase 4C */}
      {c.patientId && (
        <ChangeSummaryPanel
          patientId={
            typeof c.patientId === 'object' ? c.patientId.toString() : c.patientId
          }
          consultationId={consultationId}
        />
      )}
    </div>
  );
}

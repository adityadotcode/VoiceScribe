/**
 * PatientConsultationPage — Patient portal consultation detail view
 *
 * Wrapped by PatientPortalLayout (Milestone 1) which supplies:
 *   - Auth guard
 *   - Shared header with branding, nav, patient name, and logout button
 *
 * This component renders only the page content inside portal-main.
 *
 * Milestone 1 adds:
 *   - "← Back to history" link at the top of the content area.
 *   - Explicit loading spinner (previously relied on empty render).
 *
 * Milestone 4 adds:
 *   - "Download PDF" button (reuses generateConsultationPdf from pdfExport.js).
 *   - Fetches own patient demographics alongside the consultation so the PDF
 *     can include name, DOB and medical record ID.
 *   - Corrected disclaimer — applies to all approved consultations regardless
 *     of whether audio recording was used.
 */

import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { usePatientAuth } from '../../contexts/PatientPortalAuthContext.jsx';
import {
  apiGetPatientConsultation,
  apiGetOwnPatient,
} from '../../services/api/patientPortal.js';
import { generateConsultationPdf } from '../../services/pdfExport.js';

const ENCOUNTER_LABELS = {
  in_person:    'In person',
  telemedicine: 'Telemedicine',
  upload:       'File upload',
};

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric',
  });
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Field({ label, value }) {
  if (!value) return null;
  return (
    <div className="portal-detail-field">
      <dt className="portal-detail-label">{label}</dt>
      <dd className="portal-detail-value">{value}</dd>
    </div>
  );
}

function PillList({ label, items }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="portal-detail-field">
      <dt className="portal-detail-label">{label}</dt>
      <dd className="portal-detail-value">
        <ul className="portal-pill-list">
          {items.filter(Boolean).map((item, i) => (
            <li key={i} className="portal-pill">{item}</li>
          ))}
        </ul>
      </dd>
    </div>
  );
}

// ── DoctorSnapshotSection — Milestone 2 + address/education enhancements ──
// Displays the doctor's professional identity as captured at the moment
// the consultation was approved.  Reads from consultation.doctorSnapshot
// (the stored snapshot), NOT the doctor's current editable profile.
// Old consultations without a snapshot simply omit this section — no
// historical details are fabricated or back-filled.
//
// New fields rendered:
//   educationInstitution  — institution(s) where the doctor studied
//   clinicAddress         — free-text address (may have been auto-filled
//                           from Google Maps or typed manually)
//   clinicAddressMapUrl   — link to the exact map location, when available
function DoctorSnapshotSection({ snapshot }) {
  if (!snapshot || !snapshot.fullName) return null;

  return (
    <section className="portal-detail-card portal-doctor-card" aria-label="Your doctor">
      <h2 className="portal-section-title">Your doctor</h2>
      <dl className="portal-detail-grid">
        <Field label="Name"               value={snapshot.fullName} />
        <Field label="Qualifications"      value={snapshot.qualifications} />
        <Field label="Education"           value={snapshot.educationInstitution} />
        <Field label="Specialty"           value={snapshot.specialty} />
        <Field label="Experience"          value={snapshot.yearsOfExperience != null ? `${snapshot.yearsOfExperience} years` : null} />
        <Field label="Hospital / clinic"   value={snapshot.hospitalClinicName} />
        <Field label="Helpline"            value={snapshot.hospitalClinicHelpline} />
        <Field label="Address"             value={snapshot.clinicAddress} />
      </dl>

      {/* Map link — only shown when coordinates were captured at approval */}
      {snapshot.clinicAddressMapUrl && (
        <div className="portal-doctor-map-link">
          <a
            href={snapshot.clinicAddressMapUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View clinic location on Google Maps"
          >
            📍 View clinic location on Google Maps ↗
          </a>
        </div>
      )}

      <p className="portal-doctor-disclaimer">
        Doctor details as recorded at the time this consultation was approved.
        Self-reported qualifications and credentials are not independently verified.
      </p>
    </section>
  );
}

export default function PatientConsultationPage() {
  const { id } = useParams();
  const { accessToken } = usePatientAuth();

  const [consultation, setConsultation] = useState(null);
  const [patient,      setPatient]      = useState(null);
  const [loading,      setLoading]      = useState(true);
  const [notFound,     setNotFound]     = useState(false);
  const [error,        setError]        = useState('');

  // PDF export state
  const [exporting,   setExporting]   = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError('');

    // Fetch the consultation and own patient demographics in parallel.
    // The patient fetch is non-blocking — a failure only means the PDF
    // will omit demographics, not that the page fails to load.
    Promise.all([
      apiGetPatientConsultation(accessToken, id),
      apiGetOwnPatient(accessToken),
    ])
      .then(([consultData, patientData]) => {
        if (cancelled) return;
        if (!consultData.success) {
          setNotFound(true);
        } else {
          setConsultation(consultData.consultation);
          if (patientData?.success) setPatient(patientData.patient ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) setError('Network error — could not load record.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [id, accessToken]);

  async function handleDownloadPdf() {
    if (exporting || !consultation) return;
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

  const c    = consultation;
  const note = c?.note ?? {};

  // ── Loading ────────────────────────────────────────────────────────
  if (loading) {
    return <p className="portal-loading" aria-live="polite">Loading record…</p>;
  }

  // ── Not found ──────────────────────────────────────────────────────
  if (notFound) {
    return (
      <>
        <Link to="/portal/history" className="portal-back-link">← Back to history</Link>
        <div className="portal-error" role="alert">
          Record not found. It may not be approved or may not be associated with your account.
        </div>
      </>
    );
  }

  // ── Network error ──────────────────────────────────────────────────
  if (error) {
    return (
      <>
        <Link to="/portal/history" className="portal-back-link">← Back to history</Link>
        <div className="portal-error" role="alert">{error}</div>
      </>
    );
  }

  // ── Consultation detail ────────────────────────────────────────────
  return (
    <>
      {/* Back navigation — always visible at the top of content */}
      <Link
        to="/portal/history"
        className="portal-back-link"
        aria-label="Back to history"
      >
        ← Back to history
      </Link>

      {c?.correctionOf && (
        <div className="portal-correction-notice" role="status">
          ✏️ This is a corrected version of an earlier consultation record.
        </div>
      )}

      {/* PDF download */}
      <div className="portal-pdf-row">
        <button
          type="button"
          className="portal-pdf-btn"
          onClick={handleDownloadPdf}
          disabled={exporting}
          aria-label="Download this consultation record as PDF"
        >
          {exporting ? 'Generating…' : '⬇ Download PDF'}
        </button>
        {exportError && (
          <p className="portal-pdf-error" role="alert">{exportError}</p>
        )}
      </div>

      <section className="portal-detail-card" aria-label="Consultation metadata">
        <h1 className="portal-section-title">Consultation record</h1>
        <dl className="portal-detail-grid">
          <Field label="Date"      value={fmtDate(c?.consultationDate ?? c?.createdAt)} />
          <Field label="Encounter" value={ENCOUNTER_LABELS[c?.encounterType] ?? c?.encounterType} />
          <Field label="Approved"  value={fmtDateTime(c?.approvedAt)} />
        </dl>
      </section>

      {/* Milestone 2 — doctor's professional identity as captured at approval */}
      <DoctorSnapshotSection snapshot={c?.doctorSnapshot} />

      <section className="portal-detail-card" aria-label="Clinical note">
        <h2 className="portal-section-title">Clinical note</h2>
        <dl className="portal-detail-fields">
          <Field    label="Chief complaint"       value={note.chief_complaint} />
          <Field    label="Duration / onset"      value={note.duration} />
          <Field    label="History"               value={note.history} />
          <PillList label="Symptoms"              items={note.symptoms} />
          <PillList label="Observations"          items={note.observations} />
          <PillList label="Medications mentioned" items={note.medications_mentioned} />
          <Field    label="Assessment"            value={note.assessment} />
          <Field    label="Follow-up"             value={note.follow_up} />
        </dl>
      </section>

      <p className="portal-disclaimer">
        This record was reviewed and approved by your doctor.
        It documents the clinical consultation and does not constitute
        independent medical advice. If you have questions about this record,
        please contact your doctor.
      </p>
    </>
  );
}

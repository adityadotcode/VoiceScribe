import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { apiFetch } from './api.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'voicescribe_draft_note'

const STATUS = {
  DRAFT:    'Draft',
  APPROVED: 'Approved',
}

// The three statements the doctor must confirm before approving.
// Stored as an ordered array so the index serves as the checkbox key.
const CHECKLIST_ITEMS = [
  'I reviewed the extracted information against the transcript.',
  'I verified that the important fields are accurate.',
  'I understand that VoiceScribe provides documentation assistance only and does not diagnose or prescribe.',
]

// ---------------------------------------------------------------------------
// Evidence map — built from the real transcript, nothing invented
// ---------------------------------------------------------------------------
function buildEvidenceMap(transcript) {
  if (!transcript) return {}
  const evidence = {}
  const PATTERNS = [
    ['fever',                /fever[^.]*?(?:\.|$)/i],
    ['cough',                /cough[^.]*?(?:\.|$)/i],
    ['fatigue',              /(?:tired|fatigue|exhausted)[^.]*?(?:\.|$)/i],
    ['tired',                /(?:tired|fatigue|exhausted)[^.]*?(?:\.|$)/i],
    ['pain',                 /pain[^.]*?(?:\.|$)/i],
    ['headache',             /headache[^.]*?(?:\.|$)/i],
    ['nausea',               /nausea[^.]*?(?:\.|$)/i],
    ['vomit',                /vomit[^.]*?(?:\.|$)/i],
    ['diarrhea',             /diarr?hoe?a[^.]*?(?:\.|$)/i],
    ['breathless',           /breath[^.]*?(?:\.|$)/i],
    ['shortness of breath',  /breath[^.]*?(?:\.|$)/i],
  ]
  for (const [key, pattern] of PATTERNS) {
    const match = transcript.match(pattern)
    if (match) {
      const phrase = match[0].trim().replace(/\.$/, '')
      if (phrase) evidence[key.toLowerCase()] = phrase
    }
  }
  return evidence
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------
function noteReducer(state, action) {
  switch (action.type) {
    case 'SET_FIELD':
      return { ...state, [action.field]: action.value }
    case 'SET_PATIENT_FIELD':
      return { ...state, patient: { ...state.patient, [action.field]: action.value } }
    case 'SET_ARRAY_ITEM': {
      const arr = [...state[action.field]]
      arr[action.index] = action.value
      return { ...state, [action.field]: arr }
    }
    case 'ADD_ARRAY_ITEM':
      return { ...state, [action.field]: [...state[action.field], ''] }
    case 'REMOVE_ARRAY_ITEM':
      return { ...state, [action.field]: state[action.field].filter((_, i) => i !== action.index) }
    case 'RESET':
      return action.note
    // ── Lab tests ───────────────────────────────────────────────────────
    case 'SET_LAB_TESTS_NOT_APPLICABLE':
      // Setting not-applicable clears any existing test list to prevent
      // contradictory state (cannot have tests AND not-applicable = true).
      return {
        ...state,
        lab_tests_not_applicable: action.value,
        lab_tests_recommended:    action.value ? [] : state.lab_tests_recommended,
      }
    default:
      return state
  }
}

// ---------------------------------------------------------------------------
// Small reusable form elements
// ---------------------------------------------------------------------------
function Field({ label, id, value, onChange, placeholder, required, disabled }) {
  return (
    <div className="cnr-field">
      <label htmlFor={id} className="cnr-label">
        {label}
        {required && <span className="cnr-required" aria-hidden="true"> *</span>}
      </label>
      <input
        id={id}
        className="cnr-input"
        type="text"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder || ''}
        disabled={disabled}
        aria-required={required ? 'true' : undefined}
      />
    </div>
  )
}

function TextArea({ label, id, value, onChange, placeholder, rows = 3, disabled }) {
  return (
    <div className="cnr-field">
      <label htmlFor={id} className="cnr-label">{label}</label>
      <textarea
        id={id}
        className="cnr-textarea"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder || ''}
        rows={rows}
        disabled={disabled}
      />
    </div>
  )
}

function EditableList({ label, fieldKey, items, dispatch, evidenceMap, disabled }) {
  return (
    <div className="cnr-field">
      <span className="cnr-label">{label}</span>
      {items.length === 0 && <p className="cnr-empty">None recorded</p>}
      <ul className="cnr-list">
        {items.map((item, idx) => {
          const evidence = evidenceMap?.[( item || '').toLowerCase().trim()]
          return (
            <li key={idx} className="cnr-list-item">
              <div className="cnr-list-row">
                <input
                  className="cnr-input cnr-list-input"
                  type="text"
                  value={item}
                  aria-label={`${label} item ${idx + 1}`}
                  disabled={disabled}
                  onChange={(e) =>
                    dispatch({ type: 'SET_ARRAY_ITEM', field: fieldKey, index: idx, value: e.target.value })
                  }
                />
                {!disabled && (
                  <button
                    type="button"
                    className="cnr-icon-btn cnr-remove-btn"
                    aria-label={`Remove ${item || 'item'}`}
                    onClick={() => dispatch({ type: 'REMOVE_ARRAY_ITEM', field: fieldKey, index: idx })}
                  >✕</button>
                )}
              </div>
              {evidence && (
                <p className="cnr-evidence">
                  <span className="cnr-evidence-icon" aria-hidden="true">🔍</span>
                  &ldquo;{evidence}&rdquo;
                </p>
              )}
            </li>
          )
        })}
      </ul>
      {!disabled && (
        <button
          type="button"
          className="cnr-add-btn"
          onClick={() => dispatch({ type: 'ADD_ARRAY_ITEM', field: fieldKey })}
        >+ Add item</button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// LabTestsSection
// ---------------------------------------------------------------------------
/**
 * Editable section for "Lab tests recommended".
 *
 * State model (matches NoteSchema):
 *   lab_tests_recommended    — string array of explicit test orders
 *   lab_tests_not_applicable — boolean; true means doctor confirmed N/A
 *
 * The two states are mutually exclusive:
 *   • Selecting "Not applicable" clears the test list (via SET_LAB_TESTS_NOT_APPLICABLE).
 *   • Adding a test implicitly deselects "Not applicable" via SET_FIELD on the array.
 *   • Both empty list AND false/null not_applicable = unresolved (approval blocked).
 *
 * When disabled (note is approved) the section is read-only.
 */
function LabTestsSection({ noteState, dispatch, disabled }) {
  const tests         = noteState.lab_tests_recommended    ?? []
  const notApplicable = noteState.lab_tests_not_applicable === true

  const isResolved = tests.length > 0 || notApplicable
  const isUnresolved = !isResolved

  function handleNotApplicableToggle() {
    // If already not-applicable, un-select it (back to unresolved).
    dispatch({ type: 'SET_LAB_TESTS_NOT_APPLICABLE', value: !notApplicable })
  }

  function handleAddTest() {
    // Adding a test implicitly deselects not-applicable.
    if (notApplicable) {
      dispatch({ type: 'SET_LAB_TESTS_NOT_APPLICABLE', value: false })
    }
    dispatch({ type: 'ADD_ARRAY_ITEM', field: 'lab_tests_recommended' })
  }

  return (
    <fieldset
      className={`cnr-fieldset cnr-fieldset--lab-tests${isUnresolved && !disabled ? ' cnr-fieldset--unresolved' : ''}`}
      aria-label="Lab tests recommended"
    >
      <legend className="cnr-legend cnr-legend--lab-tests">
        🧪 Lab tests recommended
        {!disabled && isUnresolved && (
          <span className="cnr-lab-required" aria-hidden="true"> — resolve before approving</span>
        )}
      </legend>

      {/* Not-applicable toggle */}
      <label className={`cnr-lab-na-label${notApplicable ? ' is-selected' : ''}`}>
        <input
          type="checkbox"
          className="cnr-lab-na-checkbox"
          checked={notApplicable}
          onChange={handleNotApplicableToggle}
          disabled={disabled}
          aria-label="Not applicable — no lab tests recommended for this consultation"
        />
        <span>Not applicable — no lab tests recommended for this consultation</span>
      </label>

      {/* Test list — hidden when not-applicable is selected */}
      {!notApplicable && (
        <div className="cnr-lab-list-wrapper">
          {tests.length === 0 && !disabled && (
            <p className="cnr-empty cnr-lab-empty">
              No tests added. Add a recommended test or select "Not applicable" above.
            </p>
          )}
          {tests.length === 0 && disabled && (
            <p className="cnr-empty">None recorded</p>
          )}
          <ul className="cnr-list">
            {tests.map((item, idx) => (
              <li key={idx} className="cnr-list-item">
                <div className="cnr-list-row">
                  <input
                    className="cnr-input cnr-list-input"
                    type="text"
                    value={item}
                    aria-label={`Lab test ${idx + 1}`}
                    disabled={disabled}
                    onChange={(e) =>
                      dispatch({
                        type: 'SET_ARRAY_ITEM',
                        field: 'lab_tests_recommended',
                        index: idx,
                        value: e.target.value,
                      })
                    }
                  />
                  {!disabled && (
                    <button
                      type="button"
                      className="cnr-icon-btn cnr-remove-btn"
                      aria-label={`Remove lab test ${item || idx + 1}`}
                      onClick={() =>
                        dispatch({
                          type: 'REMOVE_ARRAY_ITEM',
                          field: 'lab_tests_recommended',
                          index: idx,
                        })
                      }
                    >✕</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {!disabled && (
            <button
              type="button"
              className="cnr-add-btn"
              onClick={handleAddTest}
            >
              + Add lab test
            </button>
          )}
        </div>
      )}

      {/* Approved read-only: not-applicable was confirmed */}
      {disabled && notApplicable && (
        <p className="cnr-lab-na-confirmed">
          <span aria-hidden="true">✓</span> Not applicable confirmed by doctor.
        </p>
      )}
    </fieldset>
  )
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------
async function apiSave(consultationId, payload) {
  if (consultationId) {
    const res = await apiFetch(`/api/consultations/${consultationId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    return res.json()
  }
  const res = await apiFetch('/api/consultations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return res.json()
}

// ---------------------------------------------------------------------------
// ApprovalChecklist
// ---------------------------------------------------------------------------
/**
 * Three doctor-confirmation checkboxes required before Approve & Finalize.
 *
 * Props:
 *   checked   {object}  { 0: bool, 1: bool, 2: bool }
 *   onChange  {fn(idx)} toggle a single item
 *   disabled  {bool}    true when consultation is already approved
 *   approved  {bool}    true → show collapsed read-only approved state
 */
function ApprovalChecklist({ checked, onChange, disabled, approved }) {
  const allChecked = CHECKLIST_ITEMS.every((_, i) => checked[i])

  if (approved) {
    return (
      <div className="cnr-checklist cnr-checklist--approved" aria-label="Approval checklist">
        <span className="cnr-checklist-approved-label">
          <span aria-hidden="true">✅</span> Doctor review confirmed and note approved.
        </span>
      </div>
    )
  }

  return (
    <fieldset
      className={`cnr-checklist ${allChecked ? 'cnr-checklist--complete' : ''}`}
      aria-label="Approval checklist"
      disabled={disabled}
    >
      <legend className="cnr-checklist-legend">
        <span aria-hidden="true">📋</span> Doctor approval checklist
        <span className="cnr-checklist-required-note">
          — all items required before approving
        </span>
      </legend>

      <ul className="cnr-checklist-list" role="list">
        {CHECKLIST_ITEMS.map((label, idx) => (
          <li key={idx} className="cnr-checklist-item">
            <label className={`cnr-checklist-label ${checked[idx] ? 'is-checked' : ''}`}>
              <input
                type="checkbox"
                className="cnr-checklist-input"
                checked={checked[idx] ?? false}
                onChange={() => onChange(idx)}
                disabled={disabled}
                aria-label={label}
              />
              <span className="cnr-checklist-box" aria-hidden="true">
                {checked[idx] ? '✓' : ''}
              </span>
              <span className="cnr-checklist-text">{label}</span>
            </label>
          </li>
        ))}
      </ul>

      {!allChecked && (
        <p className="cnr-checklist-hint" aria-live="polite">
          Complete all items above to enable Approve &amp; finalize.
        </p>
      )}
    </fieldset>
  )
}

// ---------------------------------------------------------------------------
// LanguageIndicator — shows detected languages from Amazon Transcribe
// ---------------------------------------------------------------------------
/**
 * Displays the languages detected by Amazon Transcribe's IdentifyMultipleLanguages.
 *
 * Props:
 *   languages  {Array<{code: string, duration: number|null}>}
 *              Sorted by duration descending (primary language first).
 *              Empty array → nothing shown.
 */
function LanguageIndicator({ languages }) {
  if (!Array.isArray(languages) || languages.length === 0) return null

  // Human-readable label map for the two supported languages
  const LANG_LABELS = {
    'en-IN': 'English (India)',
    'hi-IN': 'Hindi',
    'en-US': 'English (US)',
    'en-GB': 'English (UK)',
  }

  return (
    <div className="cnr-lang-indicator" aria-label="Detected languages">
      <span className="cnr-lang-icon" aria-hidden="true">🌐</span>
      <span className="cnr-lang-label">Languages detected:</span>
      <span className="cnr-lang-chips">
        {languages.map(({ code, duration }) => (
          <span key={code} className="cnr-lang-chip" title={duration != null ? `~${Math.round(duration)} s spoken` : undefined}>
            {LANG_LABELS[code] ?? code}
          </span>
        ))}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// SpeakerView — conversation with role mapping
// ---------------------------------------------------------------------------

// Maps spk_0 / spk_1 to a display label (A / B) and a stable colour class.
const SPEAKER_META = {
  spk_0: { label: 'Speaker A', colorClass: 'spk-color-a' },
  spk_1: { label: 'Speaker B', colorClass: 'spk-color-b' },
}

const ROLE_OPTIONS = ['Unknown', 'Patient', 'Clinician']

/**
 * SpeakerView
 *
 * Props:
 *   utterances       {Array<{speaker, startTime, endTime, text}>}
 *                    Chronological speaker utterances from Amazon Transcribe.
 *                    Empty array → section hidden.
 *   initialRoles     {object}  e.g. { spk_0: 'Patient', spk_1: 'Clinician' }
 *                    Seeded from persisted speakerRoleMapping on reopen.
 *   onRolesChange    {function(roles)}  Called whenever the doctor changes a role.
 */
function SpeakerView({ utterances, initialRoles = {}, onRolesChange }) {
  // Initialise from persisted mapping; fall back to 'Unknown' for any missing key.
  const [roles, setRoles] = useState(() => ({
    spk_0: initialRoles?.spk_0 ?? 'Unknown',
    spk_1: initialRoles?.spk_1 ?? 'Unknown',
  }))

  // When a saved consultation is (re-)opened the prop may arrive after mount.
  // Sync whenever initialRoles reference changes (i.e. a different doc is opened).
  useEffect(() => {
    setRoles({
      spk_0: initialRoles?.spk_0 ?? 'Unknown',
      spk_1: initialRoles?.spk_1 ?? 'Unknown',
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRoles?.spk_0, initialRoles?.spk_1])

  if (!Array.isArray(utterances) || utterances.length === 0) return null

  // Collect the distinct speakers that actually appear in this recording
  const activeSpeakers = [...new Set(utterances.map((u) => u.speaker))].sort()

  function formatTime(secs) {
    const m = Math.floor(secs / 60)
    const s = Math.floor(secs % 60)
    return `${m}:${String(s).padStart(2, '0')}`
  }

  return (
    <div className="spk-wrapper" aria-label="Conversation speakers">

      {/* ── Header ── */}
      <div className="spk-header">
        <span className="spk-title">Conversation speakers</span>
      </div>

      {/* ── Safety notice ── */}
      <p className="spk-notice">
        Speaker voices are separated by Amazon Transcribe. Speaker identity is
        not automatically determined — please assign roles manually if needed.
      </p>

      {/* ── Role pickers ── */}
      <div className="spk-role-row" role="group" aria-label="Speaker role assignment">
        {activeSpeakers.map((spk) => {
          const meta = SPEAKER_META[spk] ?? { label: spk, colorClass: '' }
          return (
            <div key={spk} className={`spk-role-item ${meta.colorClass}`}>
              <span className="spk-role-name">{meta.label}</span>
              <select
                className="spk-role-select"
                value={roles[spk] ?? 'Unknown'}
                aria-label={`Role for ${meta.label}`}
                onChange={(e) => {
                  const next = { ...roles, [spk]: e.target.value }
                  setRoles(next)
                  onRolesChange?.(next)
                }}
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
          )
        })}
      </div>

      {/* ── Utterance list ── */}
      <ol className="spk-list" aria-label="Speaker utterances">
        {utterances.map((u, idx) => {
          const meta = SPEAKER_META[u.speaker] ?? { label: u.speaker, colorClass: '' }
          const role = roles[u.speaker] ?? 'Unknown'
          return (
            <li key={idx} className={`spk-utterance ${meta.colorClass}`}>
              <div className="spk-utterance-header">
                <span className="spk-utterance-speaker">{meta.label}</span>
                {role !== 'Unknown' && (
                  <span className="spk-utterance-role">{role}</span>
                )}
                <span className="spk-utterance-time">
                  {formatTime(u.startTime)}–{formatTime(u.endTime)}
                </span>
              </div>
              <p className="spk-utterance-text">{u.text}</p>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

// ---------------------------------------------------------------------------
// ExtractionSummary — pure calculation, no API calls
// ---------------------------------------------------------------------------
/**
 * Counts how many note fields have real content vs are missing or uncertain.
 * Numbers are calculated from the actual note — nothing is hard-coded.
 */
function ExtractionSummary({ noteState, isDemo }) {
  const summary = useMemo(() => {
    const stringFields = [
      noteState.patient?.name,
      noteState.patient?.sex,
      noteState.chief_complaint,
      noteState.duration,
      noteState.history,
      noteState.assessment,
      noteState.follow_up,
    ]
    const arrayFields = [
      noteState.symptoms,
      noteState.observations,
      noteState.medications_mentioned,
    ]
    const agePresent = noteState.patient?.age !== null && noteState.patient?.age !== undefined && noteState.patient?.age !== ''

    let extracted = 0
    if (agePresent) extracted++
    stringFields.forEach((f) => { if (f && String(f).trim()) extracted++ })
    arrayFields.forEach((a) => { if (Array.isArray(a) && a.length > 0) extracted++ })

    const missing  = noteState.missing_information?.length ?? 0
    const uncertain = noteState.uncertain_fields?.length ?? 0

    return { extracted, missing, uncertain }
  }, [noteState])

  return (
    <div className="cnr-extraction-summary" aria-label="Extraction quality summary">
      <span className="cnr-summary-title">Extraction summary</span>
      {isDemo && <span className="cnr-summary-demo-tag">DEMO</span>}
      <div className="cnr-summary-chips">
        <span className="cnr-summary-chip cnr-summary-chip--ok">
          ✓ {summary.extracted} field{summary.extracted !== 1 ? 's' : ''} extracted
        </span>
        {summary.missing > 0 && (
          <span className="cnr-summary-chip cnr-summary-chip--warn">
            ⚠ {summary.missing} field{summary.missing !== 1 ? 's' : ''} missing
          </span>
        )}
        {summary.uncertain > 0 && (
          <span className="cnr-summary-chip cnr-summary-chip--review">
            ⚠ {summary.uncertain} field{summary.uncertain !== 1 ? 's' : ''} needs review
          </span>
        )}
        {summary.missing === 0 && summary.uncertain === 0 && (
          <span className="cnr-summary-chip cnr-summary-chip--ok">
            ✓ No issues flagged
          </span>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
/**
 * ClinicalNoteReview
 *
 * Props:
 *   note                  {object}       Structured clinical note
 *   transcript            {string}       Original transcript (read-only)
 *   isDemo                {boolean}      Show DEMO DATA banner
 *   bedrockFailed         {boolean}      True when Bedrock extraction failed;
 *                                        shows a manual-entry notice
 *   initialConsultationId {string|null}  MongoDB _id if opening a saved doc
 *   initialStatus         {'draft'|'approved'}  PERSISTED consultation status
 *                                        from GET /api/consultations/:id.
 *                                        'approved' renders the read-only
 *                                        finalized view; anything else starts
 *                                        as an editable draft.  The component
 *                                        NEVER derives approved state from the
 *                                        note payload or localStorage — only
 *                                        from this prop or from a successful
 *                                        explicit approval action.
 *   onBack                {function}     Called on "← Back"
 *   onSaved               {function(id)} Called after every successful API save
 */
function ClinicalNoteReview({
  note,
  transcript,
  isDemo = false,
  bedrockFailed = false,
  detectedLanguages = [],
  speakerUtterances = [],
  initialSpeakerRoleMapping = {},
  initialConsultationId = null,
  initialStatus = 'draft',
  patientId   = null,
  patientName = null,
  consentEventId = null,
  onBack,
  onSaved,
}) {
  const [noteState, dispatch]   = useReducer(noteReducer, note)
  const [noteStatus, setNoteStatus] = useState(
    initialStatus === 'approved' ? STATUS.APPROVED : STATUS.DRAFT
  )
  const [consultationId, setConsultationId] = useState(initialConsultationId)
  const [isSaving, setIsSaving] = useState(false)
  const [validationError, setValidationError] = useState('')
  const [saveMessage, setSaveMessage]  = useState('')
  const [saveError, setSaveError]      = useState('')
  const saveTimerRef = useRef(null)

  // Current speaker role mapping — updated live as the doctor changes selects.
  // Seeded from initialSpeakerRoleMapping when a saved doc is reopened.
  const [speakerRoleMapping, setSpeakerRoleMapping] = useState(
    () => ({ spk_0: 'Unknown', spk_1: 'Unknown', ...initialSpeakerRoleMapping })
  )

  // Approval checklist — one boolean per CHECKLIST_ITEMS entry.
  // Starts all-false; reset whenever the component represents a fresh draft.
  const [checklist, setChecklist] = useState({ 0: false, 1: false, 2: false })

  function toggleChecklistItem(idx) {
    setChecklist((prev) => ({ ...prev, [idx]: !prev[idx] }))
  }

  const allChecklistChecked = CHECKLIST_ITEMS.every((_, i) => checklist[i])

  // Restore draft from localStorage on first mount (same transcript prefix).
  // Premature-approval fix: the restore is FIELD-ONLY — the persisted draft
  // note and consultation id come back, but the stored status never does.
  // A stale "Approved" flag from a previously approved consultation must not
  // lock a new review; approved state derives exclusively from the persisted
  // consultation status (initialStatus) or a successful explicit approval.
  useEffect(() => {
    if (initialConsultationId) return  // opened from history — don't overwrite
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (parsed && parsed._transcript === transcript?.slice(0, 80)) {
          dispatch({ type: 'RESET', note: parsed })
          setNoteStatus(STATUS.DRAFT)
          if (parsed._id) setConsultationId(parsed._id)
        }
      }
    } catch { /* malformed — ignore */ }
  }, [transcript, initialConsultationId])

  // Reset checklist whenever a fresh (non-approved) draft is opened.
  // If opened from history and already approved, keep checklist irrelevant.
  useEffect(() => {
    if (!initialConsultationId) {
      setChecklist({ 0: false, 1: false, 2: false })
    }
  }, [initialConsultationId, transcript])

  useEffect(() => () => clearTimeout(saveTimerRef.current), [])

  const evidenceMap = buildEvidenceMap(transcript)
  const isApproved  = noteStatus === STATUS.APPROVED

  // ── localStorage mirror ──────────────────────────────────────────────────
  function persistLocal(state, status, id) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        ...state,
        _transcript: transcript?.slice(0, 80),
        _status: status,
        _id: id ?? null,
      }))
    } catch { /* quota exceeded — fail silently */ }
  }

  // ── Flash a timed message ────────────────────────────────────────────────
  function flashMessage(msg) {
    setSaveMessage(msg)
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => setSaveMessage(''), 4000)
  }

  // ── Save draft ───────────────────────────────────────────────────────────
  async function saveDraft() {
    setIsSaving(true)
    setSaveError('')
    setValidationError('')

    // New consultations require a patientId (Phase 3B.2B).
    // A consultationId being present means this is an existing doc — patientId
    // is already stored on the backend and cannot be changed via PUT.
    if (!consultationId && !patientId) {
      setValidationError('No patient selected. Go back and select a patient before saving.')
      setIsSaving(false)
      return
    }

    const payload = {
      transcript,
      note: noteState,
      status: 'draft',
      speakerUtterances,
      detectedLanguages,
      speakerRoleMapping,
      // Only include patientId for new consultations (POST).
      // PUT ignores it on the backend (immutable after creation).
      ...(!consultationId && patientId ? { patientId } : {}),
      // Include server-issued consent event ID on POST (new consultation) only.
      // For PUT (existing doc) consent is already persisted — backend ignores it.
      ...(!consultationId && consentEventId ? { consentEventId } : {}),
    }

    try {
      const data = await apiSave(consultationId, payload)
      if (!data.success) {
        setSaveError(data.message || 'Save failed.')
        setIsSaving(false)
        return
      }
      const id = data.consultation._id
      setConsultationId(id)
      persistLocal(noteState, STATUS.DRAFT, id)
      flashMessage(`Draft saved. ID: ${id}`)
      onSaved?.(id)
    } catch {
      setSaveError('Network error — draft not saved.')
    }

    setIsSaving(false)
  }

  // ── Approve ──────────────────────────────────────────────────────────────
  async function approveNote() {
    setValidationError('')
    setSaveError('')

    if (!noteState.chief_complaint?.trim()) {
      setValidationError('Chief complaint is required before approving.')
      return
    }

    // Lab tests section must be explicitly resolved before approving.
    const hasLabTests      = Array.isArray(noteState.lab_tests_recommended) && noteState.lab_tests_recommended.some(t => t.trim())
    const labNotApplicable = noteState.lab_tests_not_applicable === true
    if (!hasLabTests && !labNotApplicable) {
      setValidationError('Lab tests: add at least one recommended test or select "Not applicable" before approving.')
      return
    }

    // New consultations require a patientId (Phase 3B.2B).
    if (!consultationId && !patientId) {
      setValidationError('No patient selected. Go back and select a patient before approving.')
      return
    }

    setIsSaving(true)
    const payload = {
      transcript,
      note: noteState,
      status: 'approved',
      speakerUtterances,
      detectedLanguages,
      speakerRoleMapping,
      ...(!consultationId && patientId ? { patientId } : {}),
      // Include server-issued consent event ID on POST (new consultation) only.
      ...(!consultationId && consentEventId ? { consentEventId } : {}),
    }

    try {
      const data = await apiSave(consultationId, payload)
      if (!data.success) {
        setSaveError(data.message || 'Approval failed.')
        setIsSaving(false)
        return
      }
      const id = data.consultation._id
      setConsultationId(id)
      setNoteStatus(STATUS.APPROVED)
      persistLocal(noteState, STATUS.APPROVED, id)
      setSaveMessage(`✅ Approved and saved. ID: ${id}`)
      onSaved?.(id)
    } catch {
      setSaveError('Network error — approval not saved.')
    }

    setIsSaving(false)
  }

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <div className="cnr-wrapper">

      {/* AI draft banner — hidden once the note is approved, so the
          review screen never shows contradictory draft + approved messaging */}
      {!isApproved && (
        <div className="cnr-draft-banner" role="status">
          <span aria-hidden="true">⚠️</span>
          AI-generated draft — Doctor review required
        </div>
      )}

      {/* Patient context banner — shown when arriving from NewConsultationPage */}
      {patientName && (
        <div className="cnr-patient-banner" role="status" aria-label="Selected patient">
          <span className="cnr-patient-banner-icon" aria-hidden="true">👤</span>
          <span className="cnr-patient-banner-text">
            Patient: <strong>{patientName}</strong>
          </span>
        </div>
      )}

      {/* Demo notice */}
      {isDemo && (
        <div className="cnr-demo-banner" role="status">
          <strong>DEMO DATA</strong> — Generated from a hardcoded sample transcript.
          Not a real AI output.
        </div>
      )}

      {/* Bedrock extraction failed — manual entry required */}
      {bedrockFailed && !isDemo && (
        <div className="cnr-bedrock-failed-banner" role="alert">
          <strong>Note extraction unavailable.</strong> The transcript has been preserved
          in the panel on the right. Please review the transcript and fill in the
          clinical note fields manually before approving.
        </div>
      )}

      {/* Safety statement */}
      <p className="cnr-safety">
        VoiceScribe does not diagnose or prescribe. The doctor reviews and
        approves the documentation.
      </p>

      {/* Top bar */}
      <div className="cnr-topbar">
        <button type="button" className="cnr-back-btn" onClick={onBack}>
          ← Back
        </button>
        <div className="cnr-topbar-right">
          {consultationId && (
            <span className="cnr-db-id" title="MongoDB document ID">
              ID: <code>{consultationId}</code>
            </span>
          )}
          <span className={`cnr-status-pill cnr-status-${noteStatus.toLowerCase()}`}>
            {noteStatus}
          </span>
        </div>
      </div>

      {/* Approved banner */}
      {isApproved && (
        <div className="cnr-approved-banner" role="status">
          <span aria-hidden="true">✅</span> Note approved and finalized.
          No further changes are permitted.
        </div>
      )}

      {/* Extraction quality summary */}
      <ExtractionSummary noteState={noteState} isDemo={isDemo} />

      {/* Two-column layout */}
      <div className="cnr-layout">

        {/* Left: editable note */}
        <section className="cnr-note-panel" aria-label="Clinical note editor">
          <h2 className="cnr-panel-title">Clinical Note</h2>

          {/* Patient */}
          <fieldset className="cnr-fieldset">
            <legend className="cnr-legend">Patient</legend>
            <div className="cnr-row">
              <Field label="Name"   id="patient-name" value={noteState.patient?.name}
                onChange={(v) => dispatch({ type: 'SET_PATIENT_FIELD', field: 'name', value: v })}
                placeholder="Not stated" disabled={isApproved} />
              <Field label="Age"    id="patient-age"  value={noteState.patient?.age ?? ''}
                onChange={(v) => dispatch({
                  type: 'SET_PATIENT_FIELD', field: 'age',
                  value: v === '' ? null : Number(v),
                })}
                placeholder="Not stated" disabled={isApproved} />
              <Field label="Sex"    id="patient-sex"  value={noteState.patient?.sex}
                onChange={(v) => dispatch({ type: 'SET_PATIENT_FIELD', field: 'sex', value: v })}
                placeholder="Not stated" disabled={isApproved} />
            </div>
          </fieldset>

          {/* Consultation */}
          <fieldset className="cnr-fieldset">
            <legend className="cnr-legend">Consultation</legend>
            <Field label="Chief complaint" id="chief-complaint"
              value={noteState.chief_complaint}
              onChange={(v) => dispatch({ type: 'SET_FIELD', field: 'chief_complaint', value: v })}
              placeholder="Primary reason for visit" required disabled={isApproved} />
            <EditableList label="Symptoms" fieldKey="symptoms"
              items={noteState.symptoms ?? []} dispatch={dispatch}
              evidenceMap={evidenceMap} disabled={isApproved} />
            <Field label="Duration / onset" id="duration" value={noteState.duration}
              onChange={(v) => dispatch({ type: 'SET_FIELD', field: 'duration', value: v })}
              placeholder="e.g. fever for 3 days" disabled={isApproved} />
            <TextArea label="Relevant history" id="history" value={noteState.history}
              onChange={(v) => dispatch({ type: 'SET_FIELD', field: 'history', value: v })}
              placeholder="Past medical history mentioned in the consultation"
              disabled={isApproved} />
          </fieldset>

          {/* Clinical findings */}
          <fieldset className="cnr-fieldset">
            <legend className="cnr-legend">Clinical findings</legend>
            <EditableList label="Observations" fieldKey="observations"
              items={noteState.observations ?? []} dispatch={dispatch}
              evidenceMap={evidenceMap} disabled={isApproved} />
            <TextArea label="Assessment" id="assessment" value={noteState.assessment}
              onChange={(v) => dispatch({ type: 'SET_FIELD', field: 'assessment', value: v })}
              placeholder="Clinician's assessment as stated in the consultation"
              rows={4} disabled={isApproved} />
            <EditableList label="Medications mentioned" fieldKey="medications_mentioned"
              items={noteState.medications_mentioned ?? []} dispatch={dispatch}
              evidenceMap={null} disabled={isApproved} />
            <Field label="Follow-up" id="follow-up" value={noteState.follow_up}
              onChange={(v) => dispatch({ type: 'SET_FIELD', field: 'follow_up', value: v })}
              placeholder="Follow-up instructions stated in the consultation"
              disabled={isApproved} />
          </fieldset>

          {/* Lab tests recommended */}
          <LabTestsSection
            noteState={noteState}
            dispatch={dispatch}
            disabled={isApproved}
          />

          {/* Quality flags */}
          <fieldset className="cnr-fieldset cnr-fieldset--flags">
            <legend className="cnr-legend cnr-legend--flags">⚠ Quality flags</legend>
            <EditableList label="Missing information" fieldKey="missing_information"
              items={noteState.missing_information ?? []} dispatch={dispatch}
              evidenceMap={null} disabled={isApproved} />
            <EditableList label="Uncertain fields" fieldKey="uncertain_fields"
              items={noteState.uncertain_fields ?? []} dispatch={dispatch}
              evidenceMap={null} disabled={isApproved} />
          </fieldset>

          {/* Action footer */}
          {!isApproved && (
            <div className="cnr-actions">
              {validationError && (
                <p className="cnr-validation-error" role="alert">{validationError}</p>
              )}
              {saveError && (
                <p className="cnr-validation-error" role="alert">{saveError}</p>
              )}
              {saveMessage && (
                <p className="cnr-save-message" role="status">{saveMessage}</p>
              )}

              {/* Approval checklist — must be complete before approving */}
              <ApprovalChecklist
                checked={checklist}
                onChange={toggleChecklistItem}
                disabled={isSaving}
                approved={false}
              />

              <div className="cnr-action-row">
                <button type="button" className="cnr-btn cnr-btn-secondary"
                  onClick={saveDraft} disabled={isSaving}>
                  {isSaving ? 'Saving…' : 'Save draft'}
                </button>
                <button
                  type="button"
                  className="cnr-btn cnr-btn-primary"
                  onClick={approveNote}
                  disabled={isSaving || !allChecklistChecked}
                  title={!allChecklistChecked ? 'Complete the approval checklist to enable this button.' : undefined}
                  aria-describedby={!allChecklistChecked ? 'checklist-hint' : undefined}
                >
                  {isSaving ? 'Saving…' : 'Approve & finalize'}
                </button>
              </div>
            </div>
          )}

          {isApproved && (
            <div className="cnr-actions">
              {/* Collapsed approved-state checklist */}
              <ApprovalChecklist
                checked={{ 0: true, 1: true, 2: true }}
                onChange={() => {}}
                disabled
                approved
              />
              {saveMessage && (
                <p className="cnr-save-message" role="status">{saveMessage}</p>
              )}
            </div>
          )}
        </section>

        {/* Right: transcript panel */}
        <aside className="cnr-transcript-panel" aria-label="Original transcript">
          <h2 className="cnr-panel-title">Transcript evidence</h2>
          <LanguageIndicator languages={detectedLanguages} />
          <p className="cnr-transcript-hint">
            Read-only. Verify each field against what was actually said.
          </p>
          <div className="cnr-transcript-box" tabIndex={0}>
            {transcript
              ? transcript
              : <span className="cnr-empty">No transcript available.</span>}
          </div>
          <SpeakerView
            utterances={speakerUtterances}
            initialRoles={speakerRoleMapping}
            onRolesChange={setSpeakerRoleMapping}
          />
        </aside>
      </div>
    </div>
  )
}

export default ClinicalNoteReview

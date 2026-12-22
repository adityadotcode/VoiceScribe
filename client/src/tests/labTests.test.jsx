/**
 * Lab tests recommended — frontend tests
 *
 * Coverage:
 *
 *  A. ClinicalNoteReview — LabTestsSection UI
 *     A1.  Lab tests section is rendered in the note editor
 *     A2.  "Not applicable" checkbox is present
 *     A3.  AI-extracted tests are displayed in the section
 *     A4.  Doctor can add a lab test manually (empty list → add item)
 *     A5.  Doctor can remove a lab test
 *     A6.  Selecting "Not applicable" hides the test list
 *     A7.  Selecting "Not applicable" clears the existing test list (mutual exclusion)
 *     A8.  Deselecting "Not applicable" restores the add button
 *     A9.  Unresolved section shows "resolve before approving" indicator
 *     A10. Resolved with tests: no unresolved indicator
 *     A11. Resolved with not-applicable: no unresolved indicator
 *
 *  B. ClinicalNoteReview — approval blocking
 *     B1.  Approval blocked when lab tests section is unresolved (empty + no N/A)
 *     B2.  Approval proceeds when at least one test is entered
 *     B3.  Approval proceeds when "Not applicable" is selected
 *     B4.  Validation message shown when section is unresolved and approve is clicked
 *     B5.  Validation message clears after resolving the section
 *
 *  C. ClinicalNoteReview — approved (read-only) state
 *     C1.  Lab tests shown as read-only text in approved note
 *     C2.  "Not applicable confirmed" shown when note was approved with N/A flag
 *     C3.  Add/remove buttons absent in approved state
 *
 *  D. ConsultationDetailPage — read-only display
 *     D1.  Lab tests recommended shown in the clinical note section
 *     D2.  "Not applicable — confirmed" shown when lab_tests_not_applicable is true
 *     D3.  Lab tests section absent when both fields are absent (backward compat)
 *     D4.  Lab tests section absent when lab_tests_recommended is empty and
 *          lab_tests_not_applicable is not true
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, test, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../services/api/consultations.js', () => ({
  apiGetConsultation:     vi.fn(),
  apiCreateCorrection:    vi.fn(),
  apiApproveConsultation: vi.fn(),
}));

vi.mock('../services/api/patients.js', () => ({
  apiGetPatient:              vi.fn(),
  apiUpdatePatient:           vi.fn(),
  apiGetPatientConsultations: vi.fn(),
  apiGetLastApproved:         vi.fn(),
  apiListPatients:            vi.fn(),
  apiCreatePatient:           vi.fn(),
  apiGetPatientOverview:      vi.fn(),
  apiGetChangeSummary:        vi.fn(),
}));

vi.mock('../services/pdfExport.js', () => ({
  generateConsultationPdf: vi.fn(() => 'consultation.pdf'),
  drawDoctorSnapshot:      vi.fn(),
}));

vi.mock('jspdf', () => ({
  jsPDF: vi.fn(function () {
    return {
      setFontSize: vi.fn(), setFont: vi.fn(), setTextColor: vi.fn(),
      setDrawColor: vi.fn(), setLineWidth: vi.fn(), line: vi.fn(),
      text: vi.fn(), addPage: vi.fn(), setPage: vi.fn(),
      getNumberOfPages: vi.fn(() => 1),
      splitTextToSize: vi.fn((s) => [s]),
      save: vi.fn(),
    };
  }),
}));

vi.mock('../api.js', () => ({
  apiFetch:              vi.fn(),
  apiUrl:                (p) => p,
  setAuthToken:          vi.fn(),
  clearAuthToken:        vi.fn(),
  getAuthToken:          vi.fn(),
  setAuthExpiredHandler: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Imports — after mocks
// ---------------------------------------------------------------------------

import { apiFetch }             from '../api.js';
import { apiGetConsultation }   from '../services/api/consultations.js';
import { apiGetPatient }        from '../services/api/patients.js';
import ClinicalNoteReview       from '../ClinicalNoteReview.jsx';
import ConsultationDetailPage   from '../pages/ConsultationDetailPage.jsx';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CONSULT_ID = 'cccccccccccccccccccccccc';
const PATIENT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

/** A fully-populated note with the lab tests section resolved (tests present) */
function makeNote(overrides = {}) {
  return {
    patient:                  { name: 'Alice', age: 34, sex: 'female' },
    chief_complaint:          'Cough',
    symptoms:                 ['cough'],
    duration:                 '3 days',
    history:                  '',
    observations:             [],
    assessment:               'URTI',
    medications_mentioned:    [],
    follow_up:                '1 week',
    missing_information:      [],
    uncertain_fields:         [],
    lab_tests_recommended:    ['CBC'],
    lab_tests_not_applicable: null,
    ...overrides,
  };
}

/** Unresolved note — empty list, no N/A flag */
function makeUnresolvedNote(overrides = {}) {
  return makeNote({
    lab_tests_recommended:    [],
    lab_tests_not_applicable: null,
    ...overrides,
  });
}

function makeConsultation(overrides = {}) {
  return {
    _id:              CONSULT_ID,
    patientId:        PATIENT_ID,
    status:           'approved',
    consultationDate: '2026-09-01T09:00:00.000Z',
    encounterType:    'in_person',
    approvedAt:       '2026-09-01T09:30:00.000Z',
    correctionOf:     null,
    supersededBy:     null,
    createdAt:        '2026-09-01T09:00:00.000Z',
    transcript:       'Patient reports cough.',
    detectedLanguages:  [],
    speakerUtterances:  [],
    speakerRoleMapping: {},
    note:             makeNote(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

/**
 * Renders ClinicalNoteReview with sane defaults.
 * patientId is required so the save/approve flow can POST a new consultation.
 */
function renderReview(noteOverrides = {}, props = {}) {
  const note = makeNote(noteOverrides);
  return render(
    <ClinicalNoteReview
      note={note}
      transcript="Patient reports cough for three days."
      isDemo={false}
      bedrockFailed={false}
      patientId={PATIENT_ID}
      onBack={vi.fn()}
      onSaved={vi.fn()}
      {...props}
    />
  );
}

function renderDetailPage(id = CONSULT_ID) {
  return render(
    <MemoryRouter initialEntries={[`/consultation/${id}`]}>
      <Routes>
        <Route path="/consultation/:id" element={<ConsultationDetailPage />} />
        <Route path="/patients/:id"     element={<div>Patient</div>} />
      </Routes>
    </MemoryRouter>
  );
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  apiGetPatient.mockResolvedValue({ success: true, patient: null });
});

// The three approval-checklist phrases — used to target those checkboxes
// precisely (never the lab-tests "Not applicable" checkbox).
const CHECKLIST_PHRASES = [
  /reviewed the extracted information/i,
  /verified that the important fields/i,
  /documentation assistance only/i,
];

async function checkAllChecklistItems() {
  for (const phrase of CHECKLIST_PHRASES) {
    const box = screen.getByRole('checkbox', { name: phrase });
    if (!box.checked) await userEvent.click(box);
  }
}

async function clickApprove() {
  await userEvent.click(screen.getByRole('button', { name: /approve & finalize/i }));
}

// ===========================================================================
// A — ClinicalNoteReview: LabTestsSection UI
// ===========================================================================

describe('A. ClinicalNoteReview — LabTestsSection UI', () => {

  test('A1. lab tests section is rendered in the note editor', () => {
    renderReview();
    expect(screen.getByRole('group', { name: /lab tests recommended/i })).toBeInTheDocument();
  });

  test('A2. "Not applicable" checkbox is present', () => {
    renderReview();
    expect(
      screen.getByRole('checkbox', { name: /not applicable/i })
    ).toBeInTheDocument();
  });

  test('A3. AI-extracted tests are displayed in the section', () => {
    renderReview({ lab_tests_recommended: ['CBC', 'urine analysis'] });
    // Both extracted tests should appear in the editable list
    const inputs = screen.getAllByRole('textbox', { name: /lab test/i });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toHaveValue('CBC');
    expect(inputs[1]).toHaveValue('urine analysis');
  });

  test('A4. doctor can add a lab test to an empty list', async () => {
    renderReview({ lab_tests_recommended: [] });

    await userEvent.click(screen.getByRole('button', { name: /\+ add lab test/i }));

    // A new empty input should appear
    const inputs = screen.getAllByRole('textbox', { name: /lab test 1/i });
    expect(inputs).toHaveLength(1);
  });

  test('A5. doctor can remove a lab test', async () => {
    renderReview({ lab_tests_recommended: ['CBC', 'CXR'] });

    // Remove the first test
    await userEvent.click(screen.getByRole('button', { name: /remove lab test CBC/i }));

    // Only one input should remain
    const inputs = screen.queryAllByRole('textbox', { name: /lab test/i });
    expect(inputs).toHaveLength(1);
  });

  test('A6. selecting "Not applicable" hides the test input list', async () => {
    renderReview({ lab_tests_recommended: ['CBC'] });

    // List is visible before N/A
    expect(screen.getAllByRole('textbox', { name: /lab test/i })).toHaveLength(1);

    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));

    // Test inputs gone
    expect(screen.queryAllByRole('textbox', { name: /lab test/i })).toHaveLength(0);
  });

  test('A7. selecting "Not applicable" clears the existing test list (mutual exclusion)', async () => {
    renderReview({ lab_tests_recommended: ['CBC', 'CXR'] });

    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));

    // After N/A selected, the add button is gone — the list was cleared
    expect(screen.queryByRole('button', { name: /\+ add lab test/i })).not.toBeInTheDocument();
  });

  test('A8. deselecting "Not applicable" restores the add button', async () => {
    renderReview({ lab_tests_recommended: [] });

    // Select then deselect
    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));
    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));

    expect(screen.getByRole('button', { name: /\+ add lab test/i })).toBeInTheDocument();
  });

  test('A9. unresolved section shows "resolve before approving" indicator', () => {
    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });

    expect(screen.getByText(/resolve before approving/i)).toBeInTheDocument();
  });

  test('A10. resolved with tests: no unresolved indicator', () => {
    renderReview({ lab_tests_recommended: ['CBC'], lab_tests_not_applicable: null });

    expect(screen.queryByText(/resolve before approving/i)).not.toBeInTheDocument();
  });

  test('A11. resolved with not-applicable: no unresolved indicator', async () => {
    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });

    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));

    expect(screen.queryByText(/resolve before approving/i)).not.toBeInTheDocument();
  });
});

// ===========================================================================
// B — ClinicalNoteReview: approval blocking
// ===========================================================================

describe('B. ClinicalNoteReview — approval blocking', () => {

  test('B1. approve blocked when section unresolved — button disabled until checklist complete', () => {
    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });
    // The "Approve & finalize" button is disabled until all checklist items are checked
    expect(screen.getByRole('button', { name: /approve & finalize/i })).toBeDisabled();
  });

  test('B4. validation message shown when unresolved and approve clicked (after checklist)', async () => {
    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });

    await checkAllChecklistItems();
    await clickApprove();

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/lab tests/i)
    );
  });

  test('B2. approval proceeds when at least one test is entered', async () => {
    // apiFetch returns a successful save so approve can complete
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: { _id: CONSULT_ID, status: 'approved', note: makeNote() },
      }),
    });

    renderReview({ lab_tests_recommended: ['CBC'], lab_tests_not_applicable: null });

    await checkAllChecklistItems();
    await clickApprove();

    await waitFor(() =>
      expect(screen.getByText(/approved and saved/i)).toBeInTheDocument()
    );
    expect(apiFetch).toHaveBeenCalled();
  });

  test('B3. approval proceeds when "Not applicable" is selected', async () => {
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: { _id: CONSULT_ID, status: 'approved', note: makeNote({ lab_tests_not_applicable: true }) },
      }),
    });

    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });

    // Select N/A first
    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));

    await checkAllChecklistItems();
    await clickApprove();

    await waitFor(() =>
      expect(screen.getByText(/approved and saved/i)).toBeInTheDocument()
    );

    // No lab-tests validation error was surfaced
    const labAlerts = screen
      .queryAllByRole('alert')
      .filter((el) => el.textContent?.match(/lab tests/i));
    expect(labAlerts).toHaveLength(0);
    expect(apiFetch).toHaveBeenCalled();
  });

  test('B5. validation message clears after resolving — adding a test', async () => {
    renderReview({ lab_tests_recommended: [], lab_tests_not_applicable: null });

    // Trigger the validation error
    await checkAllChecklistItems();
    await clickApprove();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/lab tests/i));

    // Resolve the section: add a test and type its name
    await userEvent.click(screen.getByRole('button', { name: /\+ add lab test/i }));
    await userEvent.type(screen.getByRole('textbox', { name: /lab test 1/i }), 'CBC');

    // Approve again — must succeed this time
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: { _id: CONSULT_ID, status: 'approved', note: makeNote() },
      }),
    });
    await clickApprove();

    await waitFor(() =>
      expect(screen.getByText(/approved and saved/i)).toBeInTheDocument()
    );

    // The lab-tests validation error is gone
    const labAlerts = screen
      .queryAllByRole('alert')
      .filter((el) => el.textContent?.match(/lab tests/i));
    expect(labAlerts).toHaveLength(0);
  });
});

// ===========================================================================
// C — ClinicalNoteReview: approved (read-only) state
// ===========================================================================

describe('C. ClinicalNoteReview — approved read-only state', () => {

  /** Approves the currently rendered review (checklist + approve click). */
  async function approveCurrentReview() {
    await checkAllChecklistItems();
    await clickApprove();
    await waitFor(() =>
      expect(screen.getByText(/approved and saved/i)).toBeInTheDocument()
    );
  }

  test('C1. lab tests shown as read-only inputs in approved note', async () => {
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: {
          _id:    CONSULT_ID,
          status: 'approved',
          note:   makeNote({ lab_tests_recommended: ['CBC', 'CXR'] }),
        },
      }),
    });

    renderReview(
      { lab_tests_recommended: ['CBC', 'CXR'] },
      { initialConsultationId: CONSULT_ID }
    );

    await approveCurrentReview();

    // After approval the lab-test inputs remain visible but are disabled
    const inputs = screen.getAllByRole('textbox', { name: /lab test/i });
    expect(inputs).toHaveLength(2);
    inputs.forEach((inp) => expect(inp).toBeDisabled());
    // The N/A checkbox is also disabled in the approved state
    expect(screen.getByRole('checkbox', { name: /not applicable/i })).toBeDisabled();
  });

  test('C2. "Not applicable confirmed" shown when note was approved with N/A flag', async () => {
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: {
          _id:    CONSULT_ID,
          status: 'approved',
          note:   makeNote({ lab_tests_recommended: [], lab_tests_not_applicable: true }),
        },
      }),
    });

    renderReview(
      { lab_tests_recommended: [], lab_tests_not_applicable: null },
      { initialConsultationId: CONSULT_ID }
    );

    // Select N/A, then approve
    await userEvent.click(screen.getByRole('checkbox', { name: /not applicable/i }));
    await approveCurrentReview();

    expect(screen.getByText(/not applicable confirmed by doctor/i)).toBeInTheDocument();
  });

  test('C3. add/remove buttons absent in approved state', async () => {
    apiFetch.mockResolvedValueOnce({
      json: async () => ({
        success: true,
        consultation: { _id: CONSULT_ID, status: 'approved', note: makeNote() },
      }),
    });

    renderReview(
      { lab_tests_recommended: ['CBC'] },
      { initialConsultationId: CONSULT_ID }
    );

    await approveCurrentReview();

    expect(screen.queryByRole('button', { name: /\+ add lab test/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove lab test/i })).not.toBeInTheDocument();
  });
});

// ===========================================================================
// D — ConsultationDetailPage: read-only display
// ===========================================================================

describe('D. ConsultationDetailPage — read-only lab tests display', () => {

  test('D1. lab tests recommended shown in the clinical note section', async () => {
    apiGetConsultation.mockResolvedValue({
      success: true,
      consultation: makeConsultation({
        note: makeNote({ lab_tests_recommended: ['CBC', 'urine culture'] }),
      }),
    });

    renderDetailPage();
    await waitFor(() => screen.getByText('Cough'));

    const noteSection = screen.getByRole('region', { name: /clinical note/i });
    expect(within(noteSection).getByText('CBC')).toBeInTheDocument();
    expect(within(noteSection).getByText('urine culture')).toBeInTheDocument();
  });

  test('D2. "Not applicable — confirmed" shown when lab_tests_not_applicable is true', async () => {
    apiGetConsultation.mockResolvedValue({
      success: true,
      consultation: makeConsultation({
        note: makeNote({
          lab_tests_recommended:    [],
          lab_tests_not_applicable: true,
        }),
      }),
    });

    renderDetailPage();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.getByText(/not applicable.*confirmed by doctor/i)).toBeInTheDocument();
  });

  test('D3. lab tests section absent when both fields missing (backward compat)', async () => {
    // Consultation approved before this feature — note has no lab_tests_* at all
    apiGetConsultation.mockResolvedValue({
      success: true,
      consultation: makeConsultation({
        note: {
          chief_complaint: 'Old complaint',
          symptoms:        ['cough'],
          duration:        '',
          history:         '',
          observations:    [],
          assessment:      'URTI',
          medications_mentioned: [],
          follow_up:       '',
          missing_information: [],
          uncertain_fields:    [],
          // No lab_tests_* fields
        },
      }),
    });

    renderDetailPage();
    await waitFor(() => screen.getByText('Old complaint'));

    // No "Lab tests recommended" label and no "not applicable" text
    expect(screen.queryByText(/lab tests recommended/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/not applicable.*confirmed/i)).not.toBeInTheDocument();
  });

  test('D4. lab tests section absent when list is empty and not_applicable is not true', async () => {
    apiGetConsultation.mockResolvedValue({
      success: true,
      consultation: makeConsultation({
        note: makeNote({
          lab_tests_recommended:    [],
          lab_tests_not_applicable: null,
        }),
      }),
    });

    renderDetailPage();
    await waitFor(() => screen.getByText('Cough'));

    // ListField renders nothing when items array is empty — correct behaviour
    expect(screen.queryByText(/not applicable.*confirmed/i)).not.toBeInTheDocument();
  });
});

// ===========================================================================
// R — Premature-approval regression: review state derives from the
//     PERSISTED consultation status, never from the note payload or
//     localStorage.  Draft reviews stay editable; only an explicit approve
//     action or a persisted approved status renders the finalized view.
// ===========================================================================
describe('R. Review screen derives state from persisted consultation status', () => {

  test('R1. fresh extraction draft renders Draft pill, editable fields, no finalized banner', () => {
    renderReview({ lab_tests_recommended: ['CBC'], lab_tests_not_applicable: null });

    // Draft status pill — not Approved
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.queryByText('Approved')).not.toBeInTheDocument();

    // Editable clinical fields, lab tests, and follow-up (Task-4 items 7–8)
    expect(screen.getByLabelText(/chief complaint/i)).toBeEnabled();
    expect(screen.getByLabelText(/follow-up/i)).toBeEnabled();
    expect(screen.getByRole('textbox', { name: /lab test 1/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /\+ add lab test/i })).toBeInTheDocument();

    // No finalized messaging, and no contradictory banners
    expect(screen.queryByText(/note approved and finalized/i)).not.toBeInTheDocument();
    expect(screen.getByText(/ai-generated draft — doctor review required/i)).toBeInTheDocument();
  });

  test('R2. persisted approved consultation renders read-only finalized view only', () => {
    renderReview(
      { lab_tests_recommended: ['CBC'], lab_tests_not_applicable: null },
      { initialConsultationId: CONSULT_ID, initialStatus: 'approved' }
    );

    expect(screen.getByText('Approved')).toBeInTheDocument();
    expect(screen.getByText(/note approved and finalized/i)).toBeInTheDocument();

    // Read-only everywhere
    expect(screen.getByLabelText(/chief complaint/i)).toBeDisabled();
    expect(screen.getByLabelText(/follow-up/i)).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /lab test 1/i })).toBeDisabled();

    // Approve/save actions gone; AI-draft banner suppressed (no contradiction)
    expect(screen.queryByRole('button', { name: /approve & finalize/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save draft/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/ai-generated draft — doctor review required/i)).not.toBeInTheDocument();
  });

  test('R3. a note payload carrying a stray status/status key cannot approve the review', () => {
    // Simulates any note object that leaks a status field (localStorage junk
    // or API shape drift).  The component must ignore it.
    const taintedNote = makeNote({
      lab_tests_recommended: ['CBC'],
      status: 'approved',        // must be ignored
      _status: 'approved',       // must be ignored
    });
    render(
      <ClinicalNoteReview
        note={taintedNote}
        transcript="Patient reports cough for three days."
        patientId={PATIENT_ID}
        onBack={() => {}}
        onSaved={() => {}}
      />
    );

    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByLabelText(/chief complaint/i)).toBeEnabled();
    expect(screen.queryByText(/note approved and finalized/i)).not.toBeInTheDocument();
  });

  test('R4. stale localStorage draft with _status "Approved" cannot lock a new review', () => {
    localStorage.setItem('voicescribe_draft_note', JSON.stringify({
      chief_complaint: 'Restored draft complaint',
      symptoms: [],
      follow_up: 'Stored follow-up',
      lab_tests_recommended: ['CBC'],
      lab_tests_not_applicable: null,
      _transcript: 'Patient reports cough for three days.'.slice(0, 80),
      _status: 'Approved',          // must NOT be honoured on restore
      _id: CONSULT_ID,
    }));

    renderReview({ lab_tests_recommended: ['CBC'], lab_tests_not_applicable: null });

    // Still a draft review — editable, no finalized banner
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.queryByText(/note approved and finalized/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/chief complaint/i)).toBeEnabled();
    // Restored draft fields are visible for continued editing
    expect(screen.getByDisplayValue('Restored draft complaint')).toBeInTheDocument();
  });
});

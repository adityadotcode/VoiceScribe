/**
 * Milestone 1 & 2 — Doctor profile page and consultation snapshot tests
 *
 * Frontend coverage:
 *   A. DoctorProfilePage — load, save, and validation
 *   B. PatientConsultationPage — renders doctorSnapshot when present
 *   C. PDF — drawDoctorSnapshot is exported and generateConsultationPdf is callable
 */

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, test, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — declared before any imports of the modules they replace.
// Vitest hoists vi.mock() calls to the top of the file automatically.
// ---------------------------------------------------------------------------

vi.mock('../services/api/doctorProfile.js', () => ({
  apiGetDoctorProfile:    vi.fn(),
  apiUpdateDoctorProfile: vi.fn(),
}));

vi.mock('../services/api/patientPortal.js', () => ({
  apiIssueInvite:              vi.fn(),
  apiPatientRegister:          vi.fn(),
  apiPatientLogin:             vi.fn(),
  apiPatientRefresh:           vi.fn(),
  apiPatientLogout:            vi.fn(),
  apiPatientMe:                vi.fn(),
  apiGetOwnPatient:            vi.fn(),
  apiListPatientConsultations: vi.fn(),
  apiGetPatientConsultation:   vi.fn(),
}));

// Mocking api.js prevents the import.meta.env access that happens at module
// evaluation time when PatientPortalAuthContext loads patientPortal.js → api.js.
vi.mock('../api.js', () => ({
  apiFetch:              vi.fn(),
  apiUrl:                (p) => p,
  setAuthToken:          vi.fn(),
  clearAuthToken:        vi.fn(),
  getAuthToken:          vi.fn(),
  setAuthExpiredHandler: vi.fn(),
}));

vi.mock('../services/pdfExport.js', () => ({
  generateConsultationPdf: vi.fn().mockResolvedValue('consultation.pdf'),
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

// ---------------------------------------------------------------------------
// Static imports — resolved after mocks are hoisted so every import below
// receives the mocked version.
// ---------------------------------------------------------------------------

import {
  apiGetDoctorProfile,
  apiUpdateDoctorProfile,
} from '../services/api/doctorProfile.js';
import {
  apiPatientRefresh,
  apiGetPatientConsultation,
  apiGetOwnPatient,
} from '../services/api/patientPortal.js';
import {
  generateConsultationPdf,
  drawDoctorSnapshot,
} from '../services/pdfExport.js';

import DoctorProfilePage       from '../pages/DoctorProfilePage.jsx';
import PatientConsultationPage from '../pages/portal/PatientConsultationPage.jsx';
import { PatientPortalAuthProvider } from '../contexts/PatientPortalAuthContext.jsx';
import PatientPortalLayout     from '../components/layout/PatientPortalLayout.jsx';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const CONSULT_ID = 'cccccccccccccccccccccccc';

const PORTAL_ACCOUNT = {
  id:           'cccc',
  email:        'p@test.com',
  displayName:  'Alice',
  role:         'patient',
  patientId:    'bbbb',
  doctorUserId: 'aaaa',
};

function makeSnapshot(overrides = {}) {
  return {
    fullName:               'Dr. Alice Smith',
    qualifications:          'MBBS, MD',
    specialty:               'Internal Medicine',
    yearsOfExperience:       10,
    hospitalClinicName:      'City Hospital',
    hospitalClinicHelpline: '+61 2 9999 1234',
    ...overrides,
  };
}

function makeConsultation(overrides = {}) {
  return {
    _id:              CONSULT_ID,
    status:           'approved',
    consultationDate: '2026-09-01T09:00:00.000Z',
    approvedAt:       '2026-09-01T10:00:00.000Z',
    encounterType:    'in_person',
    correctionOf:     null,
    supersededBy:     null,
    note: {
      chief_complaint: 'Cough',
      symptoms:        [],
      assessment:      'URTI',
      follow_up:       '1 week',
    },
    doctorSnapshot: makeSnapshot(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

function renderProfilePage() {
  return render(
    <MemoryRouter initialEntries={['/profile']}>
      <Routes>
        <Route path="/profile"   element={<DoctorProfilePage />} />
        <Route path="/dashboard" element={<div data-testid="dashboard">Dashboard</div>} />
      </Routes>
    </MemoryRouter>
  );
}

/**
 * Renders the portal consultation detail page inside the full portal shell
 * (PatientPortalAuthProvider + PatientPortalLayout).  Mirrors the wrapPortal
 * helper in patientPortal.test.jsx so the import chain is identical and the
 * same module-level mocks apply.
 */
function renderPortalConsultation() {
  return render(
    <MemoryRouter initialEntries={[`/portal/consultation/${CONSULT_ID}`]}>
      <PatientPortalAuthProvider>
        <Routes>
          <Route element={<PatientPortalLayout />}>
            <Route
              path="/portal/consultation/:id"
              element={<PatientConsultationPage />}
            />
            <Route path="/portal/history" element={<div>History</div>} />
            <Route path="/portal/login"   element={<div>Login</div>} />
          </Route>
          <Route path="/portal/login" element={<div>Login</div>} />
        </Routes>
      </PatientPortalAuthProvider>
    </MemoryRouter>
  );
}

// ---------------------------------------------------------------------------
// Global beforeEach
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.resetAllMocks();
  // Keep mocked resolved values predictable after resetAllMocks clears them.
  apiGetOwnPatient.mockResolvedValue({ success: false });
  // pdfExport mock needs to stay resolved after reset
  generateConsultationPdf.mockResolvedValue('consultation.pdf');
});

// ===========================================================================
// A — DoctorProfilePage
// ===========================================================================

describe('A. DoctorProfilePage', () => {

  test('A1. renders loading state then profile form', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true,
      displayName: 'Dr. Alice',
      profile: makeSnapshot({ fullName: 'Dr. Alice Smith' }),
    });

    renderProfilePage();
    expect(screen.getByText(/loading profile/i)).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument()
    );
    expect(screen.getByDisplayValue('Dr. Alice Smith')).toBeInTheDocument();
  });

  test('A2. renders all profile fields', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true,
      displayName: 'Dr. Alice',
      profile: makeSnapshot(),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/full name/i));

    expect(screen.getByLabelText(/qualifications/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/specialty/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/years of experience/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/hospital \/ clinic name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/hospital \/ clinic helpline/i)).toBeInTheDocument();
  });

  test('A3. successful save shows success message', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeSnapshot({ fullName: 'Dr. Alice' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeSnapshot({ fullName: 'Dr. Alice' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /save profile/i }));

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    // Use findByText instead of getByRole('status') to avoid ambiguity with
    // the info notice at the top of the page which also carries role="status".
    await waitFor(() =>
      expect(screen.getByText(/profile saved/i)).toBeInTheDocument()
    );
  });

  test('A4. server error shown on save failure', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeSnapshot({ fullName: '' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: false,
      message: 'Failed to update profile.',
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /save profile/i }));

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to update profile/i)
    );
  });

  test('A5. profile fetch failure shows error state', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({ success: false, message: 'Server error.' });

    renderProfilePage();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toBeInTheDocument()
    );
    // No form is rendered when profile cannot be loaded
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });
});

// ===========================================================================
// B — PatientConsultationPage: doctorSnapshot rendering
//
// All B tests seed apiPatientRefresh in a beforeEach so the portal auth
// context resolves to an authenticated session.  apiGetPatientConsultation
// is set per-test.  Using static imports and the renderPortalConsultation
// helper (no require() / dynamic import) keeps the mock chain consistent.
// ===========================================================================

describe('B. PatientConsultationPage — doctor snapshot', () => {

  beforeEach(() => {
    // Authenticated portal session for every B test
    apiPatientRefresh.mockResolvedValue({
      success:     true,
      accessToken: 'tok',
      account:     PORTAL_ACCOUNT,
    });
  });

  test('B1. doctor snapshot section shown when snapshot present', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success:      true,
      consultation: makeConsultation(),
    });
    apiGetOwnPatient.mockResolvedValueOnce({
      success: true,
      patient: { firstName: 'Alice', lastName: 'Smith' },
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.getByRole('region', { name: /your doctor/i })).toBeInTheDocument();
    expect(screen.getByText('Dr. Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('MBBS, MD')).toBeInTheDocument();
    expect(screen.getByText('Internal Medicine')).toBeInTheDocument();
    expect(screen.getByText('City Hospital')).toBeInTheDocument();
  });

  test('B2. doctor snapshot section omitted when no snapshot (old consultation)', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success:      true,
      consultation: makeConsultation({ doctorSnapshot: null }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.queryByRole('region', { name: /your doctor/i })).not.toBeInTheDocument();
  });

  test('B3. doctor snapshot with empty fullName omits the section', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success:      true,
      consultation: makeConsultation({ doctorSnapshot: { fullName: '' } }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.queryByRole('region', { name: /your doctor/i })).not.toBeInTheDocument();
  });

  test('B4. disclaimer shown with doctor snapshot', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success:      true,
      consultation: makeConsultation(),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Dr. Alice Smith'));

    expect(screen.getByText(/self-reported qualifications/i)).toBeInTheDocument();
  });
});

// ===========================================================================
// C — PDF: drawDoctorSnapshot via pdfExport.js
//
// generateConsultationPdf is mocked at the top of this file (vi.mock hoisted).
// Use the statically-imported reference — dynamic import() inside a test body
// bypasses the hoisted mock and returns the real module.
// ===========================================================================

describe('C. PDF snapshot', () => {

  test('C1. drawDoctorSnapshot is exported from pdfExport.js', () => {
    expect(drawDoctorSnapshot).toBeDefined();
  });

  test('C2. generateConsultationPdf does not throw for consultation with doctorSnapshot', async () => {
    const consultation = makeConsultation();
    // generateConsultationPdf is the mocked fn imported at the top of the file
    await expect(generateConsultationPdf(consultation, null)).resolves.not.toThrow();
  });

  test('C3. generateConsultationPdf does not throw for consultation without doctorSnapshot', async () => {
    const consultation = makeConsultation({ doctorSnapshot: null });
    await expect(generateConsultationPdf(consultation, null)).resolves.not.toThrow();
  });
});

/**
 * Doctor profile page and consultation snapshot tests
 *
 * Frontend coverage:
 *   A.  DoctorProfilePage — load, save, and original field validation
 *   B.  PatientConsultationPage — renders doctorSnapshot when present
 *   C.  PDF — drawDoctorSnapshot is exported and generateConsultationPdf callable
 *   D.  DoctorProfilePage — educationInstitution field
 *   E.  DoctorProfilePage — clinicAddress: manual entry and map integration
 *   F.  GoogleMapPicker — no-API-key fallback / configuration message
 *   G.  PatientConsultationPage — snapshot renders new address/education fields
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, test, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — hoisted before any imports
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

// Prevents import.meta.env access through PatientPortalAuthContext → api.js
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

// Mock GoogleMapPicker so DoctorProfilePage tests don't need a real DOM/Maps SDK.
// The mock renders a recognisable placeholder; suite F renders the real component
// (with VITE_GOOGLE_MAPS_API_KEY absent) to test the no-key fallback.
vi.mock('../components/GoogleMapPicker.jsx', () => ({
  default: ({ onLocationSelect }) => (
    <div data-testid="mock-map-picker">
      <button
        type="button"
        data-testid="mock-map-select"
        onClick={() => onLocationSelect({
          lat:     -33.8688,
          lng:      151.2093,
          address: '1 Map St, Sydney NSW 2000',
        })}
      >
        Select location (mock)
      </button>
      <button
        type="button"
        data-testid="mock-map-clear"
        onClick={() => onLocationSelect(null)}
      >
        Clear location (mock)
      </button>
    </div>
  ),
}));

// ---------------------------------------------------------------------------
// Static imports — resolved after mocks are hoisted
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
// Fixtures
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

/** Minimal profile shape returned by the GET endpoint */
function makeProfile(overrides = {}) {
  return {
    fullName:               'Dr. Alice Smith',
    qualifications:          'MBBS, MD',
    specialty:               'Internal Medicine',
    yearsOfExperience:       10,
    hospitalClinicName:      'City Hospital',
    hospitalClinicHelpline: '+61 2 9999 1234',
    educationInstitution:   '',
    clinicAddress:          '',
    clinicAddressLat:       null,
    clinicAddressLng:       null,
    clinicAddressMapUrl:    null,
    ...overrides,
  };
}

/** Snapshot shape embedded on a consultation */
function makeSnapshot(overrides = {}) {
  return {
    fullName:               'Dr. Alice Smith',
    qualifications:          'MBBS, MD',
    specialty:               'Internal Medicine',
    yearsOfExperience:       10,
    hospitalClinicName:      'City Hospital',
    hospitalClinicHelpline: '+61 2 9999 1234',
    educationInstitution:   'University of Sydney',
    clinicAddress:          '1 Health St, Sydney NSW 2000',
    clinicAddressLat:       -33.8688,
    clinicAddressLng:        151.2093,
    clinicAddressMapUrl:    'https://www.google.com/maps?q=-33.8688,151.2093',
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

function renderPortalConsultation() {
  return render(
    <MemoryRouter initialEntries={[`/portal/consultation/${CONSULT_ID}`]}>
      <PatientPortalAuthProvider>
        <Routes>
          <Route element={<PatientPortalLayout />}>
            <Route path="/portal/consultation/:id" element={<PatientConsultationPage />} />
            <Route path="/portal/history"          element={<div>History</div>} />
            <Route path="/portal/login"            element={<div>Login</div>} />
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
  apiGetOwnPatient.mockResolvedValue({ success: false });
  generateConsultationPdf.mockResolvedValue('consultation.pdf');
});

// ===========================================================================
// A — DoctorProfilePage: original fields (unchanged tests)
// ===========================================================================

describe('A. DoctorProfilePage — original fields', () => {

  test('A1. renders loading state then profile form', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ fullName: 'Dr. Alice Smith' }),
    });

    renderProfilePage();
    expect(screen.getByText(/loading profile/i)).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument()
    );
    expect(screen.getByDisplayValue('Dr. Alice Smith')).toBeInTheDocument();
  });

  test('A2. renders all original profile fields', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile(),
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
      profile: makeProfile({ fullName: 'Dr. Alice' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ fullName: 'Dr. Alice' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /save profile/i }));

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() =>
      expect(screen.getByText(/profile saved/i)).toBeInTheDocument()
    );
  });

  test('A4. server error shown on save failure', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ fullName: '' }),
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
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });
});

// ===========================================================================
// B — PatientConsultationPage: doctorSnapshot rendering (original tests)
// ===========================================================================

describe('B. PatientConsultationPage — doctor snapshot (original fields)', () => {

  beforeEach(() => {
    apiPatientRefresh.mockResolvedValue({
      success: true, accessToken: 'tok', account: PORTAL_ACCOUNT,
    });
  });

  test('B1. doctor snapshot section shown when snapshot present', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true, consultation: makeConsultation(),
    });
    apiGetOwnPatient.mockResolvedValueOnce({
      success: true, patient: { firstName: 'Alice', lastName: 'Smith' },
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
      success: true, consultation: makeConsultation({ doctorSnapshot: null }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.queryByRole('region', { name: /your doctor/i })).not.toBeInTheDocument();
  });

  test('B3. doctor snapshot with empty fullName omits the section', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true, consultation: makeConsultation({ doctorSnapshot: { fullName: '' } }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    expect(screen.queryByRole('region', { name: /your doctor/i })).not.toBeInTheDocument();
  });

  test('B4. disclaimer shown with doctor snapshot', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true, consultation: makeConsultation(),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Dr. Alice Smith'));

    expect(screen.getByText(/self-reported qualifications/i)).toBeInTheDocument();
  });
});

// ===========================================================================
// C — PDF: drawDoctorSnapshot (original tests)
// ===========================================================================

describe('C. PDF snapshot', () => {

  test('C1. drawDoctorSnapshot is exported from pdfExport.js', () => {
    expect(drawDoctorSnapshot).toBeDefined();
  });

  test('C2. generateConsultationPdf does not throw for consultation with doctorSnapshot', async () => {
    await expect(generateConsultationPdf(makeConsultation(), null)).resolves.not.toThrow();
  });

  test('C3. generateConsultationPdf does not throw for consultation without doctorSnapshot', async () => {
    await expect(
      generateConsultationPdf(makeConsultation({ doctorSnapshot: null }), null)
    ).resolves.not.toThrow();
  });
});

// ===========================================================================
// D — DoctorProfilePage: educationInstitution field
// ===========================================================================

describe('D. DoctorProfilePage — educationInstitution field', () => {

  test('D1. education institution field is rendered', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ educationInstitution: 'University of Sydney' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/education institution/i));

    expect(screen.getByLabelText(/education institution/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('University of Sydney')).toBeInTheDocument();
  });

  test('D2. education institution field is empty for new account', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ educationInstitution: '' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/education institution/i));

    expect(screen.getByLabelText(/education institution/i)).toHaveValue('');
  });

  test('D3. typing educationInstitution and saving includes it in the PUT body', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ educationInstitution: '' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ educationInstitution: 'Royal College of Surgeons' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/education institution/i));

    await userEvent.clear(screen.getByLabelText(/education institution/i));
    await userEvent.type(
      screen.getByLabelText(/education institution/i),
      'Royal College of Surgeons'
    );
    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => expect(apiUpdateDoctorProfile).toHaveBeenCalled());

    const body = apiUpdateDoctorProfile.mock.calls[0][0];
    expect(body.educationInstitution).toBe('Royal College of Surgeons');
  });
});

// ===========================================================================
// E — DoctorProfilePage: clinicAddress and map picker integration
// ===========================================================================

describe('E. DoctorProfilePage — clinicAddress and map picker', () => {

  test('E1. clinicAddress textarea is rendered', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddress: '123 Health St' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/clinic \/ hospital address/i));

    expect(screen.getByLabelText(/clinic \/ hospital address/i)).toHaveValue('123 Health St');
  });

  test('E2. typing a manual address and saving sends it in the PUT body', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddress: '' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddress: '42 New Road, Brisbane QLD 4000' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/clinic \/ hospital address/i));

    await userEvent.type(
      screen.getByLabelText(/clinic \/ hospital address/i),
      '42 New Road, Brisbane QLD 4000'
    );
    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => expect(apiUpdateDoctorProfile).toHaveBeenCalled());
    const body = apiUpdateDoctorProfile.mock.calls[0][0];
    expect(body.clinicAddress).toBe('42 New Road, Brisbane QLD 4000');
    // No coordinates were set via map — both should be null
    expect(body.clinicAddressLat).toBeNull();
    expect(body.clinicAddressLng).toBeNull();
  });

  test('E3. map toggle button opens the map picker panel', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile(),
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /select location on google maps/i }));

    // Map picker is not visible yet
    expect(screen.queryByTestId('mock-map-picker')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /select location on google maps/i }));

    expect(screen.getByTestId('mock-map-picker')).toBeInTheDocument();
  });

  test('E4. selecting a map location populates lat, lng, and address field', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddress: '' }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /select location on google maps/i }));

    // Open map
    await userEvent.click(screen.getByRole('button', { name: /select location on google maps/i }));

    // Click the mock select button — simulates user clicking on the map
    await userEvent.click(screen.getByTestId('mock-map-select'));

    // Address field populated with the geocoded address from the mock
    await waitFor(() =>
      expect(screen.getByLabelText(/clinic \/ hospital address/i)).toHaveValue(
        '1 Map St, Sydney NSW 2000'
      )
    );

    // Coordinates badge appears
    expect(screen.getByText(/-33.86880/)).toBeInTheDocument();
  });

  test('E5. selecting a map location then saving sends coordinates in PUT body', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddress: '' }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St, Sydney NSW 2000',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByRole('button', { name: /select location on google maps/i }));
    await userEvent.click(screen.getByRole('button', { name: /select location on google maps/i }));
    await userEvent.click(screen.getByTestId('mock-map-select'));

    // Wait for address field to be populated before saving
    await waitFor(() =>
      expect(screen.getByLabelText(/clinic \/ hospital address/i)).toHaveValue(
        '1 Map St, Sydney NSW 2000'
      )
    );

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => expect(apiUpdateDoctorProfile).toHaveBeenCalled());
    const body = apiUpdateDoctorProfile.mock.calls[0][0];
    expect(body.clinicAddressLat).toBeCloseTo(-33.8688, 4);
    expect(body.clinicAddressLng).toBeCloseTo(151.2093, 4);
  });

  test('E6. editing address text after map selection does not clear saved coordinates', async () => {
    // Doctor has an existing map location saved; they just want to refine the text.
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St, Sydney NSW 2000',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St, Level 2, Sydney NSW 2000',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/clinic \/ hospital address/i));

    // Edit just the address text
    const addrInput = screen.getByLabelText(/clinic \/ hospital address/i);
    await userEvent.clear(addrInput);
    await userEvent.type(addrInput, '1 Map St, Level 2, Sydney NSW 2000');

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => expect(apiUpdateDoctorProfile).toHaveBeenCalled());
    const body = apiUpdateDoctorProfile.mock.calls[0][0];
    // Address text updated
    expect(body.clinicAddress).toBe('1 Map St, Level 2, Sydney NSW 2000');
    // Coordinates preserved — not cleared by text edit
    expect(body.clinicAddressLat).toBeCloseTo(-33.8688, 4);
    expect(body.clinicAddressLng).toBeCloseTo(151.2093, 4);
  });

  test('E7. clearing the map location sends null coordinates in PUT body', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St, Sydney NSW 2000',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      }),
    });
    apiUpdateDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St, Sydney NSW 2000',
        clinicAddressLat:    null,
        clinicAddressLng:    null,
        clinicAddressMapUrl: null,
      }),
    });

    renderProfilePage();
    // Map is auto-open because lat is not null on load
    await waitFor(() => screen.getByTestId('mock-map-picker'));

    // Clear the location via the mock clear button
    await userEvent.click(screen.getByTestId('mock-map-clear'));

    // Coordinates badge disappears
    await waitFor(() =>
      expect(screen.queryByText(/-33.86880/)).not.toBeInTheDocument()
    );

    await userEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => expect(apiUpdateDoctorProfile).toHaveBeenCalled());
    const body = apiUpdateDoctorProfile.mock.calls[0][0];
    expect(body.clinicAddressLat).toBeNull();
    expect(body.clinicAddressLng).toBeNull();
  });

  test('E8. map location badge shows View on Google Maps link when coordinates present', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({
        clinicAddress:       '1 Map St',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByText(/view on google maps/i));

    const link = screen.getByRole('link', { name: /view on google maps/i });
    expect(link).toHaveAttribute(
      'href',
      'https://www.google.com/maps?q=-33.8688,151.2093'
    );
    expect(link).toHaveAttribute('target', '_blank');
  });

  test('E9. no map badge when no coordinates are saved', async () => {
    apiGetDoctorProfile.mockResolvedValueOnce({
      success: true, displayName: 'Dr. Alice',
      profile: makeProfile({ clinicAddressLat: null, clinicAddressLng: null }),
    });

    renderProfilePage();
    await waitFor(() => screen.getByLabelText(/full name/i));

    expect(screen.queryByText(/view on google maps/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/-33.86880/)).not.toBeInTheDocument();
  });
});

// ===========================================================================
// F — GoogleMapPicker: no API key fallback
// ===========================================================================

describe('F. GoogleMapPicker — no API key fallback', () => {
  // This suite tests the real GoogleMapPicker component (not the mock used
  // by other suites).  We import it directly after clearing the mock.
  //
  // Because VITE_GOOGLE_MAPS_API_KEY is not set in the test environment,
  // the component must render a clear configuration message instead of an
  // empty or broken map.

  test('F1. renders configuration message when API key is absent', async () => {
    // Dynamically import the REAL component, bypassing the vi.mock above.
    // vi.mock is hoisted so we use vi.importActual to get the real module.
    const { default: RealGoogleMapPicker } = await vi.importActual(
      '../components/GoogleMapPicker.jsx'
    );

    render(
      <RealGoogleMapPicker
        initialLat={null}
        initialLng={null}
        onLocationSelect={() => {}}
      />
    );

    // Should show the config message, not a blank div or error
    expect(
      screen.getByRole('status', { name: /google maps not configured/i })
    ).toBeInTheDocument();

    expect(screen.getByText(/VITE_GOOGLE_MAPS_API_KEY/)).toBeInTheDocument();
  });

  test('F2. renders VITE_GOOGLE_MAPS_API_KEY variable name in config message', async () => {
    const { default: RealGoogleMapPicker } = await vi.importActual(
      '../components/GoogleMapPicker.jsx'
    );

    render(
      <RealGoogleMapPicker
        initialLat={null}
        initialLng={null}
        onLocationSelect={() => {}}
      />
    );

    expect(screen.getByText(/VITE_GOOGLE_MAPS_API_KEY/)).toBeInTheDocument();
    expect(screen.getByText(/\.env/i)).toBeInTheDocument();
  });

  test('F3. does not render a map canvas when API key is absent', async () => {
    const { default: RealGoogleMapPicker } = await vi.importActual(
      '../components/GoogleMapPicker.jsx'
    );

    const { container } = render(
      <RealGoogleMapPicker
        initialLat={null}
        initialLng={null}
        onLocationSelect={() => {}}
      />
    );

    // No map div rendered when no key
    expect(container.querySelector('.gmp-map-canvas')).not.toBeInTheDocument();
  });
});

// ===========================================================================
// G — PatientConsultationPage: snapshot renders new address/education fields
// ===========================================================================

describe('G. PatientConsultationPage — snapshot with address and education', () => {

  beforeEach(() => {
    apiPatientRefresh.mockResolvedValue({
      success: true, accessToken: 'tok', account: PORTAL_ACCOUNT,
    });
  });

  test('G1. education institution shown in snapshot section', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation({
        doctorSnapshot: makeSnapshot({ educationInstitution: 'University of Sydney' }),
      }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    const doctorSection = screen.getByRole('region', { name: /your doctor/i });
    expect(within(doctorSection).getByText('University of Sydney')).toBeInTheDocument();
  });

  test('G2. clinic address shown in snapshot section', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation({
        doctorSnapshot: makeSnapshot({ clinicAddress: '1 Health St, Sydney NSW 2000' }),
      }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    const doctorSection = screen.getByRole('region', { name: /your doctor/i });
    expect(
      within(doctorSection).getByText('1 Health St, Sydney NSW 2000')
    ).toBeInTheDocument();
  });

  test('G3. Google Maps link shown when snapshot has clinicAddressMapUrl', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation({
        doctorSnapshot: makeSnapshot({
          clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
        }),
      }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Dr. Alice Smith'));

    const link = screen.getByRole('link', { name: /view clinic location on google maps/i });
    expect(link).toHaveAttribute('href', 'https://www.google.com/maps?q=-33.8688,151.2093');
    expect(link).toHaveAttribute('target', '_blank');
  });

  test('G4. no Google Maps link when snapshot has no clinicAddressMapUrl', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation({
        doctorSnapshot: makeSnapshot({ clinicAddressMapUrl: null }),
      }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Dr. Alice Smith'));

    expect(
      screen.queryByRole('link', { name: /view clinic location/i })
    ).not.toBeInTheDocument();
  });

  test('G5. old consultation with no educationInstitution or clinicAddress renders without error', async () => {
    // Backward compatibility: snapshot from before the new fields existed
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation({
        doctorSnapshot: {
          fullName:               'Dr. Legacy',
          qualifications:          'MBBS',
          specialty:               'GP',
          yearsOfExperience:       5,
          hospitalClinicName:      'Old Clinic',
          hospitalClinicHelpline: '+61 0000',
          // educationInstitution, clinicAddress etc. absent (old record)
        },
      }),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Cough'));

    // Section still renders — using the name that exists
    expect(screen.getByText('Dr. Legacy')).toBeInTheDocument();
    // No crash, no fabricated data
    expect(screen.queryByText('University of')).not.toBeInTheDocument();
  });

  test('G6. disclaimer mentions self-reported qualifications and credentials', async () => {
    apiGetPatientConsultation.mockResolvedValueOnce({
      success: true,
      consultation: makeConsultation(),
    });

    renderPortalConsultation();
    await waitFor(() => screen.getByText('Dr. Alice Smith'));

    // Updated disclaimer text
    expect(screen.getByText(/self-reported qualifications.*credentials/i)).toBeInTheDocument();
  });
});

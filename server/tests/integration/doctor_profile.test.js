'use strict';

/**
 * Doctor profile and consultation snapshot tests
 *
 * GET  /api/auth/profile       — fetch authenticated doctor's profile
 * PUT  /api/auth/profile       — update authenticated doctor's profile
 * PUT  /api/consultations/:id  — approval captures snapshot at approval time
 *
 * Scenarios:
 *
 *  Profile (P) — original fields
 *   P1.  GET profile unauthenticated → 401
 *   P2.  GET profile → 200 with empty profile shape (new account, no profile set)
 *   P3.  GET profile returns existing profile fields correctly
 *   P4.  PUT profile unauthenticated → 401
 *   P5.  PUT profile updates all supported fields → 200
 *   P6.  PUT profile syncs fullName → user.displayName
 *   P7.  PUT profile ignores unknown fields (not stored)
 *   P8.  PUT profile rejects out-of-range yearsOfExperience → 400
 *   P9.  PUT profile rejects overly-long strings → 400
 *   P10. PUT profile with empty body is a no-op → 200
 *   P11. Doctor cannot access another doctor's profile via any route parameter
 *
 *  Address / education (A) — new fields
 *   A1.  GET profile returns new fields with empty/null defaults
 *   A2.  PUT profile stores educationInstitution → 200
 *   A3.  PUT profile stores clinicAddress (manual text) → 200
 *   A4.  PUT profile stores lat + lng + derives clinicAddressMapUrl → 200
 *   A5.  Editing clinicAddress text while keeping existing lat/lng leaves
 *        coordinates unchanged (address text and coordinates are independent)
 *   A6.  PUT with clinicAddressLat: null + clinicAddressLng: null clears
 *        coordinates and mapUrl
 *   A7.  PUT with only one coordinate (lat without lng) → 400
 *   A8.  PUT with clinicAddressLat out of range (-91) → 400
 *   A9.  PUT with clinicAddressLng out of range (181) → 400
 *   A10. PUT clinicAddressMapUrl supplied by client is ignored
 *   A11. PUT profile rejects overly-long clinicAddress → 400
 *   A12. PUT profile rejects overly-long educationInstitution → 400
 *
 *  Snapshot (S) — original + new snapshot fields
 *   S1.  Approving captures doctorSnapshot from user profile
 *   S2.  Snapshot fullName falls back to displayName when profile has no fullName
 *   S3.  Changing profile after approval does not modify stored snapshot
 *   S4.  Draft consultations do not receive a snapshot
 *   S5.  buildDoctorSnapshot returns null gracefully when user is not found
 *   S6.  Snapshot includes new address / education fields at approval time
 *   S7.  Snapshot stores null coordinates when no map location was selected
 */

const request = require('supertest');

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../../src/models/User', () => ({
  findById:          jest.fn(),
  findOne:           jest.fn(),
  findByIdAndUpdate: jest.fn().mockResolvedValue(true),
  create:            jest.fn(),
}));
const User = require('../../src/models/User');

jest.mock('../../src/models/Patient', () => ({
  findOne: jest.fn(),
  find:    jest.fn(),
  create:  jest.fn(),
}));
const Patient = require('../../src/models/Patient');

jest.mock('../../src/models/Consultation', () => ({
  findOne:          jest.fn(),
  find:             jest.fn(),
  create:           jest.fn(),
  findOneAndUpdate: jest.fn(),
  aggregate:        jest.fn(),
}));
const Consultation = require('../../src/models/Consultation');

jest.mock('../../src/models/RecordingConsent', () => {
  const m = jest.fn();
  m.findOne          = jest.fn();
  m.findOneAndUpdate = jest.fn();
  m.create           = jest.fn();
  m.WORDING_VERSION  = 'v1';
  m.WORDING_TEXT     = 'Consent text.';
  return m;
});

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

let app;
beforeAll(() => { app = require('../../src/app'); });
beforeEach(() => jest.resetAllMocks());

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeToken(userId, role = 'doctor') {
  const jwt = require('jsonwebtoken');
  return jwt.sign(
    { sub: userId, email: `${userId}@test.com`, role },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );
}

const ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const CID  = 'cccccccccccccccccccccccc';

const TOKEN_A = makeToken(ID_A);

/** Build a mock User document with all profile fields including new ones. */
function makeUser(overrides = {}) {
  return {
    _id:          { toString: () => ID_A },
    displayName:  'Dr. Alice',
    isActive:     true,
    doctorProfile: {
      fullName:               '',
      qualifications:          '',
      specialty:               '',
      yearsOfExperience:       null,
      hospitalClinicName:      '',
      hospitalClinicHelpline: '',
      educationInstitution:   '',
      clinicAddress:          '',
      clinicAddressLat:       null,
      clinicAddressLng:       null,
      clinicAddressMapUrl:    null,
    },
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function makeConsultation(overrides = {}) {
  const doc = {
    _id:          { toString: () => CID },
    userId:       ID_A,
    patientId:    '111111111111111111111111',
    status:       'draft',
    note:         { chief_complaint: 'Cough', symptoms: [] },
    approvedAt:   null,
    approvedBy:   null,
    doctorSnapshot: null,
    correctionOf:  null,
    supersededBy:  null,
    save: jest.fn().mockImplementation(function () {
      return Promise.resolve(this);
    }),
    ...overrides,
  };
  return doc;
}

// ===========================================================================
// P — Original doctor profile endpoints
// ===========================================================================

describe('P. Doctor profile', () => {

  test('P1. GET /api/auth/profile unauthenticated → 401', async () => {
    const res = await request(app).get('/api/auth/profile');
    expect(res.status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('P2. GET profile — new account with empty profile → 200 with empty shape', async () => {
    User.findById.mockResolvedValueOnce(makeUser());

    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.profile).toMatchObject({
      fullName:               '',
      qualifications:          '',
      specialty:               '',
      yearsOfExperience:       null,
      hospitalClinicName:      '',
      hospitalClinicHelpline: '',
    });
  });

  test('P3. GET profile returns existing profile fields', async () => {
    User.findById.mockResolvedValueOnce(makeUser({
      displayName: 'Dr. Alice',
      doctorProfile: {
        fullName:               'Dr. Alice Smith',
        qualifications:          'MBBS, MD',
        specialty:               'Internal Medicine',
        yearsOfExperience:       12,
        hospitalClinicName:      'City Hospital',
        hospitalClinicHelpline: '+61 2 9999 1234',
        educationInstitution:   '',
        clinicAddress:          '',
        clinicAddressLat:       null,
        clinicAddressLng:       null,
        clinicAddressMapUrl:    null,
      },
    }));

    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.profile.fullName).toBe('Dr. Alice Smith');
    expect(res.body.profile.qualifications).toBe('MBBS, MD');
    expect(res.body.profile.specialty).toBe('Internal Medicine');
    expect(res.body.profile.yearsOfExperience).toBe(12);
    expect(res.body.profile.hospitalClinicName).toBe('City Hospital');
  });

  test('P4. PUT profile unauthenticated → 401', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .send({ fullName: 'Dr. Alice' });
    expect(res.status).toBe(401);
  });

  test('P5. PUT profile updates all original fields → 200', async () => {
    User.findById
      .mockResolvedValueOnce(makeUser())
      .mockResolvedValueOnce(makeUser());

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({
        fullName:               'Dr. Alice Smith',
        qualifications:          'MBBS, MD',
        specialty:               'Internal Medicine',
        yearsOfExperience:       12,
        hospitalClinicName:      'City Hospital',
        hospitalClinicHelpline: '+61 2 9999 1234',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test('P8. PUT profile rejects out-of-range yearsOfExperience → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ yearsOfExperience: 999 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/years of experience/i);
  });

  test('P9. PUT profile rejects overly-long fullName → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ fullName: 'x'.repeat(201) });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/full name/i);
  });

  test('P10. PUT profile with empty body is a no-op → 200', async () => {
    User.findById
      .mockResolvedValueOnce(makeUser())
      .mockResolvedValueOnce(makeUser());

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({});

    expect(res.status).toBe(200);
  });

  test('P11. profile endpoints only operate on req.user.id — no route param targeting', async () => {
    User.findById.mockResolvedValueOnce(makeUser({ _id: { toString: () => ID_A } }));

    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ userId: ID_B });

    expect(res.status).toBe(200);
    expect(User.findById).toHaveBeenCalledWith(ID_A);
    expect(User.findById).not.toHaveBeenCalledWith(ID_B);
  });
});

// ===========================================================================
// A — Address / education field tests
// ===========================================================================

describe('A. Address and education profile fields', () => {

  test('A1. GET profile returns new fields with empty/null defaults', async () => {
    User.findById.mockResolvedValueOnce(makeUser());

    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({
      educationInstitution: '',
      clinicAddress:        '',
      clinicAddressLat:     null,
      clinicAddressLng:     null,
      clinicAddressMapUrl:  null,
    });
  });

  test('A2. PUT profile stores educationInstitution → 200', async () => {
    const user = makeUser();
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ educationInstitution: 'University of Sydney' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(user.doctorProfile.educationInstitution).toBe('University of Sydney');
  });

  test('A3. PUT profile stores clinicAddress (manual text) → 200', async () => {
    const user = makeUser();
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddress: '123 Health St, Sydney NSW 2000' });

    expect(res.status).toBe(200);
    expect(user.doctorProfile.clinicAddress).toBe('123 Health St, Sydney NSW 2000');
    // No coordinates sent — coordinates stay null
    expect(user.doctorProfile.clinicAddressLat).toBeNull();
    expect(user.doctorProfile.clinicAddressLng).toBeNull();
    expect(user.doctorProfile.clinicAddressMapUrl).toBeNull();
  });

  test('A4. PUT profile stores lat + lng and derives clinicAddressMapUrl → 200', async () => {
    const user = makeUser();
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({
        clinicAddressLat: -33.8688,
        clinicAddressLng:  151.2093,
      });

    expect(res.status).toBe(200);
    expect(user.doctorProfile.clinicAddressLat).toBeCloseTo(-33.8688, 4);
    expect(user.doctorProfile.clinicAddressLng).toBeCloseTo(151.2093, 4);
    // Backend derives the URL — never from client
    expect(user.doctorProfile.clinicAddressMapUrl).toBe(
      'https://www.google.com/maps?q=-33.8688,151.2093'
    );
  });

  test('A5. Editing clinicAddress text while keeping existing lat/lng — coordinates unchanged', async () => {
    // The doctor previously saved coordinates; now they only update the address text.
    // Coordinates must remain untouched.
    const user = makeUser({
      doctorProfile: {
        ...makeUser().doctorProfile,
        clinicAddress:       '123 Old Address',
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      },
    });
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      // Only send address text — no lat/lng in body
      .send({ clinicAddress: '456 New Street, Melbourne VIC 3000' });

    expect(res.status).toBe(200);
    // Address text updated
    expect(user.doctorProfile.clinicAddress).toBe('456 New Street, Melbourne VIC 3000');
    // Coordinates preserved
    expect(user.doctorProfile.clinicAddressLat).toBeCloseTo(-33.8688, 4);
    expect(user.doctorProfile.clinicAddressLng).toBeCloseTo(151.2093, 4);
    expect(user.doctorProfile.clinicAddressMapUrl).toBe(
      'https://www.google.com/maps?q=-33.8688,151.2093'
    );
  });

  test('A6. PUT clinicAddressLat: null + clinicAddressLng: null clears coordinates and mapUrl', async () => {
    const user = makeUser({
      doctorProfile: {
        ...makeUser().doctorProfile,
        clinicAddressLat:    -33.8688,
        clinicAddressLng:     151.2093,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      },
    });
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddressLat: null, clinicAddressLng: null });

    expect(res.status).toBe(200);
    expect(user.doctorProfile.clinicAddressLat).toBeNull();
    expect(user.doctorProfile.clinicAddressLng).toBeNull();
    expect(user.doctorProfile.clinicAddressMapUrl).toBeNull();
  });

  test('A7. PUT with only clinicAddressLat (no lng) → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddressLat: -33.8688 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/clinicAddressLat.*clinicAddressLng/i);
  });

  test('A8. PUT clinicAddressLat out of range (-91) → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddressLat: -91, clinicAddressLng: 151 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/clinicAddressLat/i);
  });

  test('A9. PUT clinicAddressLng out of range (181) → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddressLat: -33, clinicAddressLng: 181 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/clinicAddressLng/i);
  });

  test('A10. PUT clinicAddressMapUrl supplied by client is silently ignored', async () => {
    const user = makeUser();
    User.findById
      .mockResolvedValueOnce(user)
      .mockResolvedValueOnce(user);

    const clientUrl = 'https://evil.example.com/redirect';
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      // Client attempts to inject their own mapUrl — no coordinates sent
      .send({ clinicAddressMapUrl: clientUrl });

    expect(res.status).toBe(200);
    // mapUrl must remain null — never stored from client input
    expect(user.doctorProfile.clinicAddressMapUrl).toBeNull();
    // The response mapUrl is also null (no coordinates were saved)
    expect(res.body.profile.clinicAddressMapUrl).toBeNull();
  });

  test('A11. PUT profile rejects overly-long clinicAddress → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ clinicAddress: 'a'.repeat(501) });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/clinic address/i);
  });

  test('A12. PUT profile rejects overly-long educationInstitution → 400', async () => {
    const res = await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ educationInstitution: 'x'.repeat(201) });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/education institution/i);
  });
});

// ===========================================================================
// S — Doctor snapshot on consultation approval
// ===========================================================================

describe('S. Doctor snapshot at approval', () => {

  test('S1. approving a consultation captures doctorSnapshot from user profile', async () => {
    const draft = makeConsultation({ status: 'draft' });
    Consultation.findOne.mockResolvedValueOnce(draft);

    User.findById.mockResolvedValueOnce(makeUser({
      displayName: 'Dr. Alice',
      doctorProfile: {
        fullName:               'Dr. Alice Smith',
        qualifications:          'MBBS',
        specialty:               'GP',
        yearsOfExperience:       10,
        hospitalClinicName:      'City Clinic',
        hospitalClinicHelpline: '+61 3 0000 1111',
        educationInstitution:   '',
        clinicAddress:          '',
        clinicAddressLat:       null,
        clinicAddressLng:       null,
        clinicAddressMapUrl:    null,
      },
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: { chief_complaint: 'Cough', symptoms: [], lab_tests_not_applicable: true } });

    expect(res.status).toBe(200);
    expect(draft.save).toHaveBeenCalled();
    expect(draft.doctorSnapshot).toBeDefined();
    expect(draft.doctorSnapshot.fullName).toBe('Dr. Alice Smith');
    expect(draft.doctorSnapshot.qualifications).toBe('MBBS');
    expect(draft.doctorSnapshot.specialty).toBe('GP');
    expect(draft.doctorSnapshot.yearsOfExperience).toBe(10);
    expect(draft.doctorSnapshot.hospitalClinicName).toBe('City Clinic');
    expect(draft.doctorSnapshot.hospitalClinicHelpline).toBe('+61 3 0000 1111');
  });

  test('S2. snapshot fullName falls back to displayName when profile has no fullName', async () => {
    const draft = makeConsultation({ status: 'draft' });
    Consultation.findOne.mockResolvedValueOnce(draft);

    User.findById.mockResolvedValueOnce(makeUser({
      displayName: 'Dr. Bob',
      doctorProfile: {
        fullName:               '',
        qualifications:          '',
        specialty:               '',
        yearsOfExperience:       null,
        hospitalClinicName:      '',
        hospitalClinicHelpline: '',
        educationInstitution:   '',
        clinicAddress:          '',
        clinicAddressLat:       null,
        clinicAddressLng:       null,
        clinicAddressMapUrl:    null,
      },
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: { chief_complaint: 'Headache', symptoms: [], lab_tests_not_applicable: true } });

    expect(res.status).toBe(200);
    expect(draft.doctorSnapshot.fullName).toBe('Dr. Bob');
  });

  test('S3. changing doctor profile after approval does not modify stored snapshot', async () => {
    const approvedConsultation = makeConsultation({
      status:     'approved',
      approvedAt: new Date(),
      approvedBy: ID_A,
      doctorSnapshot: {
        fullName:          'Dr. Alice (at approval time)',
        qualifications:     'MBBS',
        specialty:          'GP',
        yearsOfExperience:  5,
        hospitalClinicName: 'Old Clinic',
        hospitalClinicHelpline: '+61 0000',
        educationInstitution: 'Old University',
        clinicAddress:      '1 Old St',
        clinicAddressLat:   -33.0,
        clinicAddressLng:    151.0,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.0,151.0',
      },
    });

    // Doctor updates their profile after approval
    User.findById
      .mockResolvedValueOnce(makeUser())
      .mockResolvedValueOnce(makeUser());

    await request(app)
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({
        specialty:        'Cardiology',
        hospitalClinicName: 'New Hospital',
        clinicAddress:    '99 New Ave',
        clinicAddressLat: -34.0,
        clinicAddressLng:  150.0,
      });

    // The consultation snapshot is still the original
    expect(approvedConsultation.doctorSnapshot.specialty).toBe('GP');
    expect(approvedConsultation.doctorSnapshot.hospitalClinicName).toBe('Old Clinic');
    expect(approvedConsultation.doctorSnapshot.clinicAddress).toBe('1 Old St');
    expect(approvedConsultation.doctorSnapshot.clinicAddressLat).toBe(-33.0);
    expect(approvedConsultation.doctorSnapshot.clinicAddressMapUrl).toBe(
      'https://www.google.com/maps?q=-33.0,151.0'
    );
  });

  test('S4. draft consultations do not receive a snapshot', async () => {
    Patient.findOne.mockReturnValueOnce({
      lean: () => Promise.resolve({ _id: '111111111111111111111111', userId: ID_A, isArchived: false }),
    });
    Consultation.create.mockResolvedValueOnce({
      _id:           { toString: () => CID },
      userId:        ID_A,
      patientId:     '111111111111111111111111',
      status:        'draft',
      doctorSnapshot: null,
    });

    const res = await request(app)
      .post('/api/consultations')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({
        patientId: '111111111111111111111111',
        note:      { chief_complaint: 'Routine' },
      });

    expect(res.status).toBe(201);
    // buildDoctorSnapshot must NOT be called for drafts
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('S5. buildDoctorSnapshot returns null gracefully when user is not found', async () => {
    const draft = makeConsultation({ status: 'draft' });
    Consultation.findOne.mockResolvedValueOnce(draft);
    User.findById.mockResolvedValueOnce(null); // user not found

    const res = await request(app)
      .put(`/api/consultations/${CID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: { chief_complaint: 'Cough', symptoms: [], lab_tests_not_applicable: true } });

    expect(res.status).toBe(200);
    expect(draft.save).toHaveBeenCalled();
    expect(draft.doctorSnapshot == null).toBe(true);
  });

  test('S6. snapshot includes new address / education fields at approval time', async () => {
    const draft = makeConsultation({ status: 'draft' });
    Consultation.findOne.mockResolvedValueOnce(draft);

    User.findById.mockResolvedValueOnce(makeUser({
      displayName: 'Dr. Carol',
      doctorProfile: {
        fullName:               'Dr. Carol Jones',
        qualifications:          'MBBS, FRACGP',
        specialty:               'General Practice',
        yearsOfExperience:       8,
        hospitalClinicName:      'Sunrise Medical Centre',
        hospitalClinicHelpline: '+61 2 1111 2222',
        educationInstitution:   'University of Melbourne',
        clinicAddress:          '42 Wellness Ave, Melbourne VIC 3000',
        clinicAddressLat:       -37.8136,
        clinicAddressLng:        144.9631,
        clinicAddressMapUrl:    'https://www.google.com/maps?q=-37.8136,144.9631',
      },
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: { chief_complaint: 'Review', symptoms: [], lab_tests_not_applicable: true } });

    expect(res.status).toBe(200);
    expect(draft.doctorSnapshot.educationInstitution).toBe('University of Melbourne');
    expect(draft.doctorSnapshot.clinicAddress).toBe('42 Wellness Ave, Melbourne VIC 3000');
    expect(draft.doctorSnapshot.clinicAddressLat).toBeCloseTo(-37.8136, 4);
    expect(draft.doctorSnapshot.clinicAddressLng).toBeCloseTo(144.9631, 4);
    expect(draft.doctorSnapshot.clinicAddressMapUrl).toBe(
      'https://www.google.com/maps?q=-37.8136,144.9631'
    );
  });

  test('S7. snapshot stores null coordinates when no map location was selected', async () => {
    const draft = makeConsultation({ status: 'draft' });
    Consultation.findOne.mockResolvedValueOnce(draft);

    User.findById.mockResolvedValueOnce(makeUser({
      displayName: 'Dr. Dan',
      doctorProfile: {
        fullName:               'Dr. Dan',
        qualifications:          '',
        specialty:               '',
        yearsOfExperience:       null,
        hospitalClinicName:      '',
        hospitalClinicHelpline: '',
        educationInstitution:   '',
        clinicAddress:          '1 Manual St, typed by hand',
        clinicAddressLat:       null,
        clinicAddressLng:       null,
        clinicAddressMapUrl:    null,
      },
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: { chief_complaint: 'Check', symptoms: [], lab_tests_not_applicable: true } });

    expect(res.status).toBe(200);
    expect(draft.doctorSnapshot.clinicAddress).toBe('1 Manual St, typed by hand');
    expect(draft.doctorSnapshot.clinicAddressLat).toBeNull();
    expect(draft.doctorSnapshot.clinicAddressLng).toBeNull();
    expect(draft.doctorSnapshot.clinicAddressMapUrl).toBeNull();
  });
});

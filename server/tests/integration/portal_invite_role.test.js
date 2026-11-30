'use strict';

/**
 * F-06 — Explicit doctor-role check on patient portal invite endpoint
 *
 * POST /api/patient-portal/auth/invite must reject any authenticated
 * user whose role is not 'doctor', returning HTTP 403.
 *
 * Before the fix the route relied on the structural assumption that only
 * doctors have User accounts.  The fix adds an explicit requireDoctor
 * middleware that inspects req.user.role.
 *
 * Scenarios:
 *
 *  R1.  Unauthenticated request → 401 (unchanged baseline)
 *  R2.  Missing patientId → 400 (validation still runs for valid doctor)
 *  R3.  Valid doctor token with valid patient → 201 (happy path preserved)
 *  R4.  Authenticated user with role 'patient' → 403 (new explicit check)
 *  R5.  Authenticated user with role 'nurse' → 403 (hypothetical future role)
 *  R6.  Authenticated user with role 'admin' → 403 (hypothetical future role)
 *  R7.  Doctor token but patient belongs to another doctor → 404
 *       (ownership check still runs for valid doctors)
 *  R8.  Doctor token with existing PatientAccount → 409
 *       (existing account check still runs)
 */

const request = require('supertest');

// ---------------------------------------------------------------------------
// Mocks — declared before requiring app
// ---------------------------------------------------------------------------

jest.mock('../../src/models/Patient', () => ({
  findOne:          jest.fn(),
  find:             jest.fn(),
  findById:         jest.fn(),
  findByIdAndUpdate: jest.fn().mockResolvedValue(true),
  create:           jest.fn(),
}));
const Patient = require('../../src/models/Patient');

jest.mock('../../src/models/PatientAccount', () => ({
  findOne:          jest.fn(),
  findById:         jest.fn(),
  findByIdAndUpdate: jest.fn().mockResolvedValue(true),
  create:           jest.fn(),
}));
const PatientAccount = require('../../src/models/PatientAccount');

// RecordingConsent is required by other routes mounted in the same app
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

function makeToken(userId, role, email) {
  const jwt = require('jsonwebtoken');
  return jwt.sign(
    { sub: userId, email: email ?? `${userId}@test.com`, role },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );
}

const DOCTOR_ID  = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const PATIENT_ID = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const DOCTOR_TOKEN  = makeToken(DOCTOR_ID, 'doctor');
const PATIENT_TOKEN = makeToken(DOCTOR_ID, 'patient');  // same sub, wrong role
const NURSE_TOKEN   = makeToken(DOCTOR_ID, 'nurse');    // hypothetical future role
const ADMIN_TOKEN   = makeToken(DOCTOR_ID, 'admin');    // hypothetical future role

function makePatient(overrides = {}) {
  return {
    _id:                  { toString: () => PATIENT_ID },
    userId:               DOCTOR_ID,
    portalInviteTokenHash: null,
    portalInviteExpiresAt: null,
    portalInviteUsedAt:    null,
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

// ===========================================================================
// R1. Unauthenticated → 401 (baseline)
// ===========================================================================

test('R1. unauthenticated request → 401', async () => {
  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(401);
  expect(Patient.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// R2. Valid doctor, missing patientId → 400 (validation still runs)
// ===========================================================================

test('R2. doctor token with missing patientId → 400 (validation still active)', async () => {
  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${DOCTOR_TOKEN}`)
    .send({});  // no patientId

  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/patientId is required/i);
});

// ===========================================================================
// R3. Valid doctor + valid patient → 201 (happy path preserved)
// ===========================================================================

test('R3. doctor token with valid patient → 201 (invite created)', async () => {
  Patient.findOne.mockResolvedValueOnce(makePatient());
  PatientAccount.findOne.mockResolvedValueOnce(null); // no existing account

  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${DOCTOR_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(201);
  expect(res.body.success).toBe(true);
  expect(typeof res.body.inviteToken).toBe('string');
  expect(res.body.inviteToken.length).toBeGreaterThan(20);
});

// ===========================================================================
// R4. Authenticated user with role 'patient' → 403 (F-06 check)
// ===========================================================================

test('R4. patient role token → 403 (explicit role check)', async () => {
  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${PATIENT_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(403);
  expect(res.body.success).toBe(false);
  expect(res.body.message).toMatch(/doctor account/i);

  // No DB queries should have been made — rejected before reaching controller
  expect(Patient.findOne).not.toHaveBeenCalled();
  expect(PatientAccount.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// R5. Role 'nurse' → 403 (hypothetical future role, same explicit check)
// ===========================================================================

test('R5. nurse role token → 403 (non-doctor role rejected)', async () => {
  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${NURSE_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(403);
  expect(res.body.message).toMatch(/doctor account/i);
  expect(Patient.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// R6. Role 'admin' → 403 (hypothetical future role)
// ===========================================================================

test('R6. admin role token → 403 (non-doctor role rejected)', async () => {
  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(403);
  expect(Patient.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// R7. Doctor token, patient belongs to another doctor → 404
//     (ownership check still active after role check passes)
// ===========================================================================

test('R7. doctor token + foreign patient → 404 (ownership check still active)', async () => {
  Patient.findOne.mockResolvedValueOnce(null); // patient not found for this doctor

  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${DOCTOR_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(404);
  // Ownership query was attempted — role check passed correctly
  expect(Patient.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ userId: DOCTOR_ID })
  );
});

// ===========================================================================
// R8. Doctor token + patient already has a portal account → 409
// ===========================================================================

test('R8. doctor token + existing PatientAccount → 409', async () => {
  Patient.findOne.mockResolvedValueOnce(makePatient());
  PatientAccount.findOne.mockResolvedValueOnce({ _id: 'existing-account-id' });

  const res = await request(app)
    .post('/api/patient-portal/auth/invite')
    .set('Authorization', `Bearer ${DOCTOR_TOKEN}`)
    .send({ patientId: PATIENT_ID });

  expect(res.status).toBe(409);
  expect(res.body.message).toMatch(/already exists/i);
});

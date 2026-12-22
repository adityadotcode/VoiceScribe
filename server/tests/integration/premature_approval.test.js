'use strict';

/**
 * Premature-approval regression suite
 *
 * Root cause fixed: POST /api/consultations honoured a client-supplied
 * `status` field (including "approved"), persisting finalized records with
 * approval metadata and a doctor snapshot without any explicit doctor
 * approval action.  Creation now always persists draft/pending-review.
 *
 * Scenarios (Task 4 items 1–5, 7(api), 9–12):
 *  D1.  Creating a consultation (draft payload) persists status draft with
 *       null approval metadata and no doctorSnapshot.
 *  D2.  POSTing with status "approved" cannot approve — draft persisted,
 *       no snapshot fetch, no approval timestamps.
 *  A1.  Successful audio upload never touches the Consultation model.
 *  A2.  Successful transcription never touches the Consultation model.
 *  A3.  Successful AI extraction never touches the Consultation model.
 *  S1.  Saving an extracted note (PUT draft) preserves draft status and
 *       keeps approvedAt/approvedBy null — including lab tests + follow-up edits.
 *  V1.  Viewing (GET) the consultation detail twice leaves status draft and
 *       triggers no snapshot capture or approval write.
 *  P1.  Only the explicit approval PUT transitions draft→approved, sets
 *       approvedAt/approvedBy from the authenticated doctor, and captures the
 *       doctor snapshot (after lab-tests resolution + chief complaint checks).
 *  P2.  Approval PUT without chief_complaint → 400 (validation preserved).
 *  P3.  Approval PUT without resolved lab tests → 400 (gate preserved).
 *  P4.  Malformed status on PUT ("banana") → 400 (enum validation preserved).
 *  I1.  An approved consultation is immutable: re-approve PUT → 409, any
 *       other PUT → 403.
 *  C1.  Correction/versioning approval workflow still works: correction draft
 *       approves via the same PUT, preserving correctionOf and snapshot capture.
 */

const request = require('supertest');
const mongoose = require('mongoose');

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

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

jest.mock('../../src/models/User', () => ({
  findById:          jest.fn(),
  findOne:           jest.fn(),
  findByIdAndUpdate: jest.fn().mockResolvedValue(true),
  create:            jest.fn(),
}));
const User = require('../../src/models/User');

jest.mock('../../src/models/RecordingConsent', () => {
  const m = jest.fn();
  m.findOne          = jest.fn();
  m.findOneAndUpdate = jest.fn();
  m.create           = jest.fn();
  m.WORDING_VERSION  = 'v1';
  m.WORDING_TEXT     = 'Consent text.';
  return m;
});
const RecordingConsent = require('../../src/models/RecordingConsent');

// Pipeline service mocks — audio/transcribe/extract must stay Consultation-free.
jest.mock('../../src/services/s3Service', () => ({
  uploadAudio:       jest.fn().mockResolvedValue('consultations/sample.webm'),
  deleteAudioObject: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../src/services/transcribeService', () => ({
  transcribeAudio: jest.fn().mockResolvedValue({
    transcript:          'Patient reports fever and cough.',
    detectedLanguages:    [{ code: 'en-IN', duration: 42 }],
    speakerUtterances:    [{ speaker: 'spk_0', startTime: 0, endTime: 4, text: 'Patient reports fever and cough.' }],
  }),
}));

jest.mock('../../src/services/bedrockService', () => ({
  extractClinicalNote: jest.fn().mockResolvedValue({
    patient: { name: '', age: null, sex: '' },
    chief_complaint: 'Fever with cough',
    symptoms: ['fever', 'cough'],
    duration: '',
    history: '',
    observations: [],
    assessment: '',
    medications_mentioned: [],
    follow_up: '',
    missing_information: [],
    uncertain_fields: [],
    lab_tests_recommended: [],
  }),
}));

const { transcribeAudio } = require('../../src/services/transcribeService');
const { extractClinicalNote } = require('../../src/services/bedrockService');

// ---------------------------------------------------------------------------
// App + helpers
// ---------------------------------------------------------------------------

let app;
beforeAll(() => { app = require('../../src/app'); });
beforeEach(() => {
  jest.resetAllMocks();
  User.findById.mockResolvedValue({
    _id:         { toString: () => ID_A },
    displayName: 'Dr. Test',
    isActive:    true,
    doctorProfile: {
      fullName: 'Dr. Test', qualifications: 'MBBS', specialty: '',
      yearsOfExperience: null, hospitalClinicName: '', hospitalClinicHelpline: '',
      educationInstitution: '', clinicAddress: '',
      clinicAddressLat: null, clinicAddressLng: null, clinicAddressMapUrl: null,
    },
  });
});

function makeToken(userId, role = 'doctor') {
  const jwt = require('jsonwebtoken');
  return jwt.sign(
    { sub: userId, email: `${userId}@test.com`, role },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );
}

const ID_A  = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const PID_1 = '111111111111111111111111';
const CID_1 = '222222222222222222222222';
const CID_2 = '333333333333333333333333';
const CEID  = '444444444444444444444444';

const TOKEN_A = makeToken(ID_A);

function makeNote(overrides = {}) {
  return {
    chief_complaint: 'Fever with cough',
    symptoms: ['fever'],
    duration: '2 days',
    history: '',
    observations: [],
    assessment: '',
    medications_mentioned: [],
    follow_up: 'Return in 1 week',
    missing_information: [],
    uncertain_fields: [],
    lab_tests_recommended: ['CBC'],
    lab_tests_not_applicable: null,
    patient: { name: '', age: null, sex: '' },
    ...overrides,
  };
}

function makePatient() {
  return { lean: () => Promise.resolve({ _id: PID_1, userId: ID_A, isArchived: false }) };
}

function makeDraft(overrides = {}) {
  return {
    _id:            { toString: () => CID_1 },
    userId:         ID_A,
    patientId:      PID_1,
    status:         'draft',
    note:           makeNote(),
    approvedAt:      null,
    approvedBy:      null,
    doctorSnapshot:  null,
    correctionOf:    null,
    supersededBy:    null,
    save: jest.fn().mockImplementation(function () { return Promise.resolve(this); }),
    ...overrides,
  };
}

function consultationCalls() {
  return (
    Consultation.create.mock.calls.length +
    Consultation.findOne.mock.calls.length +
    Consultation.findOneAndUpdate.mock.calls.length +
    Consultation.find.mock.calls.length +
    Consultation.aggregate.mock.calls.length
  );
}

// ===========================================================================
// D — Draft creation semantics
// ===========================================================================

describe('D. Consultation creation always drafts', () => {

  beforeEach(() => {
    Patient.findOne.mockReturnValue(makePatient());
  });

  test('D1. draft payload creates a draft with null approval metadata and no snapshot', async () => {
    let payload = null;
    Consultation.create.mockImplementationOnce((p) => {
      payload = p;
      return Promise.resolve({ _id: { toString: () => CID_1 }, status: 'draft', note: p.note });
    });

    const res = await request(app)
      .post('/api/consultations')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ patientId: PID_1, note: makeNote() });

    expect(res.status).toBe(201);
    expect(payload.status).toBe('draft');
    expect(payload.approvedAt).toBeNull();
    expect(payload.approvedBy).toBeNull();
    expect(payload).not.toHaveProperty('doctorSnapshot');
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('D2. POST with status "approved" cannot approve — draft persisted', async () => {
    let payload = null;
    Consultation.create.mockImplementationOnce((p) => {
      payload = p;
      return Promise.resolve({ _id: { toString: () => CID_1 }, status: 'draft', note: p.note });
    });

    const res = await request(app)
      .post('/api/consultations')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ patientId: PID_1, status: 'approved', note: makeNote() });

    expect(res.status).toBe(201);
    expect(payload.status).toBe('draft');
    expect(payload.approvedAt).toBeNull();
    expect(payload.approvedBy).toBeNull();
    expect(payload).not.toHaveProperty('doctorSnapshot');
    expect(User.findById).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// A — Pipeline steps never touch consultation state
// ===========================================================================

describe('A. Upload / transcribe / extract never approve or write consultations', () => {

  beforeEach(() => {
    // Pending consent event carrying the uploaded S3 key.
    RecordingConsent.findOne.mockResolvedValue({
      _id: CEID, userId: ID_A, patientId: PID_1,
      status: 'pending', uploadedObjectKey: 'consultations/sample.webm',
      givenAt: new Date(),
      save: jest.fn().mockResolvedValue(true),
    });
  });

  test('A1. successful audio upload leaves the Consultation model untouched', async () => {
    const res = await request(app)
      .post('/api/audio')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .field('consentEventId', CEID)
      .attach('audio', Buffer.from('webm-bytes'), {
        filename: 'sample.webm',
        contentType: 'audio/webm',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(consultationCalls()).toBe(0);
  });

  test('A2. successful transcription leaves the Consultation model untouched', async () => {
    const res = await request(app)
      .post('/api/transcribe')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ objectKey: 'consultations/sample.webm', consentEventId: CEID });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(transcribeAudio).toHaveBeenCalled();
    expect(consultationCalls()).toBe(0);
  });

  test('A3. successful AI extraction leaves the Consultation model untouched', async () => {
    const res = await request(app)
      .post('/api/extract-note')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ transcript: 'Patient reports fever and cough.' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(extractClinicalNote).toHaveBeenCalled();
    // The extracted note is returned but never persisted/approved here.
    expect(consultationCalls()).toBe(0);
  });
});

// ===========================================================================
// S / V — Draft saving and viewing keep pending-review state
// ===========================================================================

describe('S/V. Saving and viewing keep the consultation in draft', () => {

  test('S1. PUT draft edit preserves status draft, edits lab tests + follow-up', async () => {
    const draft = makeDraft();
    Consultation.findOne.mockResolvedValueOnce(draft);

    const edited = makeNote({
      lab_tests_recommended: ['CBC', 'Chest X-ray'],
      lab_tests_not_applicable: null,
      follow_up: 'Review in 3 days with results',
    });

    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ note: edited }); // no status field → pure draft edit

    expect(res.status).toBe(200);
    expect(draft.save).toHaveBeenCalled();
    expect(draft.status).toBe('draft');
    expect(draft.approvedAt).toBeNull();
    expect(draft.approvedBy).toBeNull();
    expect(draft.note.lab_tests_recommended).toEqual(['CBC', 'Chest X-ray']);
    expect(draft.note.follow_up).toBe('Review in 3 days with results');
    expect(draft.doctorSnapshot).toBeNull();
  });

  test('V1. GET detail (twice) does not approve, snapshot, or mutate the draft', async () => {
    const doc = {
      _id: CID_1, userId: ID_A, status: 'draft',
      note: makeNote(), approvedAt: null, approvedBy: null, doctorSnapshot: null,
    };
    Consultation.findOne.mockReturnValue({
      lean: () => Promise.resolve(doc),
    });

    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .get(`/api/consultations/${CID_1}`)
        .set('Authorization', `Bearer ${TOKEN_A}`);
      expect(res.status).toBe(200);
      expect(res.body.consultation.status).toBe('draft');
      expect(res.body.consultation.approvedAt).toBeNull();
    }

    // Read-only path: no snapshot capture, no approval writes.
    expect(User.findById).not.toHaveBeenCalled();
    expect(Consultation.create).not.toHaveBeenCalled();
    expect(Consultation.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// P — Explicit approval is the only transition to approved
// ===========================================================================

describe('P. Explicit approval PUT is the sole finalize path', () => {

  test('P1. resolved approval PUT flips draft→approved with metadata + snapshot', async () => {
    const draft = makeDraft();
    Consultation.findOne.mockResolvedValueOnce(draft);

    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: makeNote() });

    expect(res.status).toBe(200);
    expect(draft.status).toBe('approved');
    expect(draft.approvedAt).toBeInstanceOf(Date);
    expect(draft.approvedBy).toBe(ID_A);
    expect(draft.save).toHaveBeenCalled();
    // Snapshot captured exactly once, from the authenticated doctor.
    expect(User.findById).toHaveBeenCalledWith(ID_A);
    expect(User.findById.mock.calls.length).toBe(1);
    expect(draft.doctorSnapshot).toBeDefined();
    expect(draft.doctorSnapshot.fullName).toBe('Dr. Test');
  });

  test('P2. approval PUT without chief_complaint → 400', async () => {
    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: makeNote({ chief_complaint: '' }) });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/chief_complaint/i);
  });

  test('P3. approval PUT without resolved lab tests → 400', async () => {
    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({
        status: 'approved',
        note: makeNote({ lab_tests_recommended: [], lab_tests_not_applicable: null }),
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/lab tests/i);
  });

  test('P4. malformed status on PUT ("banana") → 400', async () => {
    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'banana', note: makeNote() });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/status/i);
  });
});

// ===========================================================================
// I — Approved immutability
// ===========================================================================

describe('I. Approved consultations remain immutable', () => {

  test('I1a. re-approve PUT → 409 "already approved"', async () => {
    Consultation.findOne.mockResolvedValueOnce(makeDraft({
      status: 'approved', approvedAt: new Date(), approvedBy: ID_A,
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: makeNote() });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already approved/i);
  });

  test('I1b. any other PUT against an approved doc → 403', async () => {
    Consultation.findOne.mockResolvedValueOnce(makeDraft({
      status: 'approved', approvedAt: new Date(), approvedBy: ID_A,
    }));

    const res = await request(app)
      .put(`/api/consultations/${CID_1}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ note: makeNote({ follow_up: 'tampered' }) });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/cannot be modified/i);
  });
});

// ===========================================================================
// C — Correction approval workflow still functions
// ===========================================================================

describe('C. Correction approval workflow unchanged', () => {

  test('C1. correction draft approves via the same PUT, preserving correctionOf', async () => {
    const correctionDraft = makeDraft({
      _id:         { toString: () => CID_2 },
      correctionOf: CID_1,
    });
    Consultation.findOne.mockResolvedValueOnce(correctionDraft);

    const res = await request(app)
      .put(`/api/consultations/${CID_2}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'approved', note: makeNote() });

    expect(res.status).toBe(200);
    expect(correctionDraft.status).toBe('approved');
    expect(correctionDraft.correctionOf.toString()).toBe(CID_1);
    expect(correctionDraft.approvedBy).toBe(ID_A);
    expect(correctionDraft.doctorSnapshot).toBeDefined();
  });
});

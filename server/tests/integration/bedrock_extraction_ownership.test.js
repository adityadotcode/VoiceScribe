'use strict';

/**
 * F-01 fix — Bedrock note extraction: S3 objectKey ownership validation
 *
 * Before this fix POST /api/extract-note accepted a client-supplied objectKey
 * and called deleteAudioObject() without verifying that the S3 object belongs
 * to the authenticated doctor.  Any authenticated doctor could trigger deletion
 * of an arbitrary key in the S3 bucket.
 *
 * After the fix the controller verifies via RecordingConsent that:
 *   1. A document with uploadedObjectKey === objectKey exists.
 *   2. That document belongs to req.user.id (the authenticated doctor).
 *
 * Scenarios covered:
 *
 *  D1.  No objectKey supplied — extraction works, no deletion, no consent query.
 *  D2.  objectKey belongs to the authenticated doctor — extraction + deletion.
 *  D3.  objectKey belongs to a DIFFERENT doctor — extraction works, NO deletion.
 *  D4.  objectKey is completely unknown (no consent row) — extraction works, NO deletion.
 *  D5.  Bedrock extraction fails — no deletion even for a valid objectKey.
 *  D6.  objectKey is an empty string — extraction works, no deletion, no consent query.
 *  D7.  objectKey is present but RecordingConsent.findOne throws — extraction
 *       still succeeds and no deletion is attempted (error is swallowed).
 *  D8.  Valid pipeline: deletion is NOT awaited (fire-and-forget) so the HTTP
 *       response is returned before deletion completes.
 *  D9.  Client-supplied userId in body is never used for the ownership check —
 *       only req.user.id (from JWT) is used.
 *  D10. Unauthenticated request → 401 (route guard still active).
 */

const request = require('supertest');

// ---------------------------------------------------------------------------
// Mocks — declared before requiring app
// ---------------------------------------------------------------------------

jest.mock('../../src/models/RecordingConsent', () => {
  const mockFn = jest.fn();
  mockFn.findOne          = jest.fn();
  mockFn.findOneAndUpdate = jest.fn();
  mockFn.create           = jest.fn();
  mockFn.WORDING_VERSION  = 'v1';
  mockFn.WORDING_TEXT     = 'Consent text.';
  return mockFn;
});
const RecordingConsent = require('../../src/models/RecordingConsent');

jest.mock('../../src/services/bedrockService', () => ({
  extractClinicalNote:           jest.fn(),
  generateChangeSummaryNarrative: jest.fn(),
}));
const { extractClinicalNote } = require('../../src/services/bedrockService');

jest.mock('../../src/services/s3Service', () => ({
  uploadAudio:       jest.fn(),
  deleteAudioObject: jest.fn().mockResolvedValue(undefined),
}));
const { deleteAudioObject } = require('../../src/services/s3Service');

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

let app;
beforeAll(() => { app = require('../../src/app'); });
beforeEach(() => {
  jest.resetAllMocks();
  // deleteAudioObject must always return a Promise so .catch() is safe.
  // resetAllMocks() clears the initial mockResolvedValue set at mock declaration time.
  deleteAudioObject.mockResolvedValue(undefined);
});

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

const DOCTOR_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const DOCTOR_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const TOKEN_A  = makeToken(DOCTOR_A);
const TOKEN_B  = makeToken(DOCTOR_B);
const KEY_A    = 'consultations/doctor-a-recording.webm';
const KEY_B    = 'consultations/doctor-b-recording.webm';

const SAMPLE_NOTE = {
  patient:               { name: '', age: null, sex: '' },
  chief_complaint:       'Cough',
  symptoms:              ['cough'],
  duration:              '3 days',
  history:               '',
  observations:          [],
  assessment:            '',
  medications_mentioned: [],
  follow_up:             '',
  missing_information:   [],
  uncertain_fields:      [],
};

/** Consent event fixture for DOCTOR_A owning KEY_A */
function makeConsentEvent(overrides = {}) {
  return {
    _id:               { toString: () => '333333333333333333333333' },
    userId:            DOCTOR_A,
    patientId:         '111111111111111111111111',
    uploadedObjectKey: KEY_A,
    status:            'linked',
    ...overrides,
  };
}

// ===========================================================================
// D1 — No objectKey supplied
// ===========================================================================

test('D1. no objectKey — extraction succeeds, deleteAudioObject never called, no consent query', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.' });

  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(res.body.note.chief_complaint).toBe('Cough');

  // No S3 deletion and no consent lookup when objectKey is absent
  expect(deleteAudioObject).not.toHaveBeenCalled();
  expect(RecordingConsent.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// D2 — objectKey belongs to the authenticated doctor → deletion allowed
// ===========================================================================

test('D2. objectKey owned by authenticated doctor — extraction + deletion triggered', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);

  // RecordingConsent confirms KEY_A belongs to DOCTOR_A
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_A });

  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);

  // Consent query must use req.user.id (DOCTOR_A) and the exact key
  expect(RecordingConsent.findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      uploadedObjectKey: KEY_A,
      userId:            DOCTOR_A,
    })
  );

  // Deletion must be triggered exactly once with the correct key
  expect(deleteAudioObject).toHaveBeenCalledTimes(1);
  expect(deleteAudioObject).toHaveBeenCalledWith(KEY_A);
});

// ===========================================================================
// D3 — objectKey belongs to a DIFFERENT doctor → deletion must NOT happen
// ===========================================================================

test('D3. objectKey belonging to a different doctor — deletion never called', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);

  // Doctor A's token, but objectKey is DOCTOR B's key.
  // RecordingConsent.findOne returns null (no document with KEY_B owned by DOCTOR_A).
  RecordingConsent.findOne.mockResolvedValueOnce(null);

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_B });

  // Extraction still succeeds (note is returned normally)
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);

  // Ownership check was performed with the authenticated doctor's ID
  expect(RecordingConsent.findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      uploadedObjectKey: KEY_B,
      userId:            DOCTOR_A,   // req.user.id — not from client body
    })
  );

  // No deletion — key does not belong to this doctor
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// D4 — Completely unknown objectKey → deletion must NOT happen
// ===========================================================================

test('D4. unknown objectKey not in any RecordingConsent — deletion never called', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);
  RecordingConsent.findOne.mockResolvedValueOnce(null); // no match

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: 'consultations/unknown.webm' });

  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// D5 — Bedrock extraction fails → deletion never attempted
// ===========================================================================

test('D5. Bedrock extraction fails — deleteAudioObject never called even for valid objectKey', async () => {
  extractClinicalNote.mockRejectedValueOnce(new Error('Bedrock internal error'));

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_A });

  expect(res.status).toBe(500);
  expect(res.body.success).toBe(false);

  // No consent check and no deletion when extraction fails
  expect(RecordingConsent.findOne).not.toHaveBeenCalled();
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// D6 — Empty string objectKey → treated as absent, no consent query
// ===========================================================================

test('D6. empty string objectKey — extraction succeeds, no deletion, no consent query', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: '' });

  expect(res.status).toBe(200);
  expect(deleteAudioObject).not.toHaveBeenCalled();
  expect(RecordingConsent.findOne).not.toHaveBeenCalled();
});

// ===========================================================================
// D7 — RecordingConsent.findOne throws — extraction still succeeds
// ===========================================================================

test('D7. RecordingConsent.findOne throws — extraction still succeeds, deletion skipped', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);
  RecordingConsent.findOne.mockRejectedValueOnce(new Error('DB timeout'));

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_A });

  // Extraction response must be unaffected by a consent-query failure
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(res.body.note.chief_complaint).toBe('Cough');

  // Deletion is skipped when consent query throws
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// D8 — Response is returned immediately; deletion is fire-and-forget
// ===========================================================================

test('D8. deletion is fire-and-forget — response returned before deleteAudioObject resolves', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());

  // Make deleteAudioObject take a long time — the response must still be fast
  let deletionStarted = false;
  let deletionResolved = false;
  deleteAudioObject.mockImplementationOnce(() => {
    deletionStarted = true;
    return new Promise((resolve) => setTimeout(() => { deletionResolved = true; resolve(); }, 2000));
  });

  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_A });

  // Response must arrive before the slow deletion resolves
  expect(res.status).toBe(200);
  expect(deletionStarted).toBe(true);
  expect(deletionResolved).toBe(false); // not yet resolved — fire-and-forget
});

// ===========================================================================
// D9 — Client-supplied userId in body is NOT used for ownership check
// ===========================================================================

test('D9. client-supplied userId in body is ignored — req.user.id used instead', async () => {
  extractClinicalNote.mockResolvedValueOnce(SAMPLE_NOTE);
  RecordingConsent.findOne.mockResolvedValueOnce(null); // no match (correct — DOCTOR_A does not own KEY_B)

  // Doctor A's token, but attacker injects DOCTOR_B's userId in the body
  const res = await request(app)
    .post('/api/extract-note')
    .set('Authorization', `Bearer ${TOKEN_A}`)
    .send({
      transcript: 'Patient has a cough.',
      objectKey:  KEY_B,
      userId:     DOCTOR_B,  // attacker tries to claim ownership as DOCTOR_B
    });

  expect(res.status).toBe(200);

  // The ownership check must use req.user.id (DOCTOR_A from the JWT),
  // not the client-supplied userId (DOCTOR_B)
  expect(RecordingConsent.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ userId: DOCTOR_A })
  );
  expect(RecordingConsent.findOne).toHaveBeenCalledWith(
    expect.not.objectContaining({ userId: DOCTOR_B })
  );

  // KEY_B does not belong to DOCTOR_A — no deletion
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// D10 — Unauthenticated request → 401 (route-level guard unchanged)
// ===========================================================================

test('D10. unauthenticated request → 401, no note extraction attempted', async () => {
  const res = await request(app)
    .post('/api/extract-note')
    .send({ transcript: 'Patient has a cough.', objectKey: KEY_A });

  expect(res.status).toBe(401);
  expect(extractClinicalNote).not.toHaveBeenCalled();
  expect(RecordingConsent.findOne).not.toHaveBeenCalled();
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

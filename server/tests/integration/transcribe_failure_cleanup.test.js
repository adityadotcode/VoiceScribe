'use strict';

/**
 * F-12 — Transcription failure S3 cleanup
 *
 * Tests that the transcribeController correctly deletes S3 audio objects
 * when transcription fails, without affecting successful flows or allowing
 * unauthorized deletion.
 *
 * Scenarios:
 *
 *  T1.  Transcription failure — S3 object deleted using server-authoritative key
 *  T2.  Transcription failure — deleted key comes from consent document, not
 *       client-supplied objectKey (even though both are equal, we verify the
 *       DB-sourced key is what gets passed to deleteAudioObject)
 *  T3.  Consent event not found (invalid/foreign key) — transcription never
 *       attempted, deleteAudioObject never called
 *  T4.  Transcription success — deleteAudioObject NOT called (audio still
 *       needed for Bedrock extraction)
 *  T5.  S3 deletion failure after transcription failure — original 500
 *       transcription error is still returned to caller
 *  T6.  Transcription failure — consentEvent has no uploadedObjectKey
 *       (edge case: upload may have failed) → deleteAudioObject not called
 *  T7.  Existing B9 equivalence: safe error message still returned on failure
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

jest.mock('../../src/services/transcribeService', () => ({
  transcribeAudio: jest.fn(),
}));
const { transcribeAudio } = require('../../src/services/transcribeService');

jest.mock('../../src/services/s3Service', () => ({
  uploadAudio:       jest.fn(),
  deleteAudioObject: jest.fn(),
}));
const { deleteAudioObject } = require('../../src/services/s3Service');

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

let app;
beforeAll(() => { app = require('../../src/app'); });
beforeEach(() => {
  jest.resetAllMocks();
  // After resetAllMocks the functions return undefined by default.
  // deleteAudioObject must resolve (not reject) unless a test overrides it.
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

const ID_A   = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const EVT_1  = '333333333333333333333333';
const KEY_A  = 'consultations/test.webm';

const tokenA = makeToken(ID_A);

/** Consent event fixture with uploadedObjectKey already set (post-upload state) */
function makeConsentEvent(overrides = {}) {
  return {
    _id:              { toString: () => EVT_1 },
    userId:           ID_A,
    patientId:        '111111111111111111111111',
    givenAt:          new Date('2026-09-01T09:00:00.000Z'),
    status:           'pending',
    uploadedObjectKey: KEY_A,
    save:             jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

const VALID_TRANSCRIBE_RESULT = {
  jobName:           'voicescribe-123',
  status:            'COMPLETED',
  transcript:        'Patient reports cough.',
  detectedLanguages: [{ code: 'en-IN', duration: 10 }],
  speakerUtterances: [],
};

// ===========================================================================
// T1. Transcription failure → S3 object deleted
// ===========================================================================

test('T1. transcription failure triggers S3 deletion of authorized audio object', async () => {
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());
  transcribeAudio.mockRejectedValueOnce(new Error('AWS Transcribe job FAILED'));

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  // Error response is returned
  expect(res.status).toBe(500);
  expect(res.body.message).toBe('Transcription failed. Please try again.');

  // S3 deletion was called
  expect(deleteAudioObject).toHaveBeenCalledTimes(1);
  expect(deleteAudioObject).toHaveBeenCalledWith(KEY_A);
});

// ===========================================================================
// T2. Deletion uses server-authoritative key from consent document
// ===========================================================================

test('T2. deletion key comes from consent document uploadedObjectKey (server-authoritative)', async () => {
  // The consent event stores the authoritative key from the upload step.
  // Even if a client somehow sends a different objectKey, the deletion
  // must use the value stored on the consent document.
  //
  // Note: the transcribeController also validates that client-supplied
  // objectKey matches uploadedObjectKey before proceeding, so if they
  // differ the request would already fail with 400.  This test verifies
  // the deletion uses consentEvent.uploadedObjectKey directly.
  const authoritativeKey = 'consultations/server-assigned-key.webm';
  RecordingConsent.findOne.mockResolvedValueOnce(
    makeConsentEvent({ uploadedObjectKey: authoritativeKey })
  );
  transcribeAudio.mockRejectedValueOnce(new Error('Transcribe timeout'));

  await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: authoritativeKey, consentEventId: EVT_1 });

  // The authoritative key from the DB document is used for deletion
  expect(deleteAudioObject).toHaveBeenCalledWith(authoritativeKey);
});

// ===========================================================================
// T3. Consent event not found — transcription not attempted, no deletion
// ===========================================================================

test('T3. invalid or foreign consent event — deleteAudioObject never called', async () => {
  // Returns null: key doesn't match, wrong user, or already linked
  RecordingConsent.findOne.mockResolvedValueOnce(null);

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  expect(res.status).toBe(400);
  expect(transcribeAudio).not.toHaveBeenCalled();
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// T4. Transcription success — deleteAudioObject NOT called
// ===========================================================================

test('T4. transcription success — audio preserved for Bedrock, no deletion', async () => {
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());
  transcribeAudio.mockResolvedValueOnce(VALID_TRANSCRIBE_RESULT);

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(res.body.transcript).toBe('Patient reports cough.');

  // Audio must NOT be deleted — it is still needed for POST /api/extract-note
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// T5. S3 deletion failure after transcription failure — original 500 returned
// ===========================================================================

test('T5. S3 deletion failure does not hide original transcription error', async () => {
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());
  transcribeAudio.mockRejectedValueOnce(new Error('Transcribe job failed'));
  // deleteAudioObject itself fails (e.g. IAM permission revoked)
  deleteAudioObject.mockRejectedValueOnce(new Error('AccessDenied: s3:DeleteObject'));

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  // Original transcription error is returned — deletion failure is not surfaced
  expect(res.status).toBe(500);
  expect(res.body.message).toBe('Transcription failed. Please try again.');

  // The deletion was attempted (even though it failed)
  expect(deleteAudioObject).toHaveBeenCalledTimes(1);

  // No credential or internal error details in the response
  const body = JSON.stringify(res.body);
  expect(body).not.toMatch(/AccessDenied/);
  expect(body).not.toMatch(/s3:/);
});

// ===========================================================================
// T6. Consent event has no uploadedObjectKey — deleteAudioObject not called
// ===========================================================================

test('T6. consent event without uploadedObjectKey — no deletion attempted', async () => {
  // Edge case: upload failed or uploadedObjectKey was never set
  RecordingConsent.findOne.mockResolvedValueOnce(
    makeConsentEvent({ uploadedObjectKey: null })
  );
  transcribeAudio.mockRejectedValueOnce(new Error('Transcribe job failed'));

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  expect(res.status).toBe(500);
  expect(res.body.message).toBe('Transcription failed. Please try again.');

  // No key to delete — deleteAudioObject must not be called with null/undefined
  expect(deleteAudioObject).not.toHaveBeenCalled();
});

// ===========================================================================
// T7. Safe error message still returned (regression for existing B9)
// ===========================================================================

test('T7. transcription failure — internal error details never exposed to caller', async () => {
  RecordingConsent.findOne.mockResolvedValueOnce(makeConsentEvent());
  transcribeAudio.mockRejectedValueOnce(
    new Error('InternalConnectionError: socket closed at host aws.amazon.com')
  );

  const res = await request(app)
    .post('/api/transcribe')
    .set('Authorization', `Bearer ${tokenA}`)
    .send({ objectKey: KEY_A, consentEventId: EVT_1 });

  expect(res.status).toBe(500);

  const body = JSON.stringify(res.body);
  expect(body).not.toMatch(/InternalConnectionError/);
  expect(body).not.toMatch(/socket closed/i);
  expect(body).not.toMatch(/aws\.amazon\.com/i);
  expect(res.body.message).toBe('Transcription failed. Please try again.');
});

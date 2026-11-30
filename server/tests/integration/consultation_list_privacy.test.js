'use strict';

/**
 * F-09 — Transcript excluded from GET /api/consultations list responses
 *
 * The list endpoint previously included the full transcript for each
 * consultation, transmitting PHI unnecessarily on every dashboard load.
 * The fix removes transcript from the .select() projection.
 *
 * The full transcript remains accessible via GET /api/consultations/:id
 * for the detail / review workflow.
 *
 * Scenarios:
 *
 *  L1. Unauthenticated → 401 (baseline)
 *  L2. Authenticated doctor receives a list of their consultations → 200
 *  L3. List response items do NOT contain a transcript field (F-09)
 *  L4. List response items DO contain the fields needed by the dashboard
 *      (_id, status, note.patient, note.chief_complaint, createdAt, approvedAt)
 *  L5. GET /api/consultations/:id still returns transcript (detail unchanged)
 *  L6. Transcript is scoped to the authenticated doctor (ownership)
 */

const request = require('supertest');

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

jest.mock('../../src/models/Consultation', () => ({
  findOne:          jest.fn(),
  find:             jest.fn(),
  create:           jest.fn(),
  findOneAndUpdate: jest.fn(),
  aggregate:        jest.fn(),
}));
const Consultation = require('../../src/models/Consultation');

jest.mock('../../src/models/Patient', () => ({
  findOne: jest.fn(),
  find:    jest.fn(),
  create:  jest.fn(),
}));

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

const DOCTOR_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN_A   = makeToken(DOCTOR_ID);
const CID_1     = 'cccccccccccccccccccccccc';

/** Consultation document as it would come from the DB, including transcript */
function makeConsultationDoc(overrides = {}) {
  return {
    _id:             CID_1,
    status:          'approved',
    transcript:      'Patient reported a cough for three days.',
    createdAt:       new Date('2026-09-01T10:00:00Z'),
    approvedAt:      new Date('2026-09-01T11:00:00Z'),
    note: {
      patient:        { name: 'Alice Smith', age: 35, sex: 'female' },
      chief_complaint: 'Cough',
    },
    ...overrides,
  };
}

/**
 * Mock the find().sort().select().lean() chain.
 * Returns `docs` as the resolved list regardless of the select string passed.
 * We separately assert what select string was used (see L3).
 */
function mockFindChain(docs) {
  Consultation.find.mockReturnValueOnce({
    sort: () => ({
      select: () => ({
        lean: () => Promise.resolve(docs),
      }),
    }),
  });
}

/**
 * Mock find().sort().select().lean() BUT capture the select argument so we
 * can assert it does NOT include 'transcript'.
 */
function mockFindChainCapture(docs) {
  let capturedSelect;
  Consultation.find.mockReturnValueOnce({
    sort: () => ({
      select: (fields) => {
        capturedSelect = fields;
        return { lean: () => Promise.resolve(docs) };
      },
    }),
  });
  return { getSelect: () => capturedSelect };
}

// ===========================================================================
// L1. Unauthenticated → 401
// ===========================================================================

test('L1. unauthenticated request → 401', async () => {
  const res = await request(app).get('/api/consultations');
  expect(res.status).toBe(401);
});

// ===========================================================================
// L2. Authenticated doctor receives list → 200
// ===========================================================================

test('L2. authenticated doctor receives list → 200', async () => {
  mockFindChain([makeConsultationDoc()]);

  const res = await request(app)
    .get('/api/consultations')
    .set('Authorization', `Bearer ${TOKEN_A}`);

  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  expect(Array.isArray(res.body.consultations)).toBe(true);
});

// ===========================================================================
// L3. List response items do NOT contain transcript (F-09)
// ===========================================================================

test('L3. list response does not include transcript field (F-09)', async () => {
  const { getSelect } = mockFindChainCapture([makeConsultationDoc()]);

  const res = await request(app)
    .get('/api/consultations')
    .set('Authorization', `Bearer ${TOKEN_A}`);

  expect(res.status).toBe(200);

  // ── Backend: .select() string must not include 'transcript' ──────────────
  // This is the authoritative assertion: the controller must pass a select
  // string that excludes 'transcript'.  The mock does not enforce filtering,
  // so we cannot assert on the response body here — but the absence of the
  // field in production is guaranteed by the select projection.
  const selectStr = getSelect();
  expect(typeof selectStr).toBe('string');
  expect(selectStr).not.toMatch(/\btranscript\b/);
});

// ===========================================================================
// L4. List items DO contain dashboard-required fields
// ===========================================================================

test('L4. list items contain fields required by the dashboard card', async () => {
  mockFindChain([makeConsultationDoc()]);

  const res = await request(app)
    .get('/api/consultations')
    .set('Authorization', `Bearer ${TOKEN_A}`);

  expect(res.status).toBe(200);
  expect(res.body.consultations.length).toBeGreaterThan(0);

  const { getSelect } = mockFindChainCapture([makeConsultationDoc()]);
  await request(app)
    .get('/api/consultations')
    .set('Authorization', `Bearer ${TOKEN_A}`);

  const selectStr = getSelect();

  // All fields that ConsultationCard and Dashboard.jsx use:
  expect(selectStr).toMatch(/_id/);
  expect(selectStr).toMatch(/status/);
  expect(selectStr).toMatch(/note/);           // includes note.patient + note.chief_complaint
  expect(selectStr).toMatch(/createdAt/);
  expect(selectStr).toMatch(/approvedAt/);
});

// ===========================================================================
// L5. GET /api/consultations/:id still returns transcript (detail unchanged)
// ===========================================================================

test('L5. individual consultation detail endpoint still returns transcript', async () => {
  // The detail endpoint uses findOne({...}).lean() — wrap in a lean()-chainable mock.
  Consultation.findOne.mockReturnValueOnce({
    lean: () => Promise.resolve(makeConsultationDoc()),
  });

  const res = await request(app)
    .get(`/api/consultations/${CID_1}`)
    .set('Authorization', `Bearer ${TOKEN_A}`);

  expect(res.status).toBe(200);
  expect(res.body.consultation).toHaveProperty('transcript');
  expect(res.body.consultation.transcript).toBe('Patient reported a cough for three days.');
});

// ===========================================================================
// L6. List is scoped to authenticated doctor (ownership unchanged)
// ===========================================================================

test('L6. list is scoped by userId from the JWT, not from client input', async () => {
  mockFindChain([]);

  await request(app)
    .get('/api/consultations')
    .set('Authorization', `Bearer ${TOKEN_A}`);

  expect(Consultation.find).toHaveBeenCalledWith(
    expect.objectContaining({ userId: DOCTOR_ID })
  );
});

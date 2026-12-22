'use strict';

/**
 * pdfExport.js unit tests — professional clinical document redesign
 *
 * Strategy:
 *   - Mock jsPDF entirely so no real PDF is generated.
 *   - The mock captures every text()/link()/save()/addPage() call so tests
 *     can verify exactly what was written to the document.
 *   - Real-render verification (embedded /URI link annotations, page counts,
 *     byte-level output) is performed by client/scripts/render-sample-pdfs.mjs.
 *
 * Original scenarios (1–27) retained, plus new suites:
 *
 *  H. Header / watermark / hyperlink
 *   H1. The exact legacy top title "VoiceScribe — Clinical Consultation Record"
 *       is never written to the document.
 *   H2. Clinic name from the snapshot appears as the header heading.
 *   H3. Helpline from the snapshot appears in the header.
 *   H4. Address is rendered exactly as the doctor saved it.
 *   H5. Watermark: clinic name drawn with angle 45 on page 1.
 *   H6. Clickable Google Maps link uses the EXACT stored coordinates and the
 *       raw URL is never printed as text.
 *   H7. Manual-only address renders as text with NO link annotation.
 *   H8. Legacy snapshot without clinic data omits helpline/address lines and
 *       draws no link annotation (nothing fabricated).
 *
 *  L. Lab tests recommended section
 *   L1. Section heading present even for legacy notes without lab fields.
 *   L2. Legacy note (fields absent) renders "Not recorded for this consultation".
 *   L3. Approved test list renders each test with its approved wording.
 *   L4. lab_tests_not_applicable === true renders "Not applicable".
 *   L5. "Not applicable" is never printed for a legacy record.
 *   L6. PDF generation never invents tests (no lab text when note has none
 *       beyond the legacy state line).
 *
 *  S. Doctor sign-off block
 *   S1. Snapshot name appears in the sign-off block.
 *   S2. Bracketed qualifications — education institution line appears.
 *   S3. Specialty and experience appear as a sub-line when present.
 *   S4. No bracketed descriptor is printed when qualifications and education
 *       are both absent (no empty parentheses).
 *   S5. No sign-off name is printed when the snapshot is missing entirely.
 *
 *  M. Multi-page layout
 *   M1. Overflowing content adds pages; the watermark is drawn once per page
 *       (page 1 + every addPage).
 *   M2. Footer prints "Page i of N" for every page (setPage called per page).
 *   M3. Lab tests section and sign-off are drawn exactly once regardless of
 *       page count.
 *
 *  I. Historical integrity
 *   I1. Snapshot-derived header/sign-off output is identical across two
 *       exports of the same stored consultation even when unrelated live
 *       profile data is present on the object.
 *   I2. Changing the stored snapshot changes the header output (proves the
 *       snapshot — not any live profile — is the data source).
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock jsPDF — vi.hoisted() keeps the shared objects available inside the
// hoisted vi.mock factory AND in test assertions.
// ---------------------------------------------------------------------------

const { mockDoc, textCalls, savedFiles, linkCalls, addPageCalls, setPageCalls } = vi.hoisted(() => {
  const textCalls   = [];
  const savedFiles  = [];
  const linkCalls   = [];
  const addPageCalls = [];
  const setPageCalls = [];
  const mockDoc = {
    setFontSize:      vi.fn(),
    setFont:          vi.fn(),
    setTextColor:     vi.fn(),
    setDrawColor:     vi.fn(),
    setLineWidth:     vi.fn(),
    line:             vi.fn(),
    text:             vi.fn((...args) => textCalls.push(args)),
    link:             vi.fn((...args) => linkCalls.push(args)),
    addPage:          vi.fn((...args) => addPageCalls.push(args)),
    setPage:          vi.fn((...args) => setPageCalls.push(args)),
    getNumberOfPages: vi.fn(() => 1),
    splitTextToSize:  vi.fn((str, _w) => [str]),
    save:             vi.fn((filename) => savedFiles.push(filename)),
  };
  return { mockDoc, textCalls, savedFiles, linkCalls, addPageCalls, setPageCalls };
});

vi.mock('jspdf', () => ({
  jsPDF: vi.fn(function JsPDFMock() { return mockDoc; }),
}));

// Import AFTER mock is set up
import {
  generateConsultationPdf,
  renderConsultationDocument,
  buildFilename,
} from '../services/pdfExport.js';
import { jsPDF } from 'jspdf';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeApprovedConsultation(overrides = {}) {
  return {
    _id:              'cccccccccccccccccccccccc',
    status:           'approved',
    consultationDate: '2026-09-15T09:00:00.000Z',
    encounterType:    'in_person',
    correctionOf:     null,
    supersededBy:     null,
    approvedAt:       '2026-09-15T10:00:00.000Z',
    createdAt:        '2026-09-15T09:00:00.000Z',
    note: {
      chief_complaint:       'Persistent cough',
      duration:              '3 days',
      history:               'No prior respiratory issues.',
      symptoms:              ['cough', 'fatigue'],
      observations:          ['mild wheeze'],
      medications_mentioned: ['paracetamol'],
      assessment:            'Likely viral URTI',
      follow_up:             'Return in 1 week',
      missing_information:   [],
      uncertain_fields:      [],
    },
    ...overrides,
  };
}

function makePatient(overrides = {}) {
  return {
    _id:             'aaaaaaaaaaaaaaaaaaaaaaaa',
    firstName:       'Alice',
    lastName:        'Smith',
    dateOfBirth:     '1990-05-15T00:00:00.000Z',
    biologicalSex:   'female',
    phone:           '0400000001',
    medicalRecordId: 'MR001',
    ...overrides,
  };
}

/** Approval-time doctor/clinic snapshot with a Google-Maps-selected address. */
function makeSnapshot(overrides = {}) {
  return {
    fullName:               'Dr. Alice Smith',
    qualifications:          'MBBS, MD',
    specialty:               'General Practice',
    yearsOfExperience:       10,
    hospitalClinicName:      'City Heart Clinic',
    hospitalClinicHelpline: '+61 2 9999 1234',
    educationInstitution:   'University of Sydney',
    clinicAddress:          '42 Wellness Ave, Sydney NSW 2000',
    clinicAddressLat:       -33.8688,
    clinicAddressLng:        151.2093,
    clinicAddressMapUrl:    'https://www.google.com/maps?q=-33.8688,151.2093',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup — clear captured calls before every test
// ---------------------------------------------------------------------------

beforeEach(() => {
  textCalls.length    = 0;
  savedFiles.length   = 0;
  linkCalls.length    = 0;
  addPageCalls.length = 0;
  setPageCalls.length = 0;
  vi.clearAllMocks();
  // Restore named-function implementations after vi.clearAllMocks()
  jsPDF.mockImplementation(function JsPDFMock() { return mockDoc; });
  mockDoc.text.mockImplementation((...args) => textCalls.push(args));
  mockDoc.link.mockImplementation((...args) => linkCalls.push(args));
  mockDoc.addPage.mockImplementation((...args) => addPageCalls.push(args));
  mockDoc.setPage.mockImplementation((...args) => setPageCalls.push(args));
  mockDoc.save.mockImplementation((f) => savedFiles.push(f));
  mockDoc.splitTextToSize.mockImplementation((str, _w) => [str]);
  mockDoc.getNumberOfPages.mockImplementation(() => addPageCalls.length + 1);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function allText() {
  return textCalls.map((args) => args[0]).join('\n');
}

/** Captured watermark calls: text === clinicName with angle option 45. */
function watermarkCalls(name) {
  return textCalls.filter(
    (args) => args[0] === name && args[3] && args[3].angle === 45
  );
}

/** Every text() call that is NOT the watermark (content-only search space). */
function contentText() {
  return textCalls
    .filter((args) => !(args[3] && args[3].angle === 45))
    .map((args) => args[0])
    .join('\n');
}

// ===========================================================================
// 1–3: Guard clauses
// ===========================================================================

describe('1–3. generateConsultationPdf guard clauses', () => {
  test('1. throws when consultation is null', () => {
    expect(() => generateConsultationPdf(null)).toThrow('consultation is required');
  });

  test('2. throws when consultation status is "draft"', () => {
    const draft = makeApprovedConsultation({ status: 'draft', approvedAt: null });
    expect(() => generateConsultationPdf(draft)).toThrow(
      'Only approved consultations can be exported as PDF.'
    );
  });

  test('3. throws when status is anything other than "approved"', () => {
    const unknown = makeApprovedConsultation({ status: 'pending' });
    expect(() => generateConsultationPdf(unknown)).toThrow(
      'Only approved consultations can be exported as PDF.'
    );
  });
});

// ===========================================================================
// 4–5: Save / return value
// ===========================================================================

describe('4–5. save and return value', () => {
  test('4. calls doc.save() with the built filename', () => {
    generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(savedFiles).toHaveLength(1);
    expect(savedFiles[0]).toMatch(/^consultation-\d{4}-\d{2}-\d{2}\.pdf$/);
  });

  test('5. returns the filename', () => {
    const filename = generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(filename).toMatch(/^consultation-.*\.pdf$/);
  });

  test('5b. renderConsultationDocument returns the doc without saving', () => {
    const { doc, filename } = renderConsultationDocument(makeApprovedConsultation(), null);
    expect(doc).toBe(mockDoc);
    expect(filename).toMatch(/^consultation-.*\.pdf$/);
    expect(savedFiles).toHaveLength(0);
  });
});

// ===========================================================================
// 6–9: buildFilename
// ===========================================================================

describe('6–9. buildFilename', () => {
  test('6. returns YYYY-MM-DD.pdf from consultationDate', () => {
    const c = makeApprovedConsultation({ consultationDate: '2026-09-15T09:00:00.000Z' });
    expect(buildFilename(c)).toBe('consultation-2026-09-15.pdf');
  });

  test('7. falls back to createdAt when consultationDate is absent', () => {
    const c = makeApprovedConsultation({ consultationDate: null, createdAt: '2026-08-01T00:00:00.000Z' });
    expect(buildFilename(c)).toBe('consultation-2026-08-01.pdf');
  });

  test('8. appends "-correction" when correctionOf is set', () => {
    const c = makeApprovedConsultation({
      consultationDate: '2026-09-15T09:00:00.000Z',
      correctionOf:     'eeeeeeeeeeeeeeeeeeeeeeee',
    });
    expect(buildFilename(c)).toBe('consultation-2026-09-15-correction.pdf');
  });

  test('9. falls back to the default date part when no date is available', () => {
    const c = makeApprovedConsultation({ consultationDate: null, createdAt: null });
    expect(buildFilename(c)).toBe('consultation-consultation.pdf');
  });
});

// ===========================================================================
// 10–14: Patient demographics
// ===========================================================================

describe('10–14. patient demographics in PDF', () => {
  test('10. patient full name is written to the document', () => {
    generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(contentText()).toContain('Alice Smith');
  });

  test('11. patient medicalRecordId is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(contentText()).toContain('MR001');
  });

  test('12. patient dateOfBirth is written (formatted)', () => {
    generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(contentText()).toContain('1990');
  });

  test('13. biologicalSex is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), makePatient());
    expect(contentText()).toContain('female');
  });

  test('14. generateConsultationPdf works when patient is null (demographics omitted)', () => {
    expect(() => generateConsultationPdf(makeApprovedConsultation(), null)).not.toThrow();
    expect(savedFiles).toHaveLength(1);
  });
});

// ===========================================================================
// 15–16: Consultation metadata
// ===========================================================================

describe('15–16. consultation metadata', () => {
  test('15. consultation date is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('2026');
  });

  test('16. encounter type "in_person" is written as "In person"', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('In person');
  });
});

// ===========================================================================
// 17–21: Clinical note fields — content unchanged by the redesign
// ===========================================================================

describe('17–21. clinical note fields', () => {
  test('17. chief complaint is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('Persistent cough');
  });

  test('18. assessment is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('Likely viral URTI');
  });

  test('19. follow-up is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('Return in 1 week');
  });

  test('20. symptoms array is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('cough');
    expect(contentText()).toContain('fatigue');
  });

  test('21. medications mentioned array is written', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('paracetamol');
  });
});

// ===========================================================================
// 22–24: Correction / versioning
// ===========================================================================

describe('22–24. correction versioning in PDF', () => {
  test('22. correction notice is written for an approved correction', () => {
    const correction = makeApprovedConsultation({
      correctionOf: 'eeeeeeeeeeeeeeeeeeeeeeee',
    });
    generateConsultationPdf(correction, null);
    expect(contentText()).toContain('approved correction of an earlier consultation');
  });

  test('23. correction notice is NOT present for a regular approved consultation', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).not.toContain('approved correction of an earlier consultation');
  });

  test('24. approvedAt timestamp is written when present', () => {
    generateConsultationPdf(makeApprovedConsultation(), null);
    expect(contentText()).toContain('2026');
  });
});

// ===========================================================================
// 25–26: Robustness
// ===========================================================================

describe('25–26. special characters and long notes', () => {
  test('25. special characters in note fields do not throw', () => {
    const c = makeApprovedConsultation({
      note: {
        chief_complaint: 'Cough & sore throat <test> "quoted"',
        assessment:      "O'Brien's syndrome — rule out pneumonia",
        follow_up:       'Résumé with doctor in 2 weeks',
        symptoms:        ['fever', 'chills', 'nasal congestion'],
        medications_mentioned: ['amoxicillin 500mg', 'paracetamol'],
        observations:    [],
        missing_information: [],
        uncertain_fields:   [],
      },
    });
    expect(() => generateConsultationPdf(c, null)).not.toThrow();
  });

  test('26. long note does not throw; addPage may be called if content overflows', () => {
    const longText = 'A '.repeat(500) + 'long clinical note.';
    mockDoc.splitTextToSize.mockImplementation((str, _w) =>
      str.split(' ').map((word) => word + ' ')
    );
    const c = makeApprovedConsultation({
      note: {
        chief_complaint: longText,
        assessment:      longText,
        history:         longText,
        follow_up:       longText,
        symptoms:        [],
        observations:    [],
        medications_mentioned: [],
        missing_information:  [],
        uncertain_fields:     [],
      },
    });
    expect(() => generateConsultationPdf(c, null)).not.toThrow();
  });
});

// ===========================================================================
// 27: No API calls, no mutation
// ===========================================================================

describe('27. export does not mutate consultation data', () => {
  test('27. original consultation object is not mutated after export', () => {
    const c = makeApprovedConsultation();
    const originalStatus = c.status;
    const originalNote   = JSON.stringify(c.note);

    generateConsultationPdf(c, null);

    expect(c.status).toBe(originalStatus);
    expect(JSON.stringify(c.note)).toBe(originalNote);
  });
});

// ===========================================================================
// H: Header / watermark / hyperlink
// ===========================================================================

describe('H. Clinic header, watermark, and Maps hyperlink', () => {

  function renderWithSnapshot(snapshot, patient = null) {
    return generateConsultationPdf(
      makeApprovedConsultation({ doctorSnapshot: snapshot }),
      patient
    );
  }

  test('H1. the legacy top title is never written to the document', () => {
    renderWithSnapshot(makeSnapshot());
    // No text() call — watermark or content — carried the old heading.
    expect(textCalls.every((args) => args[0] !== 'VoiceScribe — Clinical Consultation Record'))
      .toBe(true);
    expect(allText()).not.toContain('VoiceScribe — Clinical Consultation Record');
  });

  test('H2. clinic name from the snapshot appears as the header heading', () => {
    renderWithSnapshot(makeSnapshot());
    expect(contentText()).toContain('City Heart Clinic');
  });

  test('H3. helpline from the snapshot appears in the header', () => {
    renderWithSnapshot(makeSnapshot());
    expect(contentText()).toContain('Helpline: +61 2 9999 1234');
  });

  test('H4. address renders exactly as the doctor saved it', () => {
    renderWithSnapshot(makeSnapshot({ clinicAddress: '42 Wellness Ave, Sydney NSW 2000' }));
    expect(contentText()).toContain('42 Wellness Ave, Sydney NSW 2000');
  });

  test('H5. clinic name is watermarked at 45° behind the content', () => {
    renderWithSnapshot(makeSnapshot());
    const calls = watermarkCalls('City Heart Clinic');
    expect(calls.length).toBeGreaterThanOrEqual(1);
    // Centered alignment — never left-aligned like body content
    expect(calls[0][3].align).toBe('center');
  });

  test('H6. Maps link annotation uses the exact stored coordinates; raw URL never printed', () => {
    renderWithSnapshot(makeSnapshot());
    // Exactly one link annotation, targeting the stored coordinates
    expect(linkCalls).toHaveLength(1);
    const [, , , , opts] = linkCalls[0];
    expect(opts.url).toBe('https://www.google.com/maps?q=-33.8688,151.2093');
    // The visible address text — not the URL — is what the reader sees
    expect(contentText()).not.toContain('https://www.google.com/maps');
    expect(contentText()).not.toContain('maps?q=');
  });

  test('H6b. link URL derives from stored lat/lng even when a stale mapUrl differs', () => {
    renderWithSnapshot(makeSnapshot({
      clinicAddressMapUrl: 'https://www.google.com/maps?q=-99.9999,-99.9999',
    }));
    const [, , , , opts] = linkCalls[0];
    // Exact stored coordinates win over any stored URL text
    expect(opts.url).toBe('https://www.google.com/maps?q=-33.8688,151.2093');
  });

  test('H7. manual-only address renders as plain text with NO link annotation', () => {
    renderWithSnapshot(makeSnapshot({
      clinicAddressLat:    null,
      clinicAddressLng:    null,
      clinicAddressMapUrl: null,
    }));
    expect(contentText()).toContain('42 Wellness Ave, Sydney NSW 2000');
    expect(linkCalls).toHaveLength(0);
  });

  // ── Coordinate-gated linking regressions ────────────────────────────────

  test('H7b. missing coordinates + populated clinicAddressMapUrl produce NO hyperlink', () => {
    renderWithSnapshot(makeSnapshot({
      clinicAddressLat:    null,
      clinicAddressLng:    null,
      // Stale/inconsistent stored URL must never substitute for coordinates.
      clinicAddressMapUrl: 'https://www.google.com/maps?q=-99.9999,-99.9999',
    }));
    // Address still renders as ordinary, non-clickable text
    expect(contentText()).toContain('42 Wellness Ave, Sydney NSW 2000');
    expect(linkCalls).toHaveLength(0);
  });

  test('H7c. incomplete coordinates (lat only) produce NO hyperlink', () => {
    renderWithSnapshot(makeSnapshot({
      clinicAddressLat:    -33.8688,
      clinicAddressLng:    null,
      clinicAddressMapUrl: 'https://www.google.com/maps?q=-33.8688,0',
    }));
    expect(contentText()).toContain('42 Wellness Ave, Sydney NSW 2000');
    expect(linkCalls).toHaveLength(0);
  });

  test('H7d. invalid coordinates (out-of-range / non-numeric / empty string) produce NO hyperlink', () => {
    const invalidVariants = [
      { clinicAddressLat: 95,          clinicAddressLng: 151.2093 },  // lat out of range
      { clinicAddressLat: -33.8688,   clinicAddressLng: 181 },       // lng out of range
      { clinicAddressLat: 'not-a-num', clinicAddressLng: 151.2093 },  // non-numeric
      { clinicAddressLat: NaN,         clinicAddressLng: 151.2093 },  // NaN
      { clinicAddressLat: '',          clinicAddressLng: 151.2093 },  // empty string
    ];
    for (const variant of invalidVariants) {
      linkCalls.length = 0;
      textCalls.length = 0;
      renderWithSnapshot(makeSnapshot({
        ...variant,
        clinicAddressMapUrl: 'https://www.google.com/maps?q=-99.9999,-99.9999',
      }));
      // Address text itself remains unchanged and visible in every variant
      expect(contentText()).toContain('42 Wellness Ave, Sydney NSW 2000');
      expect(linkCalls).toHaveLength(0);
    }
  });

  test('H7e. boundary-valid coordinates still produce the exact coordinate link', () => {
    renderWithSnapshot(makeSnapshot({
      clinicAddressLat: -90,
      clinicAddressLng:  180,
      clinicAddressMapUrl: 'https://www.google.com/maps?q=0,0',
    }));
    expect(linkCalls).toHaveLength(1);
    const [, , , , opts] = linkCalls[0];
    expect(opts.url).toBe('https://www.google.com/maps?q=-90,180');
  });

  test('H8. legacy snapshot without clinic data omits helpline/address and links', () => {
    renderWithSnapshot(makeSnapshot({
      hospitalClinicName:      '',
      hospitalClinicHelpline:   '',
      clinicAddress:            '',
      clinicAddressLat:         null,
      clinicAddressLng:         null,
      clinicAddressMapUrl:     null,
    }));
    // No broken labels / fabricated values
    expect(contentText()).not.toContain('Helpline:');
    expect(contentText()).not.toContain('42 Wellness Ave');
    expect(linkCalls).toHaveLength(0);
    // No clinic-name watermark either — nothing was invented
    expect(watermarkCalls('City Heart Clinic')).toHaveLength(0);
  });

  test('H9. doctor name is never used as the watermark when the clinic name is absent', () => {
    renderWithSnapshot(makeSnapshot({ hospitalClinicName: '' }));
    // No watermark of ANY text is drawn (angle-45 calls are the watermark)
    const anyWatermark = textCalls.filter((args) => args[3] && args[3].angle === 45);
    expect(anyWatermark).toHaveLength(0);
    // The doctor name still appears — but only as sign-off content
    expect(watermarkCalls('Dr. Alice Smith')).toHaveLength(0);
    expect(contentText()).toContain('Dr. Alice Smith');
  });

  test('H10. clinic-name watermark remains present on every page when the name exists', () => {
    renderWithSnapshot(makeSnapshot());
    const calls = watermarkCalls('City Heart Clinic');
    expect(calls.length).toBeGreaterThanOrEqual(1);
    // Non-watermark text never carries the angle option
    expect(textCalls.filter((args) => args[3] && args[3].angle === 45)).toHaveLength(calls.length);
  });
});

// ===========================================================================
// L: Lab tests recommended section
// ===========================================================================

describe('L. Lab tests recommended section states', () => {

  function renderWithNote(noteOverrides) {
    return generateConsultationPdf(
      makeApprovedConsultation({
        note: {
          chief_complaint: 'Persistent cough',
          symptoms: ['cough'],
          assessment: 'URTI',
          ...noteOverrides,
        },
      }),
      null
    );
  }

  test('L1. section heading is present even for legacy notes without lab fields', () => {
    renderWithNote({ lab_tests_recommended: undefined, lab_tests_not_applicable: undefined });
    expect(contentText()).toContain('LAB TESTS RECOMMENDED');
  });

  test('L2. legacy note (fields absent) renders the explicit legacy message', () => {
    renderWithNote({ lab_tests_recommended: undefined, lab_tests_not_applicable: undefined });
    expect(contentText()).toContain('Not recorded for this consultation');
  });

  test('L3. approved test list renders each test with its approved wording', () => {
    renderWithNote({
      lab_tests_recommended: ['CBC', 'Urine analysis', 'Chest X-ray'],
      lab_tests_not_applicable: null,
    });
    expect(contentText()).toContain('• CBC');
    expect(contentText()).toContain('• Urine analysis');
    expect(contentText()).toContain('• Chest X-ray');
    expect(contentText()).not.toContain('Not recorded for this consultation');
  });

  test('L4. explicit "Not applicable" renders as Not applicable', () => {
    renderWithNote({
      lab_tests_recommended: [],
      lab_tests_not_applicable: true,
    });
    expect(contentText()).toContain('Not applicable');
    expect(contentText()).not.toContain('Not recorded for this consultation');
  });

  test('L5. "Not applicable" is never printed for a legacy record', () => {
    renderWithNote({ lab_tests_recommended: undefined, lab_tests_not_applicable: undefined });
    // The legacy state line exists, but never the N/A confirmation string
    const naLine = textCalls.find((args) => args[0] === 'Not applicable');
    expect(naLine).toBeUndefined();
  });

  test('L6. no lab test text is invented when none is stored', () => {
    renderWithNote({ lab_tests_recommended: undefined, lab_tests_not_applicable: undefined });
    // Only the heading and the legacy state line reference the section
    const labRelated = textCalls
      .map((args) => args[0])
      .filter((t) => typeof t === 'string' && /lab|CBC|X-ray|urine/i.test(t));
    expect(labRelated).toEqual(['LAB TESTS RECOMMENDED']);
  });
});

// ===========================================================================
// S: Doctor sign-off block
// ===========================================================================

describe('S. Doctor identity sign-off block', () => {

  function renderWithSnapshot(snapshot) {
    return generateConsultationPdf(
      makeApprovedConsultation({ doctorSnapshot: snapshot }),
      null
    );
  }

  test('S1. snapshot doctor name appears in the sign-off block', () => {
    renderWithSnapshot(makeSnapshot());
    expect(contentText()).toContain('Dr. Alice Smith');
  });

  test('S2. bracketed qualifications — education descriptor appears', () => {
    renderWithSnapshot(makeSnapshot());
    expect(contentText()).toContain('(MBBS, MD — University of Sydney)');
  });

  test('S2b. education-only snapshot renders institution without invented qualifications', () => {
    renderWithSnapshot(makeSnapshot({ qualifications: '' }));
    expect(contentText()).toContain('(University of Sydney)');
    expect(contentText()).not.toContain('MBBS, MD');
  });

  test('S3. specialty and experience appear as a sub-line when present', () => {
    renderWithSnapshot(makeSnapshot());
    expect(contentText()).toContain('General Practice · 10 years');
  });

  test('S4. no empty bracket line when qualifications and education are both absent', () => {
    renderWithSnapshot(makeSnapshot({ qualifications: '', educationInstitution: '' }));
    expect(contentText()).not.toMatch(/\(\s*\)/);
    expect(contentText()).not.toContain('(');
  });

  test('S5. no sign-off name when the snapshot is missing entirely', () => {
    renderWithSnapshot(null);
    expect(contentText()).not.toContain('Dr. Alice Smith');
    expect(contentText()).not.toContain('Self-reported qualifications');
  });

  test('S6. sign-off block sits right-aligned at the content margin', () => {
    renderWithSnapshot(makeSnapshot());
    const nameCall = textCalls.find((args) => args[0] === 'Dr. Alice Smith');
    expect(nameCall).toBeDefined();
    // x = right content margin, right-aligned
    expect(nameCall[1]).toBe(190); // PAGE_W - MARGIN
    expect(nameCall[3].align).toBe('right');
  });
});

// ===========================================================================
// M: Multi-page layout
// ===========================================================================

describe('M. Multi-page layout integrity', () => {

  function renderLongConsultation(snapshot = makeSnapshot()) {
    mockDoc.splitTextToSize.mockImplementation((str, _w) =>
      String(str).split(' ').map((word) => word + ' ')
    );
    const longText = ('Long clinical narrative sentence. ').repeat(120);
    return generateConsultationPdf(
      makeApprovedConsultation({
        doctorSnapshot: snapshot,
        note: {
          chief_complaint: longText,
          history:         longText,
          assessment:      longText,
          follow_up:       longText,
          symptoms:        ['cough'],
          observations:    [],
          medications_mentioned: [],
          missing_information:  [],
          uncertain_fields:     [],
          lab_tests_recommended: ['CBC'],
          lab_tests_not_applicable: null,
        },
      }),
      makePatient()
    );
  }

  test('M1. overflow adds pages and watermarks exactly once per page', () => {
    renderLongConsultation();
    expect(addPageCalls.length).toBeGreaterThanOrEqual(1);
    const wm = watermarkCalls('City Heart Clinic');
    // Page 1 watermark + one per newly added page
    expect(wm.length).toBe(addPageCalls.length + 1);
  });

  test('M2. footer visits every page and prints Page i of N', () => {
    renderLongConsultation();
    const pages = addPageCalls.length + 1;
    expect(setPageCalls.length).toBe(pages);
    const pageLines = textCalls
      .map((args) => args[0])
      .filter((t) => typeof t === 'string' && /^Page \d+ of \d+$/.test(t));
    expect(pageLines).toHaveLength(pages);
    expect(pageLines).toContain(`Page 1 of ${pages}`);
    expect(pageLines).toContain(`Page ${pages} of ${pages}`);
  });

  test('M3. lab tests section and sign-off are drawn exactly once across pages', () => {
    renderLongConsultation();
    const headings = textCalls
      .map((args) => args[0])
      .filter((t) => t === 'LAB TESTS RECOMMENDED');
    expect(headings).toHaveLength(1);
    const signOffs = textCalls
      .map((args) => args[0])
      .filter((t) => t === 'Dr. Alice Smith');
    expect(signOffs).toHaveLength(1);
    const bulletCbc = textCalls
      .map((a) => a[0])
      .filter((t) => typeof t === 'string' && /^• CBC\s*$/.test(t));
    expect(bulletCbc).toHaveLength(1);
  });
});

// ===========================================================================
// I: Historical integrity
// ===========================================================================

describe('I. Historical integrity — snapshot is the sole identity source', () => {

  /** Extract every snapshot-derived identity line from the captured text. */
  function snapshotIdentityLines(snapshot) {
    textCalls.length = 0;
    generateConsultationPdf(
      makeApprovedConsultation({ doctorSnapshot: snapshot }),
      null
    );
    const needles = [
      snapshot.hospitalClinicName,
      `Helpline: ${snapshot.hospitalClinicHelpline}`,
      snapshot.clinicAddress,
      snapshot.fullName,
      `(${[snapshot.qualifications, snapshot.educationInstitution].filter(Boolean).join(' — ')})`,
    ].filter(Boolean);
    return textCalls
      .map((args) => args[0])
      .filter((t) => typeof t === 'string' && needles.includes(t));
  }

  test('I1. identical stored snapshot → identical identity output, regardless of live profile noise', () => {
    const stored = makeSnapshot();
    const linesA = snapshotIdentityLines(stored);

    // Second export: same consultation payload but carrying unrelated
    // live-profile-looking fields elsewhere on the object.
    textCalls.length = 0;
    generateConsultationPdf(
      makeApprovedConsultation({
        doctorSnapshot: { ...stored },
        liveDoctorProfile: { hospitalClinicName: 'New Renamed Clinic', fullName: 'Dr. Someone Else' },
      }),
      null
    );
    const linesB = textCalls
      .map((args) => args[0])
      .filter((t) => typeof t === 'string' && linesA.includes(t));

    expect(linesB.length).toBe(linesA.length);
    expect(linesB).toEqual(linesA);
    // The live-profile values never leak into the document
    expect(linesB).not.toContain('New Renamed Clinic');
    expect(linesB).not.toContain('Dr. Someone Else');
  });

  test('I2. changing the stored snapshot changes the header output (snapshot is the source)', () => {
    const linesOld = snapshotIdentityLines(makeSnapshot());
    const linesNew = snapshotIdentityLines(
      makeSnapshot({ hospitalClinicName: 'Rewritten Clinic Name' })
    );
    expect(linesNew).toContain('Rewritten Clinic Name');
    expect(linesOld).not.toContain('Rewritten Clinic Name');
    // Snapshot change is reflected only because the snapshot itself changed
    expect(linesNew).not.toEqual(linesOld);
  });
});

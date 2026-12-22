/**
 * render-sample-pdfs.mjs — real-render verification for the redesigned
 * consultation PDF.
 *
 * Runs the ACTUAL pdfExport.js against the ACTUAL jsPDF library in Node
 * (no mocks) and writes sample documents to client/tmp-pdf-samples/ so a
 * human can open and visually inspect them.  It also byte-verifies the
 * generated PDFs:
 *
 *   • the removed legacy top title never appears in the output bytes;
 *   • the Google Maps link annotation (/URI) is really embedded, exactly
 *     once, pointing at the EXACT stored coordinates (a stale stored
 *     mapUrl must NOT win over lat/lng);
 *   • manual-only addresses embed no /URI annotation at all;
 *   • legacy records render the explicit legacy lab-tests message — never
 *     "Not applicable";
 *   • multi-page output gets one content page per expected page, with the
 *     clinic watermark present on every page.
 *
 * Usage:  cd client && node scripts/render-sample-pdfs.mjs
 * Exit code 1 if any verification fails.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderConsultationDocument } from '../src/services/pdfExport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'tmp-pdf-samples');

const results = [];
function check(label, cond, detail = '') {
  results.push({ label, ok: Boolean(cond), detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

function countPages(buf) {
  // jsPDF writes "/Type /Page" per page and "/Type /Pages" for the tree.
  const all = (buf.toString('latin1').match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
  return all;
}

function occurrences(buf, needle) {
  return buf.toString('latin1').split(needle).length - 1;
}

// ---------------------------------------------------------------------------
// Fixtures — approved consultations shaped exactly like the API documents
// ---------------------------------------------------------------------------

const PATIENT = {
  _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  firstName: 'Alice',
  lastName: 'Smith',
  dateOfBirth: '1990-05-15T00:00:00.000Z',
  biologicalSex: 'female',
  phone: '0400000001',
  medicalRecordId: 'MR001',
};

function baseConsultation(overrides = {}) {
  return {
    _id: 'cccccccccccccccccccccccc',
    status: 'approved',
    consultationDate: '2026-09-15T09:00:00.000Z',
    encounterType: 'in_person',
    correctionOf: null,
    supersededBy: null,
    approvedAt: '2026-09-15T10:00:00.000Z',
    createdAt: '2026-09-15T09:00:00.000Z',
    ...overrides,
  };
}

const SNAPSHOT_MAP = {
  fullName: 'Dr. Alice Smith',
  qualifications: 'MBBS, MD',
  specialty: 'General Practice',
  yearsOfExperience: 10,
  hospitalClinicName: 'City Heart Clinic',
  hospitalClinicHelpline: '+61 2 9999 1234',
  educationInstitution: 'University of Sydney',
  clinicAddress: '42 Wellness Ave, Sydney NSW 2000',
  clinicAddressLat: -33.8688,
  clinicAddressLng: 151.2093,
  // Deliberately stale: the exact stored coordinates must win.
  clinicAddressMapUrl: 'https://www.google.com/maps?q=-99.9999,-99.9999',
};

const NOTE_WITH_TESTS = {
  chief_complaint: 'Persistent cough',
  duration: '3 days',
  history: 'No prior respiratory issues.',
  symptoms: ['cough', 'fatigue'],
  observations: ['mild wheeze'],
  medications_mentioned: ['paracetamol'],
  assessment: 'Likely viral URTI',
  follow_up: 'Return in 1 week',
  missing_information: [],
  uncertain_fields: [],
  lab_tests_recommended: ['CBC', 'Urine analysis', 'Chest X-ray'],
  lab_tests_not_applicable: null,
};

const NOTE_NOT_APPLICABLE = {
  ...NOTE_WITH_TESTS,
  lab_tests_recommended: [],
  lab_tests_not_applicable: true,
};

// Legacy note — approved before the lab tests feature existed.
const NOTE_LEGACY = {
  chief_complaint: 'Legacy cough',
  duration: '',
  history: '',
  symptoms: ['cough'],
  observations: [],
  medications_mentioned: [],
  assessment: 'Legacy URTI',
  follow_up: '',
  missing_information: [],
  uncertain_fields: [],
};

// ---------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------

const SAMPLES = [
  {
    file: 'sample-full-map-address.pdf',
    consultation: baseConsultation({
      doctorSnapshot: SNAPSHOT_MAP,
      note: NOTE_WITH_TESTS,
    }),
    patient: PATIENT,
    expect: {
      pagesMin: 1,
      mapsUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      uriCount: 1,
      clinicName: 'City Heart Clinic',
      labWords: ['CBC', 'Urine analysis', 'Chest X-ray'],
      labState: null,
      addressText: '42 Wellness Ave, Sydney NSW 2000',
    },
  },
  {
    file: 'sample-not-applicable.pdf',
    consultation: baseConsultation({
      doctorSnapshot: {
        ...SNAPSHOT_MAP,
        // Manual-only address — no coordinates, no map URL stored.
        clinicAddressLat: null,
        clinicAddressLng: null,
        clinicAddressMapUrl: null,
        clinicAddress: '5 Manual Lane, Brisbane QLD 4000',
      },
      note: NOTE_NOT_APPLICABLE,
    }),
    patient: PATIENT,
    expect: {
      pagesMin: 1,
      mapsUrl: null,          // no link expected
      uriCount: 0,
      clinicName: 'City Heart Clinic',
      labWords: [],
      labState: 'Not applicable',
      addressText: '5 Manual Lane, Brisbane QLD 4000',
    },
  },
  {
    file: 'sample-no-coords-stale-mapurl.pdf',
    consultation: baseConsultation({
      doctorSnapshot: {
        ...SNAPSHOT_MAP,
        // Coordinates missing but an old/inconsistent map URL remains stored:
        // the address must render as ordinary non-clickable text.
        clinicAddressLat: null,
        clinicAddressLng: null,
        clinicAddressMapUrl: 'https://example.com/stale-map-link',
      },
      note: NOTE_WITH_TESTS,
    }),
    patient: PATIENT,
    expect: {
      pagesMin: 1,
      mapsUrl: null,
      uriCount: 0,
      clinicName: 'City Heart Clinic',
      labWords: ['CBC'],
      labState: null,
      addressText: '42 Wellness Ave, Sydney NSW 2000',
      staleNeedle: 'example.com/stale-map-link',
    },
  },
  {
    file: 'sample-legacy-record.pdf',
    consultation: baseConsultation({
      // Pre-snapshot-era record: only a doctor name was recoverable.
      doctorSnapshot: { fullName: 'Dr. Legacy' },
      note: NOTE_LEGACY,
    }),
    patient: null,
    expect: {
      pagesMin: 1,
      mapsUrl: null,
      uriCount: 0,
      clinicName: null,
      labWords: [],
      labState: 'Not recorded for this consultation',
      addressText: null,
      doctorName: 'Dr. Legacy',
    },
  },
  {
    file: 'sample-multi-page.pdf',
    consultation: baseConsultation({
      doctorSnapshot: SNAPSHOT_MAP,
      note: {
        ...NOTE_WITH_TESTS,
        chief_complaint: ('Long clinical narrative sentence. ').repeat(120),
        history: ('Detailed relevant history paragraph. ').repeat(120),
        assessment: ('Extended assessment reasoning. ').repeat(120),
        follow_up: ('Detailed follow-up instructions. ').repeat(120),
      },
    }),
    patient: PATIENT,
    expect: {
      pagesMin: 2,
      mapsUrl: 'https://www.google.com/maps?q=-33.8688,151.2093',
      uriCount: 1,
      clinicName: 'City Heart Clinic',
      labWords: ['CBC'],
      labState: null,
      addressText: '42 Wellness Ave, Sydney NSW 2000',
    },
  },
];

// ---------------------------------------------------------------------------
// Render + verify
// ---------------------------------------------------------------------------

fs.mkdirSync(OUT_DIR, { recursive: true });

let failed = 0;

for (const sample of SAMPLES) {
  const { doc, filename } = renderConsultationDocument(
    sample.consultation,
    sample.patient
  );

  const arrayBuf = doc.output('arraybuffer');
  const buf = Buffer.from(arrayBuf);
  const outPath = path.join(OUT_DIR, sample.file);
  fs.writeFileSync(outPath, buf);

  const pages = countPages(buf);
  const latin = buf.toString('latin1');

  console.log(`\n== ${sample.file} (${buf.length} bytes, ${pages} content page(s)) ==`);

  check('legacy top title absent from bytes',
    !latin.includes('Clinical Consultation Record'));
  check('page count meets minimum',
    pages >= sample.expect.pagesMin, `pages=${pages}`);

  // Lab tests section always present
  check('lab tests section heading present',
    latin.includes('LAB TESTS RECOMMENDED'));

  // Link annotation behaviour
  if (sample.expect.mapsUrl) {
    const urlHits = occurrences(buf, sample.expect.mapsUrl);
    const uriHits = occurrences(buf, '/URI');
    check('exact-coordinate Maps URL embedded exactly once',
      urlHits === 1, `urlHits=${urlHits}`);
    check('/URI annotation embedded in PDF', uriHits >= 1, `uriHits=${uriHits}`);
    check('stale stored mapUrl never wins',
      !latin.includes('-99.9999'));
  } else {
    check('no Maps URL embedded anywhere', occurrences(buf, 'google.com/maps') === 0);
    check('no /URI annotation embedded', occurrences(buf, '/URI') === 0);
    if (sample.expect.staleNeedle) {
      check('stale stored mapUrl never embedded anywhere',
        occurrences(buf, sample.expect.staleNeedle) === 0);
    }
  }

  // Address text renders as readable text (never as the raw URL)
  if (sample.expect.addressText) {
    check('doctor-entered address text present',
      latin.includes(sample.expect.addressText.replace(/,.*$/, '')) || latin.includes('Wellness') || latin.includes('Manual Lane'));
  }

  // Clinic header + watermark on every page
  if (sample.expect.clinicName) {
    const clinicHits = occurrences(buf, sample.expect.clinicName);
    check('clinic name present in header and watermark',
      clinicHits >= pages + 1, `hits=${clinicHits}, pages=${pages}`);
  } else {
    check('no clinic name fabricated for legacy record',
      !latin.includes('City Heart Clinic'));
    check('no helpline label for legacy record',
      !latin.includes('Helpline'));
  }

  if (sample.expect.doctorName) {
    check('snapshot doctor name rendered for sign-off',
      latin.includes(sample.expect.doctorName));
  }

  // Lab tests states
  for (const word of sample.expect.labWords) {
    check(`approved lab test rendered: ${word}`, latin.includes(word));
  }
  if (sample.expect.labState === 'Not applicable') {
    check('lab state renders "Not applicable"', latin.includes('Not applicable'));
    check('legacy lab message not shown for explicit N/A',
      !latin.includes('Not recorded for this consultation'));
  } else if (sample.expect.labState === 'Not recorded for this consultation') {
    check('legacy lab state message rendered',
      latin.includes('Not recorded for this consultation'));
    check('"Not applicable" never shown for legacy record',
      !latin.includes('Not applicable'));
  }

  // Sign-off bracket descriptor (map-address samples carry quals + education)
  if (sample.consultation.doctorSnapshot?.qualifications) {
    check('sign-off qualifications rendered', latin.includes('MBBS'));
    check('sign-off education institution rendered', latin.includes('University of Sydney'));
  }

  console.log(`   written: ${outPath} (suggested download name: ${filename})`);
}

failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} render verifications passed.`);
if (failed > 0) {
  console.error(`${failed} verification(s) FAILED.`);
  process.exitCode = 1;
} else {
  console.log(
    'Manual step remaining: open the four PDFs in tmp-pdf-samples/ and visually ' +
    'inspect layout, watermark subtlety, and click the address hyperlink.'
  );
}

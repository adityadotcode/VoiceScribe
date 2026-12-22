/**
 * pdfExport.js — professional clinical document redesign
 *
 * Client-side PDF generation for a single approved consultation.
 * Uses jsPDF (v2.x) directly — no React rendering, no server round-trip.
 *
 * Document design
 * ──────────────
 *   Page 1..N, A4 portrait, generous margins.
 *
 *   • Watermark — the clinic/hospital name from the consultation's
 *     approval-time doctorSnapshot, drawn in very light grey behind the
 *     content on EVERY page (page 1 at creation; each subsequent page the
 *     moment it is added, so all content overlays the watermark).  If the
 *     snapshot has no clinic name the doctor's snapshot name is used; if
 *     neither exists no watermark is drawn — nothing is invented and the
 *     doctor's live profile is never consulted.
 *
 *   • Clinic header — hospital/clinic name as the document heading,
 *     followed by helpline and address.  The address is rendered exactly as
 *     the doctor saved it.  When the snapshot carries VALID map coordinates
 *     (both finite and within their ranges) the address block is wrapped in
 *     a genuine PDF link annotation (doc.link) whose URL is generated
 *     directly from those exact stored coordinates — never a generic name
 *     search and never a stored clinicAddressMapUrl fallback.  The raw URL
 *     is never printed.  Addresses without valid coordinates — manual
 *     entry, or a stale/inconsistent stored map URL — render as plain text
 *     with no link.
 *
 *   • Patient / Consultation / Clinical Note — unchanged content and
 *     wording; only the layout was redesigned.
 *
 *   • Lab tests recommended — dedicated section rendered on every export:
 *       - list of doctor-approved tests (approved wording preserved)
 *       - "Not applicable" when the doctor explicitly selected N/A
 *       - "Not recorded for this consultation" for legacy records that
 *         predate the field (never mislabelled as N/A).
 *
 *   • Doctor sign-off — right-aligned block near the end of the final page
 *     containing the snapshot name, a bracketed qualifications/education
 *     descriptor, and an optional specialty/experience line, plus the
 *     self-reported-credentials disclaimer.
 *
 *   • Footer — per-page small-print disclaimer and "Page i of N".
 *
 * Data integrity
 * ──────────────
 *   All clinic/doctor identity comes from consultation.doctorSnapshot —
 *   the approval-time snapshot.  The doctor's current profile is never
 *   read here, so profile edits cannot retroactively alter old PDFs.
 *   Missing legacy values are omitted gracefully — never fabricated.
 *
 * Public API:
 *   generateConsultationPdf(consultation, patient?) → saves file, returns filename
 *   renderConsultationDocument(consultation, patient?) → { doc, filename } (no save)
 */

import { jsPDF } from 'jspdf';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PAGE_W    = 210;   // A4 mm
const PAGE_H    = 297;
const MARGIN    = 20;    // left/right/top/bottom margin
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_Y  = PAGE_H - MARGIN + 4;

const FONT_CLINIC    = 19;  // clinic header name
const FONT_HEADING   = 11;
const FONT_BODY      = 10;
const FONT_SMALL     = 8;

const COLOR_HEADING   = [30, 30, 30];   // near-black
const COLOR_BODY      = [50, 50, 50];
const COLOR_MUTED     = [110, 110, 110];
const COLOR_RULE      = [200, 200, 200]; // light-grey divider
const COLOR_LINK      = [22, 72, 140];   // professional deep blue
const COLOR_WATERMARK = [236, 240, 245]; // light enough to never fight content

const WATERMARK_ANGLE = 45;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('en-AU', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
  } catch {
    return iso;
  }
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-AU', {
      dateStyle: 'medium', timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

const ENCOUNTER_LABELS = {
  in_person:    'In person',
  telemedicine: 'Telemedicine',
  upload:       'File upload',
};

/**
 * Google Maps destination — derived ONLY from valid stored coordinates.
 *
 * The address becomes clickable exclusively when BOTH clinicAddressLat and
 * clinicAddressLng are present and parse to finite numbers within their
 * allowed ranges (lat −90..90, lng −180..180).  The URL is generated
 * directly from those coordinates.
 *
 * clinicAddressMapUrl is NEVER used as a fallback: a snapshot with missing
 * coordinates but a leftover/inconsistent stored map URL renders the
 * address as ordinary, non-clickable text.  Manual-only addresses behave
 * identically.
 */
function validCoordinate(raw, min, max) {
  if (raw === null || raw === undefined || raw === '') return false;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max;
}

function buildMapUrl(snapshot) {
  const latRaw = snapshot?.clinicAddressLat;
  const lngRaw = snapshot?.clinicAddressLng;
  if (!validCoordinate(latRaw, -90, 90))   return null;
  if (!validCoordinate(lngRaw, -180, 180)) return null;
  return `https://www.google.com/maps?q=${Number(latRaw)},${Number(lngRaw)}`;
}

// ---------------------------------------------------------------------------
// Watermark
// ---------------------------------------------------------------------------

/**
 * Draws the clinic watermark in very light grey, rotated, roughly centred.
 * MUST be called BEFORE any content is written to the page so that all
 * clinical text overlays it.
 */
function drawWatermark(doc, text) {
  if (!text) return;
  const len = text.length;
  const size = len > 80 ? 22 : len > 40 ? 32 : 44;
  doc.setFontSize(size);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLOR_WATERMARK);
  doc.text(text, PAGE_W / 2, PAGE_H / 2 + 30, {
    align: 'center',
    angle: WATERMARK_ANGLE,
  });
}

/**
 * Watermark text source: the snapshot clinic/hospital name ONLY.
 *
 * Audit correction: the earlier implementation fell back to the snapshot
 * doctor name when no clinic name existed.  The watermark requirement is
 * specifically the clinic/hospital name — substituting the doctor's name
 * would mislabel the document's institutional branding.  Legacy snapshots
 * without a clinic name therefore produce NO watermark at all (nothing is
 * invented, and the doctor's live profile is never consulted).
 */
function resolveWatermarkText(snapshot) {
  if (!snapshot) return null;
  if (snapshot.hospitalClinicName && String(snapshot.hospitalClinicName).trim()) {
    return snapshot.hospitalClinicName;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

/**
 * Stateful cursor tracking the current Y position.
 * Page overflows call addPage() and immediately watermark the NEW page so
 * the watermark always sits behind that page's content.
 */
function makeCursor(doc, watermarkText) {
  let y = MARGIN;

  function newPage() {
    doc.addPage();
    drawWatermark(doc, watermarkText);
    y = MARGIN;
  }

  function ensureSpace(needed = 10) {
    if (y + needed > PAGE_H - MARGIN) {
      newPage();
    }
  }

  function getY() { return y; }
  function setY(v) { y = v; }
  function advance(delta) { y += delta; }

  return { ensureSpace, getY, setY, advance };
}

/** Wraps text into lines that fit within maxWidth mm. */
function wrapText(doc, text, maxWidth, fontSize) {
  doc.setFontSize(fontSize);
  return doc.splitTextToSize(String(text), maxWidth);
}

/** Rough rendered-width estimate (mm) for a single-line string. */
function estimateTextWidth(text, fontSize) {
  return Math.min(CONTENT_W, text.length * fontSize * 0.19);
}

// ---------------------------------------------------------------------------
// Drawing primitives
// ---------------------------------------------------------------------------

function drawRule(doc, cursor, color = COLOR_RULE) {
  cursor.ensureSpace(6);
  const y = cursor.getY();
  doc.setDrawColor(...color);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, y, PAGE_W - MARGIN, y);
  cursor.advance(4);
}

function drawSectionHeading(doc, cursor, title) {
  cursor.ensureSpace(14);
  doc.setFontSize(FONT_HEADING);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLOR_HEADING);
  doc.text(title.toUpperCase(), MARGIN, cursor.getY());
  cursor.advance(2);
  drawRule(doc, cursor);
}

function drawLabelValue(doc, cursor, label, value) {
  if (!value && value !== 0) return;
  const text = String(value);
  const lines = wrapText(doc, text, CONTENT_W - 38, FONT_BODY);
  const lineH = 5;
  cursor.ensureSpace(lineH * lines.length + 2);

  doc.setFontSize(FONT_SMALL);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLOR_MUTED);
  doc.text(label, MARGIN, cursor.getY());

  doc.setFontSize(FONT_BODY);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...COLOR_BODY);
  lines.forEach((line, i) => {
    if (i > 0) cursor.ensureSpace(lineH);
    doc.text(line, MARGIN + 38, cursor.getY());
    if (i < lines.length - 1) cursor.advance(lineH);
  });
  cursor.advance(lineH + 1);
}

function drawPillRow(doc, cursor, label, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  drawLabelValue(doc, cursor, label, items.join(', '));
}

function drawBodyText(doc, cursor, text) {
  if (!text) return;
  const lines = wrapText(doc, text, CONTENT_W, FONT_BODY);
  const lineH = 5;
  lines.forEach((line) => {
    cursor.ensureSpace(lineH);
    doc.setFontSize(FONT_BODY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLOR_BODY);
    doc.text(line, MARGIN, cursor.getY());
    cursor.advance(lineH);
  });
}

// ---------------------------------------------------------------------------
// Clinic / hospital header — approval-time snapshot only
// ---------------------------------------------------------------------------
/**
 * Renders the document heading block:
 *
 *   <Hospital/clinic name>          (large, bold)
 *   Helpline: <number>              (omitted when absent)
 *   <address text>                  (clickable when map coords exist)
 *   ────────────────────────────
 *
 * Nothing is invented: each line is drawn only when the snapshot value
 * exists.  Legacy snapshots without clinic data produce a minimal header.
 */
function drawClinicHeader(doc, cursor, snapshot) {
  cursor.ensureSpace(24);

  // ── Clinic / hospital name — the document heading ──────────────────────
  if (snapshot?.hospitalClinicName) {
    doc.setFontSize(FONT_CLINIC);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...COLOR_HEADING);
    doc.text(snapshot.hospitalClinicName, MARGIN, cursor.getY());
    cursor.advance(8);
  }

  // ── Helpline ─────────────────────────────────────────────────────────────
  if (snapshot?.hospitalClinicHelpline) {
    doc.setFontSize(FONT_BODY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLOR_MUTED);
    doc.text(`Helpline: ${snapshot.hospitalClinicHelpline}`, MARGIN, cursor.getY());
    cursor.advance(5);
  }

  // ── Address — clickable iff the doctor selected a map location ─────────
  const addressText = typeof snapshot?.clinicAddress === 'string' ? snapshot.clinicAddress.trim() : '';
  if (addressText) {
    const mapUrl = buildMapUrl(snapshot);
    if (mapUrl) {
      drawClickableAddress(doc, cursor, addressText, mapUrl);
    } else {
      // Manual-only address: ordinary text, never an approximate link.
      const lines = wrapText(doc, addressText, CONTENT_W, FONT_BODY);
      const lineH = 5;
      lines.forEach((line) => {
        cursor.ensureSpace(lineH);
        doc.setFontSize(FONT_BODY);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...COLOR_BODY);
        doc.text(line, MARGIN, cursor.getY());
        cursor.advance(lineH);
      });
    }
    cursor.advance(1);
  }

  drawRule(doc, cursor, [180, 190, 205]);
}

/**
 * Renders the map-selected address as link-styled text and embeds a real
 * PDF link annotation over the whole address block.  The URL targets the
 * exact stored coordinates.  The raw URL is never drawn.
 */
function drawClickableAddress(doc, cursor, addressText, mapUrl) {
  const lines = wrapText(doc, addressText, CONTENT_W, FONT_BODY);
  const lineH = 5;
  const blockTop = cursor.getY() - 4;
  const blockH = lineH * lines.length + 3;
  let maxLen = 0;
  lines.forEach((l) => { if (l.length > maxLen) maxLen = l.length; });
  const blockW = estimateTextWidth(' '.repeat(maxLen), FONT_BODY);

  lines.forEach((line) => {
    cursor.ensureSpace(lineH);
    doc.setFontSize(FONT_BODY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLOR_LINK);
    doc.text(line, MARGIN, cursor.getY());
    cursor.advance(lineH);
  });

  // Underline the first line to signal the hyperlink visually.
  doc.setDrawColor(...COLOR_LINK);
  doc.setLineWidth(0.2);
  doc.line(
    MARGIN,
    cursor.getY() - lineH + 1.6,
    MARGIN + estimateTextWidth(lines[0], FONT_BODY),
    cursor.getY() - lineH + 1.6,
  );

  // Genuine PDF link annotation covering the address block.
  doc.link(MARGIN, blockTop, blockW, blockH, { url: mapUrl });
}

// ---------------------------------------------------------------------------
// Lab tests recommended — always rendered, three explicit states
// ---------------------------------------------------------------------------
/**
 * States (checked strictly against the saved note):
 *   1. lab_tests_not_applicable === true        → "Not applicable"
 *   2. lab_tests_recommended non-empty array     → the approved test list
 *   3. fields absent (legacy record)             → "Not recorded for this consultation"
 *
 * An empty array without the N/A flag cannot occur on an approved record
 * (the approval gate rejects it); it is still treated as the legacy state
 * so nothing false is ever printed.
 */
function drawLabTestsSection(doc, cursor, note) {
  drawSectionHeading(doc, cursor, 'Lab tests recommended');

  const tests = note?.lab_tests_recommended;
  const notApplicable = note?.lab_tests_not_applicable === true;
  const legacy =
    !Array.isArray(tests) && note?.lab_tests_not_applicable === undefined;

  if (notApplicable) {
    drawLabValueLine(doc, cursor, 'Not applicable');
    return;
  }

  if (Array.isArray(tests) && tests.length > 0) {
    // Approved wording preserved — one entry per rendered line.
    tests.filter(Boolean).forEach((test) => {
      const lines = wrapText(doc, String(test), CONTENT_W - 8, FONT_BODY);
      lines.forEach((line) => {
        cursor.ensureSpace(6);
        doc.setFontSize(FONT_BODY);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...COLOR_BODY);
        doc.text(`• ${line}`, MARGIN + 4, cursor.getY());
        cursor.advance(6);
      });
    });
    cursor.advance(1);
    return;
  }

  // Legacy record (fields missing) — never mislabelled as "Not applicable".
  drawLabValueLine(doc, cursor, 'Not recorded for this consultation');
}

function drawLabValueLine(doc, cursor, text) {
  cursor.ensureSpace(7);
  doc.setFontSize(FONT_BODY);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(...COLOR_BODY);
  doc.text(text, MARGIN, cursor.getY());
  cursor.advance(7);
}

// ---------------------------------------------------------------------------
// Doctor identity sign-off — approval-time snapshot only
// ---------------------------------------------------------------------------
/**
 * Right-aligned block near the end of the final page:
 *
 *                  Dr. Alice Smith
 *        (MBBS, MD — University of Sydney)
 *              General Practice · 10 years
 *        <self-reported credentials disclaimer>
 *
 * Right edge aligns with the content margin (never the extreme page edge).
 * The block is drawn ONCE, after all content — never per page.  A snapshot
 * without a name omits the block entirely (legacy pre-snapshot records).
 */
function drawDoctorSignOff(doc, cursor, snapshot) {
  if (!snapshot?.fullName) return;

  const bracketParts = [];
  if (snapshot.qualifications) bracketParts.push(snapshot.qualifications);
  if (snapshot.educationInstitution) bracketParts.push(snapshot.educationInstitution);
  const subParts = [];
  if (snapshot.specialty) subParts.push(snapshot.specialty);
  if (snapshot.yearsOfExperience != null) subParts.push(`${snapshot.yearsOfExperience} years`);

  const lineCount = 2 + (bracketParts.length ? 0 : 0) + (subParts.length ? 1 : 0) + 1;
  cursor.ensureSpace(8 * (lineCount + 1) + 6);

  const rightX = PAGE_W - MARGIN; // aligned with content margin

  // Name
  doc.setFontSize(FONT_HEADING);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...COLOR_HEADING);
  doc.text(snapshot.fullName, rightX, cursor.getY(), { align: 'right' });
  cursor.advance(6);

  // (Qualifications — Education institution)
  if (bracketParts.length > 0) {
    doc.setFontSize(FONT_SMALL);
    doc.setFont('helvetica', 'italic');
    doc.setTextColor(...COLOR_MUTED);
    doc.text(`(${bracketParts.join(' — ')})`, rightX, cursor.getY(), { align: 'right' });
    cursor.advance(5);
  }

  // Specialty · experience (when present)
  if (subParts.length > 0) {
    doc.setFontSize(FONT_SMALL);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLOR_MUTED);
    doc.text(subParts.join(' · '), rightX, cursor.getY(), { align: 'right' });
    cursor.advance(5);
  }

  // Disclaimer — snapshot-derived identity is self-reported, unverified
  doc.setFontSize(FONT_SMALL);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(...COLOR_MUTED);
  doc.text(
    'Doctor details as recorded at the time of approval. Self-reported qualifications are not independently verified.',
    rightX,
    cursor.getY(),
    { align: 'right', maxWidth: CONTENT_W },
  );
  cursor.advance(5);
}

// ---------------------------------------------------------------------------
// Patient / consultation / clinical note — unchanged content
// ---------------------------------------------------------------------------

function drawPatientSection(doc, cursor, patient) {
  if (!patient) return;
  drawSectionHeading(doc, cursor, 'Patient');
  const fullName = [patient.firstName, patient.lastName].filter(Boolean).join(' ');
  if (fullName) drawLabelValue(doc, cursor, 'Name', fullName);
  if (patient.medicalRecordId) drawLabelValue(doc, cursor, 'Medical record ID', patient.medicalRecordId);
  if (patient.dateOfBirth)     drawLabelValue(doc, cursor, 'Date of birth', fmtDate(patient.dateOfBirth));
  if (patient.biologicalSex)   drawLabelValue(doc, cursor, 'Biological sex', patient.biologicalSex);
  if (patient.phone)           drawLabelValue(doc, cursor, 'Phone', patient.phone);
  cursor.advance(2);
}

function drawConsultationSection(doc, cursor, consultation) {
  drawSectionHeading(doc, cursor, 'Consultation');

  const consultDate = consultation.consultationDate ?? consultation.createdAt;
  if (consultDate) drawLabelValue(doc, cursor, 'Consultation date', fmtDate(consultDate));

  const encounterLabel = ENCOUNTER_LABELS[consultation.encounterType] ?? consultation.encounterType;
  if (encounterLabel) drawLabelValue(doc, cursor, 'Encounter type', encounterLabel);

  drawLabelValue(doc, cursor, 'Status', 'Approved');

  if (consultation.approvedAt) {
    drawLabelValue(doc, cursor, 'Approved at', fmtDateTime(consultation.approvedAt));
  }

  cursor.advance(2);
}

function drawCorrectionNotice(doc, cursor, consultation) {
  if (!consultation.correctionOf) return;
  cursor.ensureSpace(8);
  doc.setFontSize(FONT_SMALL);
  doc.setFont('helvetica', 'italic');
  doc.setTextColor(180, 100, 0); // amber
  doc.text(
    'This document represents an approved correction of an earlier consultation.',
    MARGIN,
    cursor.getY(),
  );
  cursor.advance(6);
}

function drawClinicalNote(doc, cursor, note) {
  if (!note) return;

  drawSectionHeading(doc, cursor, 'Clinical Note');

  if (note.chief_complaint) drawLabelValue(doc, cursor, 'Chief complaint', note.chief_complaint);
  if (note.duration)        drawLabelValue(doc, cursor, 'Duration / onset', note.duration);
  if (note.history)         drawLabelValue(doc, cursor, 'History', note.history);

  drawPillRow(doc, cursor, 'Symptoms',              note.symptoms);
  drawPillRow(doc, cursor, 'Observations',          note.observations);
  drawPillRow(doc, cursor, 'Medications mentioned', note.medications_mentioned);

  if (note.assessment) drawLabelValue(doc, cursor, 'Assessment', note.assessment);
  if (note.follow_up)  drawLabelValue(doc, cursor, 'Follow-up', note.follow_up);

  drawPillRow(doc, cursor, 'Missing information', note.missing_information);
  drawPillRow(doc, cursor, 'Uncertain fields',   note.uncertain_fields);

  // V1 compatibility — transcript-extracted patient info
  const p = note.patient;
  if (p?.name || p?.age || p?.sex) {
    cursor.advance(2);
    drawSectionHeading(doc, cursor, 'Noted Patient Info (from transcript)');
    if (p.name) drawLabelValue(doc, cursor, 'Name', p.name);
    if (p.age)  drawLabelValue(doc, cursor, 'Age',  String(p.age));
    if (p.sex)  drawLabelValue(doc, cursor, 'Sex',  p.sex);
  }
}

function drawFooter(doc) {
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(FONT_SMALL);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...COLOR_MUTED);

    const disclaimer =
      'This document was generated by VoiceScribe and represents the approved clinical ' +
      'documentation as recorded. It is not a substitute for professional clinical judgment.';
    const disclaimerLines = wrapText(doc, disclaimer, CONTENT_W, FONT_SMALL);

    doc.text(disclaimerLines[0] ?? '', MARGIN, FOOTER_Y);
    doc.text(`Page ${i} of ${totalPages}`, PAGE_W - MARGIN, FOOTER_Y, { align: 'right' });
  }
}

// ---------------------------------------------------------------------------
// Safe filename
// ---------------------------------------------------------------------------
function buildFilename(consultation) {
  const dateStr = consultation.consultationDate ?? consultation.createdAt;
  let datePart = 'consultation';
  if (dateStr) {
    try {
      datePart = new Date(dateStr)
        .toISOString()
        .slice(0, 10); // YYYY-MM-DD
    } catch { /* keep default */ }
  }
  const correctionSuffix = consultation.correctionOf ? '-correction' : '';
  return `consultation-${datePart}${correctionSuffix}.pdf`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Renders the full document without saving.  Exposed so scripts and tests
 * can inspect the jsPDF instance (page counts, embedded link annotations,
 * byte-level output) without triggering a browser download.
 */
export function renderConsultationDocument(consultation, patient = null) {
  if (!consultation) throw new Error('consultation is required');
  if (consultation.status !== 'approved') {
    throw new Error('Only approved consultations can be exported as PDF.');
  }

  const snapshot      = consultation.doctorSnapshot ?? null;
  const watermarkText = resolveWatermarkText(snapshot);

  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

  // Watermark page 1 BEFORE any content so it stays behind everything.
  drawWatermark(doc, watermarkText);

  const cursor = makeCursor(doc, watermarkText);

  // Document begins with the clinic/hospital header — no application title.
  drawClinicHeader(doc, cursor, snapshot);
  drawCorrectionNotice(doc, cursor, consultation);
  drawPatientSection(doc, cursor, patient);
  drawConsultationSection(doc, cursor, consultation);
  drawClinicalNote(doc, cursor, consultation.note);

  // Lab tests section — always rendered, immediately after the clinical note.
  drawLabTestsSection(doc, cursor, consultation.note);

  // Doctor identity sign-off — once, at the end of the content flow.
  drawDoctorSignOff(doc, cursor, snapshot);

  drawFooter(doc);

  return { doc, filename: buildFilename(consultation) };
}

/**
 * Generate and save (download) a PDF for a single approved consultation.
 *
 * @param {object}      consultation  Full consultation doc from GET /api/consultations/:id
 * @param {object|null} patient       Patient doc from GET /api/patients/:id (optional)
 * @returns {string}                  The filename used for the saved file
 */
export function generateConsultationPdf(consultation, patient = null) {
  const { doc, filename } = renderConsultationDocument(consultation, patient);
  doc.save(filename);
  return filename;
}

// Exported for testing without triggering a save
export {
  buildFilename,
  drawClinicalNote,
  drawLabTestsSection,
  drawDoctorSignOff,
  drawClinicHeader,
};

const mongoose = require('mongoose');

const PatientSchema = new mongoose.Schema(
  {
    name: { type: String, default: '' },
    age:  { type: Number, default: null },
    sex:  { type: String, default: '' },
  },
  { _id: false }
);

const NoteSchema = new mongoose.Schema(
  {
    patient:               { type: PatientSchema, default: () => ({}) },
    chief_complaint:       { type: String, default: '' },
    symptoms:              { type: [String], default: [] },
    duration:              { type: String, default: '' },
    history:               { type: String, default: '' },
    observations:          { type: [String], default: [] },
    assessment:            { type: String, default: '' },
    medications_mentioned: { type: [String], default: [] },
    follow_up:             { type: String, default: '' },
    missing_information:   { type: [String], default: [] },
    uncertain_fields:      { type: [String], default: [] },

    // ── Lab tests recommended ─────────────────────────────────────────────
    //
    // Represents the doctor's final, explicit decision about lab tests for
    // this consultation.  Exactly one of the two states below is active on
    // an approved consultation:
    //
    //   lab_tests_recommended   — non-empty array: specific tests ordered
    //   lab_tests_not_applicable — true: doctor confirmed no tests applicable
    //
    // A null/undefined lab_tests_not_applicable with an empty
    // lab_tests_recommended means the doctor has NOT yet resolved this
    // section — approval is blocked in this unresolved state.
    //
    // Backward compatibility: existing consultations without these fields
    // have both defaulting to their schema defaults ([] and null).  They
    // are treated as "unresolved" but approval is NOT retroactively blocked
    // because the validation gate only fires during the approval transition,
    // not on existing approved documents.
    //
    // AI extraction seeds lab_tests_recommended only when the doctor
    // explicitly orders or recommends a test in the transcript.  The model
    // never infers tests from symptoms or history.
    lab_tests_recommended: {
      type:    [String],
      default: [],
    },

    // Set to true only when the doctor explicitly selects "Not applicable"
    // in the review UI.  Null (the default) means the section has not been
    // resolved.  False is not used — null and false are treated identically
    // by the backend as "unresolved".
    lab_tests_not_applicable: {
      type:    Boolean,
      default: null,
    },
  },
  { _id: false }
);

// ---------------------------------------------------------------------------
// DoctorSnapshotSchema — Milestone 2
//
// An immutable snapshot of the doctor's professional profile captured at the
// moment a consultation is approved.  Stored inline on the consultation —
// NOT a reference to the doctor's current editable profile.
//
// Rationale: if the doctor later updates their profile (new hospital, new
// specialty, additional qualifications), previously approved consultations
// and their generated PDFs must not change.  The snapshot preserves the
// professional identity exactly as it was at the time of approval.
//
// Older consultations approved before this feature have no doctorSnapshot.
// They render without crashing — the snapshot section is simply omitted
// in the patient portal and PDF.  Historical profile details are never
// fabricated or back-filled.
// ---------------------------------------------------------------------------
const DoctorSnapshotSchema = new mongoose.Schema(
  {
    // Doctor's full name at time of approval
    fullName: {
      type:    String,
      default: '',
    },

    qualifications: {
      type:    String,
      default: '',
    },

    specialty: {
      type:    String,
      default: '',
    },

    yearsOfExperience: {
      type:    Number,
      default: null,
    },

    hospitalClinicName: {
      type:    String,
      default: '',
    },

    hospitalClinicHelpline: {
      type:    String,
      default: '',
    },

    // ── New snapshot fields (address / education) — captured at approval ──

    // Education institution(s) as entered by the doctor at approval time.
    educationInstitution: {
      type:    String,
      default: '',
    },

    // Free-text clinic address as it appeared on the doctor's profile at
    // approval time.  The doctor may have typed it manually or populated it
    // from the Google Maps picker and then edited it.
    clinicAddress: {
      type:    String,
      default: '',
    },

    // Map coordinates saved when the doctor used the Google Maps picker.
    // Null when no location was selected.
    clinicAddressLat: {
      type:    Number,
      default: null,
    },
    clinicAddressLng: {
      type:    Number,
      default: null,
    },

    // Google Maps URL derived from the saved coordinates.
    // Null when no coordinates were stored.
    clinicAddressMapUrl: {
      type:    String,
      default: null,
    },
  },
  { _id: false }
);

const ConsultationSchema = new mongoose.Schema(
  {
    // ── Phase 1A — user ownership ─────────────────────────────────────────
    // userId is nullable so that existing V1 documents (which pre-date
    // authentication) remain valid.  The API layer enforces that all NEW
    // consultations receive userId = req.user.id from the authenticated token.
    // V1 documents with userId: null are invisible to authenticated V2 users
    // because all queries filter by { userId: req.user.id }.
    userId: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'User',
      default: null,
    },

    // ── Phase 3A — patient link ───────────────────────────────────────────
    // Nullable for V1 back-compat; API layer requires it on all new creates.
    patientId: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'Patient',
      default: null,
    },

    // Date/time of the clinical encounter (defaults to creation time).
    consultationDate: {
      type:    Date,
      default: () => new Date(),
    },

    // How the consultation was conducted.
    encounterType: {
      type:    String,
      enum:    ['in_person', 'telemedicine', 'upload'],
      default: 'in_person',
    },

    // Clinician who approved the note (populated on approve action).
    approvedBy: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'User',
      default: null,
    },

    // Correction chain — links an amended note to the original it replaces.
    // correctionOf:  the _id of the consultation this note corrects.
    // supersededBy:  the _id of the newer note that replaces this one.
    correctionOf: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'Consultation',
      default: null,
    },
    supersededBy: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'Consultation',
      default: null,
    },

    transcript: { type: String, default: '' },
    note:       { type: NoteSchema, default: () => ({}) },
    status: {
      type:    String,
      enum:    ['draft', 'approved'],
      default: 'draft',
    },
    // Set once when the doctor clicks Approve & finalize
    approvedAt: { type: Date, default: null },

    // ── Phase 4 / Phase 5 optional fields ────────────────────────────────
    // All three default to empty so existing documents without these fields
    // continue to load normally.

    // Compact speaker utterances produced by buildSpeakerUtterances().
    // Shape: [{ speaker: 'spk_0'|'spk_1', startTime, endTime, text }]
    speakerUtterances: {
      type: [
        new mongoose.Schema(
          {
            speaker:   { type: String, required: true },
            startTime: { type: Number, required: true },
            endTime:   { type: Number, required: true },
            text:      { type: String, default: '' },
          },
          { _id: false }
        ),
      ],
      default: [],
    },

    // Languages detected by Amazon Transcribe IdentifyMultipleLanguages.
    // Shape: [{ code: 'en-IN'|'hi-IN', duration: number|null }]
    detectedLanguages: {
      type: [
        new mongoose.Schema(
          {
            code:     { type: String, required: true },
            duration: { type: Number, default: null },
          },
          { _id: false }
        ),
      ],
      default: [],
    },

    // Manual UI role mapping the doctor sets on the review screen.
    // Shape: { spk_0: 'Unknown'|'Patient'|'Clinician', spk_1: ... }
    // Stored as Mixed so any spk_* key is accepted without a fixed schema.
    speakerRoleMapping: {
      type:    mongoose.Schema.Types.Mixed,
      default: {},
    },

    // ── Phase 7 / P0-1 — Recording consent ───────────────────────────────
    // Timestamp captured in the browser when the doctor explicitly confirms
    // that the patient has been informed and has agreed to the audio recording
    // and AI-assisted processing.
    //
    // Lifecycle:
    //   • Null on manual (non-recorded) consultations — no recording took place.
    //   • Set to the ISO timestamp supplied by the frontend at the moment the
    //     doctor checks the consent confirmation in NewConsultationPage,
    //     before the AudioRecorder is mounted and before any microphone access.
    //   • Persisted on the first consultation create (POST), never on updates
    //     (PUT does not accept or modify this field — createConsultation only).
    //
    // Trust level:
    //   • The timestamp originates in the browser.  It accurately represents
    //     when the doctor confirmed consent in the UI but cannot be treated as
    //     independently server-verified evidence of the exact wall-clock time.
    //   • The accompanying userId (req.user.id) is server-verified via JWT.
    //   • Null default ensures old V1 documents remain valid without migration.
    recordingConsentGivenAt: {
      type:    Date,
      default: null,
    },

    // userId of the authenticated doctor who confirmed the recording consent.
    // Always set from req.user.id (JWT) — never from the client body.
    // Null on manual consultations and V1 documents.
    recordingConsentConfirmedBy: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'User',
      default: null,
    },

    // ── Milestone 2 — Doctor professional identity snapshot ─────────────────
    // Captured from the doctor's User.doctorProfile at the moment the
    // consultation is approved.  Immutable after approval — subsequent
    // profile edits never modify existing consultations.
    // Null on drafts (captured only at approval), on V1 documents, and on
    // consultations approved before this feature was introduced.
    doctorSnapshot: {
      type:    DoctorSnapshotSchema,
      default: null,
    },
  },
  {
    // Adds createdAt and updatedAt automatically
    timestamps: true,
    // Reject keys not in the schema when using Model.create / doc.set
    strict: true,
  }
);

module.exports = mongoose.model('Consultation', ConsultationSchema);

// Compound index: user-scoped consultation list sorted by newest first.
// Defined after model creation so it is clearly associated with the schema.
// This index powers: Consultation.find({ userId }).sort({ createdAt: -1 })
mongoose.model('Consultation').schema.index({ userId: 1, createdAt: -1 });

// Phase 3A indexes — patient history queries.
// Powers: Consultation.find({ patientId }).sort({ createdAt: -1 })
mongoose.model('Consultation').schema.index({ patientId: 1, createdAt: -1 });
// Powers: last-approved query scoped by both user and patient.
mongoose.model('Consultation').schema.index({ userId: 1, patientId: 1, createdAt: -1 });

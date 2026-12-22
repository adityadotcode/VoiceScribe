const mongoose = require('mongoose');

// ---------------------------------------------------------------------------
// DoctorProfileSchema — Milestone 1
//
// Professional profile stored as a subdocument on the User model.
// All fields are optional — existing doctor accounts that have not
// completed their profile continue to work without any of these fields.
//
// Self-entered qualifications and experience are NOT verified credentials.
// They represent the doctor's own attestation and are displayed as such.
// ---------------------------------------------------------------------------
const DoctorProfileSchema = new mongoose.Schema(
  {
    // Full name (mirrors User.displayName — kept in sync by the
    // profile controller so there is a single source of truth).
    fullName: {
      type:    String,
      default: '',
      trim:    true,
    },

    qualifications: {
      type:    String,
      default: '',
      trim:    true,
      // e.g. "MBBS, MD (Internal Medicine)"
    },

    specialty: {
      type:    String,
      default: '',
      trim:    true,
      // e.g. "Internal Medicine"
    },

    yearsOfExperience: {
      type:     Number,
      default:  null,
      min:      [0, 'Years of experience cannot be negative.'],
      max:      [70, 'Years of experience must be 70 or less.'],
    },

    hospitalClinicName: {
      type:    String,
      default: '',
      trim:    true,
    },

    hospitalClinicHelpline: {
      type:    String,
      default: '',
      trim:    true,
      // Phone/helpline number for the hospital or clinic
    },

    // ── New fields (address / education) ──────────────────────────────────

    // The institution(s) from which the doctor obtained their medical education.
    // Self-reported — not independently verified.
    educationInstitution: {
      type:    String,
      default: '',
      trim:    true,
    },

    // Free-text clinic/hospital address. The doctor may enter this manually
    // OR populate it via the Google Maps picker, then edit it freely.
    // Address text and map coordinates are independent: editing the text
    // after a map selection does NOT change the saved coordinates.
    clinicAddress: {
      type:    String,
      default: '',
      trim:    true,
    },

    // Latitude saved when the doctor selects a point on the Google Maps picker.
    // Null when no map location has been selected or after the doctor clears
    // the selection.  Validated: -90..90.
    clinicAddressLat: {
      type:    Number,
      default: null,
      min:     [-90,  'Latitude must be between -90 and 90.'],
      max:     [90,   'Latitude must be between -90 and 90.'],
    },

    // Longitude saved alongside clinicAddressLat.
    // Null when no map location is selected.  Validated: -180..180.
    clinicAddressLng: {
      type:    Number,
      default: null,
      min:     [-180, 'Longitude must be between -180 and 180.'],
      max:     [180,  'Longitude must be between -180 and 180.'],
    },

    // Google Maps URL pointing to the exact selected coordinates.
    // Format: https://www.google.com/maps?q=<lat>,<lng>
    // Derived from the saved lat/lng — stored so the patient portal and PDF
    // can link directly to the map without recomputing.
    // Null when no coordinates are stored.
    clinicAddressMapUrl: {
      type:    String,
      default: null,
    },
  },
  { _id: false }
);

const UserSchema = new mongoose.Schema(
  {
    email: {
      type:      String,
      required:  true,
      unique:    true,
      lowercase: true,
      trim:      true,
    },
    passwordHash: {
      type:     String,
      required: true,
    },
    displayName: {
      type:     String,
      required: true,
      trim:     true,
    },
    role: {
      type:    String,
      enum:    ['doctor'],
      default: 'doctor',
    },

    // ── Milestone 1 — Doctor professional profile ─────────────────────────
    // Optional subdocument. Existing accounts without a profile have
    // doctorProfile set to the schema default (all fields empty/null).
    // Profile fields never block login, consultation, or approval flows.
    doctorProfile: {
      type:    DoctorProfileSchema,
      default: () => ({}),
    },

    // bcrypt hash of the active refresh token.
    // null after logout or when no session exists.
    refreshTokenHash: {
      type:    String,
      default: null,
    },
    isActive: {
      type:    Boolean,
      default: true,
    },
    lastLoginAt: {
      type:    Date,
      default: null,
    },
  },
  {
    timestamps: true, // createdAt, updatedAt
    strict:     true,
  }
);

// Compound-unique index on email is implicit from { unique: true } above, but
// we add an explicit index definition here so it shows up in db.indexes() and
// is easy to locate during future schema audits.
UserSchema.index({ email: 1 }, { unique: true });

module.exports = mongoose.model('User', UserSchema);

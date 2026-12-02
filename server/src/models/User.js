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

'use strict';

/**
 * doctorProfileController — Milestone 1
 *
 * GET  /api/auth/profile   — returns the authenticated doctor's profile
 * PUT  /api/auth/profile   — updates the authenticated doctor's profile
 *
 * Both endpoints operate exclusively on the user identified by
 * req.user.id (from the verified JWT).  A doctor can only read and
 * write their own profile — there is no route parameter or body field
 * that can target another doctor's account.
 *
 * Profile fields are all optional.  A doctor account without a completed
 * profile continues to work for login, consultation, approval, and every
 * other workflow.  The endpoints return the profile shape with empty
 * strings / null for unset fields — never an error.
 *
 * Self-entered qualifications and experience are NOT verified credentials.
 * They are stored as the doctor's own attestation and displayed with a
 * disclaimer in patient-facing views.
 */

const mongoose = require('mongoose');
const User     = require('../models/User');

// ---------------------------------------------------------------------------
// Validation constants
// ---------------------------------------------------------------------------

const MAX_STRING = 200;

const VALID_PROFILE_FIELDS = new Set([
  'fullName',
  'qualifications',
  'specialty',
  'hospitalClinicName',
  'hospitalClinicHelpline',
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Trim a string value; return undefined for non-strings. */
const str = (v) => (typeof v === 'string' ? v.trim() : undefined);

/**
 * Build a safe, plain-object representation of the doctor profile for the
 * response.  Never returns the raw subdocument (which is a Mongoose object).
 */
function safeProfile(user) {
  const p = user.doctorProfile ?? {};
  return {
    fullName:               p.fullName               ?? '',
    qualifications:          p.qualifications          ?? '',
    specialty:               p.specialty               ?? '',
    yearsOfExperience:       p.yearsOfExperience       ?? null,
    hospitalClinicName:      p.hospitalClinicName      ?? '',
    hospitalClinicHelpline:  p.hospitalClinicHelpline  ?? '',
  };
}

/**
 * Validate and extract updatable profile fields from the request body.
 * Returns { errors, fields }.
 *
 * Rules:
 *   - fullName: optional; 1-200 chars; if provided, also synced to
 *     user.displayName (single source of truth for the doctor's name).
 *     Falls back to user.displayName if not provided.
 *   - qualifications, specialty, hospitalClinicName, hospitalClinicHelpline:
 *     optional strings; 0-200 chars; trimmed.
 *   - yearsOfExperience: optional; integer 0-70; null if absent.
 */
function parseProfileBody(body, existingUser) {
  const errors = [];
  const fields = {};

  // ── fullName ─────────────────────────────────────────────────────────
  const fullName = str(body.fullName);
  if (fullName !== undefined) {
    if (fullName.length === 0) {
      // Empty means "keep the existing displayName"
      // (the doctor may have cleared the profile field but the account
      //  name is still required for the User model).
      fields.fullName = existingUser.displayName;
    } else if (fullName.length > MAX_STRING) {
      errors.push(`Full name must be ${MAX_STRING} characters or less.`);
    } else {
      fields.fullName = fullName;
    }
  }

  // ── qualifications ────────────────────────────────────────────────────
  const qualifications = str(body.qualifications);
  if (qualifications !== undefined) {
    if (qualifications.length > MAX_STRING) {
      errors.push(`Qualifications must be ${MAX_STRING} characters or less.`);
    } else {
      fields.qualifications = qualifications;
    }
  }

  // ── specialty ─────────────────────────────────────────────────────────
  const specialty = str(body.specialty);
  if (specialty !== undefined) {
    if (specialty.length > MAX_STRING) {
      errors.push(`Specialty must be ${MAX_STRING} characters or less.`);
    } else {
      fields.specialty = specialty;
    }
  }

  // ── yearsOfExperience ─────────────────────────────────────────────────
  if (body.yearsOfExperience !== undefined && body.yearsOfExperience !== null) {
    const years = Number(body.yearsOfExperience);
    if (!Number.isInteger(years) || years < 0 || years > 70) {
      errors.push('Years of experience must be a whole number between 0 and 70.');
    } else {
      fields.yearsOfExperience = years;
    }
  } else if (body.yearsOfExperience === null) {
    fields.yearsOfExperience = null;
  }

  // ── hospitalClinicName ────────────────────────────────────────────────
  const hospitalName = str(body.hospitalClinicName);
  if (hospitalName !== undefined) {
    if (hospitalName.length > MAX_STRING) {
      errors.push(`Hospital/clinic name must be ${MAX_STRING} characters or less.`);
    } else {
      fields.hospitalClinicName = hospitalName;
    }
  }

  // ── hospitalClinicHelpline ─────────────────────────────────────────────
  const helpline = str(body.hospitalClinicHelpline);
  if (helpline !== undefined) {
    if (helpline.length > MAX_STRING) {
      errors.push(`Hospital/clinic helpline must be ${MAX_STRING} characters or less.`);
    } else {
      // Basic sanitisation: allow digits, +, -, spaces, (, ), and common
      // separators.  Strip anything else to prevent injection.
      fields.hospitalClinicHelpline = helpline.replace(/[^\d+\-() ]/g, '');
    }
  }

  return { errors, fields };
}

// ---------------------------------------------------------------------------
// GET /api/auth/profile
// ---------------------------------------------------------------------------
async function getProfile(req, res) {
  try {
    const user = await User.findById(req.user.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    return res.json({
      success: true,
      profile: safeProfile(user),
      // displayName is the account-level name; the profile's fullName
      // is kept in sync with it by the PUT handler.
      displayName: user.displayName,
    });
  } catch (err) {
    console.error('[doctorProfileController] getProfile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch profile.' });
  }
}

// ---------------------------------------------------------------------------
// PUT /api/auth/profile
// ---------------------------------------------------------------------------
async function updateProfile(req, res) {
  // ── 1. Validate input ─────────────────────────────────────────────────
  const { errors, fields } = parseProfileBody(req.body ?? {}, { displayName: '' });

  if (errors.length) {
    return res.status(400).json({ success: false, message: errors.join(' ') });
  }

  try {
    // ── 2. Load the authenticated user (never from body) ──────────────────
    const user = await User.findById(req.user.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    // ── 3. Re-validate fullName now that we have the existing user ────────
    const { errors: reErrors, fields: reFields } = parseProfileBody(req.body ?? {}, user);
    if (reErrors.length) {
      return res.status(400).json({ success: false, message: reErrors.join(' ') });
    }

    // ── 4. Apply updates ─────────────────────────────────────────────────
    // Initialise the subdocument if it doesn't exist yet.
    if (!user.doctorProfile) {
      user.doctorProfile = {};
    }

    // Apply each provided field to the subdocument.
    for (const [key, value] of Object.entries(reFields)) {
      user.doctorProfile[key] = value;
    }

    // Sync fullName → displayName (single source of truth for the name).
    // If fullName was provided and is non-empty, update displayName.
    const fullName = str(req.body?.fullName);
    if (fullName && fullName.length > 0 && fullName.length <= MAX_STRING) {
      user.displayName = fullName;
    }

    await user.save();

    return res.json({
      success: true,
      profile: safeProfile(user),
      displayName: user.displayName,
    });
  } catch (err) {
    console.error('[doctorProfileController] updateProfile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
}

// ---------------------------------------------------------------------------
// buildDoctorSnapshot — Milestone 2 helper
//
// Reads the doctor's current profile from the User document and returns a
// plain-object snapshot suitable for embedding on a consultation at the
// moment of approval.  Used by consultationController.
//
// If the doctor has no completed profile fields, returns an object with
// displayName and empty strings — the snapshot is still stored so the
// consultation records "who approved this" even without a full profile.
//
// If the User cannot be loaded (DB error, missing user), returns null
// safely — a missing snapshot is handled gracefully in the portal and PDF.
// This ensures that approval never fails due to a profile-snapshot error.
// ---------------------------------------------------------------------------
async function buildDoctorSnapshot(userId) {
  try {
    const user = await User.findById(userId);
    if (!user) return null;

    const p = user.doctorProfile ?? {};
    return {
      fullName:               p.fullName || user.displayName || '',
      qualifications:          p.qualifications          ?? '',
      specialty:               p.specialty               ?? '',
      yearsOfExperience:       p.yearsOfExperience       ?? null,
      hospitalClinicName:      p.hospitalClinicName      ?? '',
      hospitalClinicHelpline:  p.hospitalClinicHelpline  ?? '',
    };
  } catch (err) {
    // Log but never let a snapshot error block the approval workflow.
    console.error('[doctorProfileController] buildDoctorSnapshot failed:', err.message);
    return null;
  }
}

module.exports = { getProfile, updateProfile, buildDoctorSnapshot, safeProfile };

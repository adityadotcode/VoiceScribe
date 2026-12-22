'use strict';

/**
 * doctorProfileController — Milestone 1 + address/education enhancements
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
 * Self-entered qualifications, experience, and education are NOT verified
 * credentials. They are stored as the doctor's own attestation and
 * displayed with a disclaimer in patient-facing views.
 *
 * Address fields:
 *   clinicAddress      — free-text; may be typed manually OR populated from
 *                        the Google Maps picker and then edited by the doctor.
 *   clinicAddressLat   — latitude saved when the doctor pins a location on
 *                        the map.  Null until a location is selected; cleared
 *                        to null when the doctor removes the map selection.
 *   clinicAddressLng   — longitude, same lifecycle as clinicAddressLat.
 *   clinicAddressMapUrl— Google Maps URL derived from lat/lng and stored
 *                        for use in the patient portal and PDF.
 *
 * Address text and coordinates are independent: editing clinicAddress after
 * a map selection does NOT clear the saved coordinates.  Sending
 * clinicAddressLat: null and clinicAddressLng: null explicitly clears both
 * coordinates and the map URL.
 */

const User = require('../models/User');

// ---------------------------------------------------------------------------
// Validation constants
// ---------------------------------------------------------------------------

const MAX_STRING  = 200;
const MAX_ADDRESS = 500;   // addresses may be longer than other profile fields

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Trim a string value; return undefined for non-strings. */
const str = (v) => (typeof v === 'string' ? v.trim() : undefined);

/**
 * Build a canonical Google Maps URL from lat/lng coordinates.
 * Returns null if either coordinate is null/undefined.
 */
function buildMapUrl(lat, lng) {
  if (lat == null || lng == null) return null;
  return `https://www.google.com/maps?q=${lat},${lng}`;
}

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
    educationInstitution:    p.educationInstitution    ?? '',
    clinicAddress:           p.clinicAddress           ?? '',
    clinicAddressLat:        p.clinicAddressLat        ?? null,
    clinicAddressLng:        p.clinicAddressLng        ?? null,
    clinicAddressMapUrl:     p.clinicAddressMapUrl     ?? null,
  };
}

/**
 * Validate and extract updatable profile fields from the request body.
 * Returns { errors, fields }.
 *
 * Rules:
 *   fullName            — optional; 1-200 chars; also synced to user.displayName.
 *   qualifications      — optional string; 0-200 chars; trimmed.
 *   specialty           — optional string; 0-200 chars; trimmed.
 *   yearsOfExperience   — optional; integer 0-70; null if absent.
 *   hospitalClinicName  — optional string; 0-200 chars; trimmed.
 *   hospitalClinicHelpline — optional string; sanitised to phone-safe chars.
 *   educationInstitution— optional string; 0-200 chars; trimmed.
 *   clinicAddress       — optional string; 0-500 chars; trimmed; newlines allowed.
 *   clinicAddressLat    — optional number; -90 to 90; null to clear.
 *   clinicAddressLng    — optional number; -180 to 180; null to clear.
 *   clinicAddressMapUrl — derived from lat/lng; never accepted from the client.
 *
 * lat/lng atomicity rule: if one coordinate is provided both must be provided
 * (and both finite). Sending one but not the other is a 400 error.
 * Sending both as null clears the coordinates and the map URL.
 */
function parseProfileBody(body, existingUser) {
  const errors = [];
  const fields = {};

  // ── fullName ─────────────────────────────────────────────────────────
  const fullName = str(body.fullName);
  if (fullName !== undefined) {
    if (fullName.length === 0) {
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

  // ── hospitalClinicHelpline ────────────────────────────────────────────
  const helpline = str(body.hospitalClinicHelpline);
  if (helpline !== undefined) {
    if (helpline.length > MAX_STRING) {
      errors.push(`Hospital/clinic helpline must be ${MAX_STRING} characters or less.`);
    } else {
      // Basic sanitisation: allow digits, +, -, spaces, (, ), and common separators.
      fields.hospitalClinicHelpline = helpline.replace(/[^\d+\-() ]/g, '');
    }
  }

  // ── educationInstitution ───────────────────────────────────────────────
  const eduInst = str(body.educationInstitution);
  if (eduInst !== undefined) {
    if (eduInst.length > MAX_STRING) {
      errors.push(`Education institution must be ${MAX_STRING} characters or less.`);
    } else {
      fields.educationInstitution = eduInst;
    }
  }

  // ── clinicAddress ─────────────────────────────────────────────────────
  // Accepts multi-line text so we do NOT use str() (which trims).
  // We only strip leading/trailing whitespace from the whole string.
  if (body.clinicAddress !== undefined) {
    const addr = typeof body.clinicAddress === 'string'
      ? body.clinicAddress.trim()
      : '';
    if (addr.length > MAX_ADDRESS) {
      errors.push(`Clinic address must be ${MAX_ADDRESS} characters or less.`);
    } else {
      fields.clinicAddress = addr;
    }
  }

  // ── clinicAddressLat / clinicAddressLng ───────────────────────────────
  // Atomicity: both must be provided together (or both null to clear).
  const latProvided = body.clinicAddressLat !== undefined;
  const lngProvided = body.clinicAddressLng !== undefined;

  if (latProvided || lngProvided) {
    const latVal = body.clinicAddressLat;
    const lngVal = body.clinicAddressLng;

    // Both null → clear coordinates
    if (latVal === null && lngVal === null) {
      fields.clinicAddressLat    = null;
      fields.clinicAddressLng    = null;
      fields.clinicAddressMapUrl = null;
    } else if (latVal === null || lngVal === null) {
      // One null, one provided — invalid
      errors.push('Both clinicAddressLat and clinicAddressLng must be provided together, or both set to null to clear.');
    } else {
      // Both provided as numbers
      if (!latProvided || !lngProvided) {
        errors.push('Both clinicAddressLat and clinicAddressLng must be provided together.');
      } else {
        const lat = Number(latVal);
        const lng = Number(lngVal);

        if (!isFinite(lat) || lat < -90 || lat > 90) {
          errors.push('clinicAddressLat must be a number between -90 and 90.');
        }
        if (!isFinite(lng) || lng < -180 || lng > 180) {
          errors.push('clinicAddressLng must be a number between -180 and 180.');
        }

        if (errors.length === 0 || !errors.some(e => e.includes('clinicAddress'))) {
          // Only assign if the coordinate errors were not added
          if (isFinite(lat) && lat >= -90 && lat <= 90 &&
              isFinite(lng) && lng >= -180 && lng <= 180) {
            fields.clinicAddressLat    = lat;
            fields.clinicAddressLng    = lng;
            fields.clinicAddressMapUrl = buildMapUrl(lat, lng);
          }
        }
      }
    }
  }

  // clinicAddressMapUrl is NEVER accepted from the client — always derived.
  // Any client-supplied value is silently ignored.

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
      success:     true,
      profile:     safeProfile(user),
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
  // ── 1. Pre-validate without the existing user (catches obvious errors) ──
  const { errors: preErrors } = parseProfileBody(req.body ?? {}, { displayName: '' });
  if (preErrors.length) {
    return res.status(400).json({ success: false, message: preErrors.join(' ') });
  }

  try {
    // ── 2. Load the authenticated user (never from body) ──────────────────
    const user = await User.findById(req.user.id);
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    // ── 3. Re-validate now that we have the existing user ─────────────────
    const { errors, fields } = parseProfileBody(req.body ?? {}, user);
    if (errors.length) {
      return res.status(400).json({ success: false, message: errors.join(' ') });
    }

    // ── 4. Apply updates ─────────────────────────────────────────────────
    if (!user.doctorProfile) {
      user.doctorProfile = {};
    }

    for (const [key, value] of Object.entries(fields)) {
      user.doctorProfile[key] = value;
    }

    // Sync fullName → displayName (single source of truth for the name).
    const fullName = str(req.body?.fullName);
    if (fullName && fullName.length > 0 && fullName.length <= MAX_STRING) {
      user.displayName = fullName;
    }

    await user.save();

    return res.json({
      success:     true,
      profile:     safeProfile(user),
      displayName: user.displayName,
    });
  } catch (err) {
    console.error('[doctorProfileController] updateProfile error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
}

// ---------------------------------------------------------------------------
// buildDoctorSnapshot — captures profile at consultation approval time
//
// Returns a plain object for embedding on a Consultation document.
// All new fields (educationInstitution, clinicAddress, coordinates, mapUrl)
// are included.  Old consultations approved before these fields existed
// will have null/empty for them — handled gracefully in the portal and PDF.
//
// Returns null if the user cannot be loaded (DB error, missing user).
// Approval must never fail due to a snapshot error.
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
      educationInstitution:    p.educationInstitution    ?? '',
      clinicAddress:           p.clinicAddress           ?? '',
      clinicAddressLat:        p.clinicAddressLat        ?? null,
      clinicAddressLng:        p.clinicAddressLng        ?? null,
      clinicAddressMapUrl:     p.clinicAddressMapUrl     ?? null,
    };
  } catch (err) {
    console.error('[doctorProfileController] buildDoctorSnapshot failed:', err.message);
    return null;
  }
}

module.exports = { getProfile, updateProfile, buildDoctorSnapshot, safeProfile };

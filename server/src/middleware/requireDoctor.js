'use strict';

/**
 * requireDoctor — role-enforcement middleware
 *
 * Must be used after `authenticate` (which verifies the JWT and attaches
 * req.user). Rejects the request with 403 if the authenticated user does
 * not have role === 'doctor'.
 *
 * This provides an explicit, auditable role check rather than relying on
 * structural assumptions (e.g. "only doctors have User accounts"). Future
 * roles added to the User model (admin, nurse, clinic_admin, …) will not
 * silently inherit doctor-only capabilities.
 *
 * Usage:
 *   router.post('/auth/invite', authenticate, requireDoctor, inviteLimiter, issueInvite);
 */
function requireDoctor(req, res, next) {
  if (req.user?.role !== 'doctor') {
    // 403 rather than 401 — the user is authenticated, but not authorised
    // to perform this action.
    return res.status(403).json({
      success: false,
      message: 'This action requires a doctor account.',
    });
  }
  next();
}

module.exports = { requireDoctor };

/**
 * Doctor profile API service — Milestone 1
 *
 * Thin wrappers around the doctor profile endpoints.
 * Uses apiFetch so the access token is injected automatically.
 */

import { apiFetch } from '../../api.js';

/**
 * Fetch the authenticated doctor's profile.
 * Returns { success: true, profile: {...}, displayName } or { success: false, message }.
 */
export async function apiGetDoctorProfile() {
  const res = await apiFetch('/api/auth/profile');
  return res.json();
}

/**
 * Update the authenticated doctor's profile.
 *
 * @param {object} body  { fullName, qualifications, specialty,
 *                          yearsOfExperience, hospitalClinicName,
 *                          hospitalClinicHelpline }
 *
 * Returns { success: true, profile: {...}, displayName } or { success: false, message }.
 */
export async function apiUpdateDoctorProfile(body) {
  const res = await apiFetch('/api/auth/profile', {
    method:  'PUT',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body),
  });
  return res.json();
}

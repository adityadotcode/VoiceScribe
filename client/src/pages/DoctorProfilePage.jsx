/**
 * DoctorProfilePage — Milestone 1
 *
 * Doctor's professional profile — viewable and editable.
 * All fields are optional; the doctor can save a partial profile.
 * Self-entered qualifications and experience are NOT verified credentials.
 *
 * The fullName field syncs with the account displayName (single source
 * of truth for the doctor's name).
 *
 * Rendered at /profile under PrivateRoute.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiGetDoctorProfile, apiUpdateDoctorProfile } from '../services/api/doctorProfile.js';

const MAX_STRING = 200;

export default function DoctorProfilePage() {
  const navigate = useNavigate();

  const [profile,    setProfile]    = useState(null);
  const [loading,    setLoading]    = useState(true);
  const [saving,     setSaving]     = useState(false);
  const [saveError,  setSaveError]  = useState('');
  const [saveMsg,    setSaveMsg]    = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // ── Load current profile on mount ─────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSaveError('');

    apiGetDoctorProfile()
      .then((data) => {
        if (cancelled) return;
        if (data.success) {
          setProfile(data.profile);
        } else {
          setSaveError(data.message || 'Could not load profile.');
        }
      })
      .catch(() => {
        if (!cancelled) setSaveError('Network error — could not load profile.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, []);

  function setField(key, value) {
    setProfile((p) => ({ ...p, [key]: value }));
    if (fieldErrors[key]) setFieldErrors((e) => ({ ...e, [key]: '' }));
  }

  // ── Validation ─────────────────────────────────────────────────────────
  function validate() {
    const errs = {};

    if (profile.fullName && profile.fullName.trim().length > MAX_STRING) {
      errs.fullName = `Full name must be ${MAX_STRING} characters or less.`;
    }

    if (profile.qualifications && profile.qualifications.trim().length > MAX_STRING) {
      errs.qualifications = `Qualifications must be ${MAX_STRING} characters or less.`;
    }

    if (profile.specialty && profile.specialty.trim().length > MAX_STRING) {
      errs.specialty = `Specialty must be ${MAX_STRING} characters or less.`;
    }

    if (profile.yearsOfExperience !== null && profile.yearsOfExperience !== '' && profile.yearsOfExperience !== undefined) {
      const years = Number(profile.yearsOfExperience);
      if (!Number.isInteger(years) || years < 0 || years > 70) {
        errs.yearsOfExperience = 'Years of experience must be a whole number between 0 and 70.';
      }
    }

    if (profile.hospitalClinicName && profile.hospitalClinicName.trim().length > MAX_STRING) {
      errs.hospitalClinicName = `Hospital/clinic name must be ${MAX_STRING} characters or less.`;
    }

    if (profile.hospitalClinicHelpline && profile.hospitalClinicHelpline.trim().length > MAX_STRING) {
      errs.hospitalClinicHelpline = `Helpline must be ${MAX_STRING} characters or less.`;
    }

    return errs;
  }

  // ── Save ────────────────────────────────────────────────────────────────
  async function handleSave(e) {
    e.preventDefault();
    if (saving) return;

    setSaveError('');
    setSaveMsg('');

    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSaving(true);

    const body = {
      fullName:               profile.fullName ?? '',
      qualifications:          profile.qualifications ?? '',
      specialty:               profile.specialty ?? '',
      yearsOfExperience:       profile.yearsOfExperience === '' ? null : profile.yearsOfExperience,
      hospitalClinicName:      profile.hospitalClinicName ?? '',
      hospitalClinicHelpline: profile.hospitalClinicHelpline ?? '',
    };

    const data = await apiUpdateDoctorProfile(body);

    setSaving(false);

    if (!data.success) {
      setSaveError(data.message || 'Could not save profile.');
      return;
    }

    setProfile(data.profile);
    setSaveMsg('✅ Profile saved.');
    setTimeout(() => setSaveMsg(''), 4000);
  }

  // ── Loading ────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="dpp-page">
        <p className="dpp-loading" aria-live="polite">Loading profile…</p>
      </div>
    );
  }

  // ── Error state (profile fetch failed) ─────────────────────────────────
  if (!profile) {
    return (
      <div className="dpp-page">
        <div className="dpp-error" role="alert">{saveError || 'Could not load profile.'}</div>
      </div>
    );
  }

  // ── Form ───────────────────────────────────────────────────────────────
  return (
    <div className="dpp-page">
      <div className="dpp-page-header">
        <button type="button" className="pt-back-btn" onClick={() => navigate('/dashboard')}>
          ← Dashboard
        </button>
        <h1 className="dpp-page-title">Doctor profile</h1>
      </div>

      <div className="dpp-notice" role="status">
        <span aria-hidden="true">ℹ️</span>
        <span>
          <strong>Optional.</strong> Your professional details are captured on
          each consultation you approve — patients see them on their records
          and PDFs. Self-entered qualifications are not independently verified.
        </span>
      </div>

      <form className="dpp-form" onSubmit={handleSave} noValidate>
        {/* Full name */}
        <div className="dpp-field">
          <label htmlFor="dpp-fullName" className="dpp-label">
            Full name
          </label>
          <input
            id="dpp-fullName"
            type="text"
            className={`dpp-input${fieldErrors.fullName ? ' is-invalid' : ''}`}
            value={profile.fullName ?? ''}
            onChange={(e) => setField('fullName', e.target.value)}
            placeholder="Dr. Jane Smith"
            disabled={saving}
          />
          {fieldErrors.fullName && <p className="dpp-field-error" role="alert">{fieldErrors.fullName}</p>}
        </div>

        {/* Qualifications */}
        <div className="dpp-field">
          <label htmlFor="dpp-qualifications" className="dpp-label">
            Qualifications
          </label>
          <input
            id="dpp-qualifications"
            type="text"
            className={`dpp-input${fieldErrors.qualifications ? ' is-invalid' : ''}`}
            value={profile.qualifications ?? ''}
            onChange={(e) => setField('qualifications', e.target.value)}
            placeholder="MBBS, MD (Internal Medicine)"
            disabled={saving}
          />
          {fieldErrors.qualifications && <p className="dpp-field-error" role="alert">{fieldErrors.qualifications}</p>}
        </div>

        {/* Specialty */}
        <div className="dpp-field">
          <label htmlFor="dpp-specialty" className="dpp-label">
            Specialty
          </label>
          <input
            id="dpp-specialty"
            type="text"
            className={`dpp-input${fieldErrors.specialty ? ' is-invalid' : ''}`}
            value={profile.specialty ?? ''}
            onChange={(e) => setField('specialty', e.target.value)}
            placeholder="Internal Medicine"
            disabled={saving}
          />
          {fieldErrors.specialty && <p className="dpp-field-error" role="alert">{fieldErrors.specialty}</p>}
        </div>

        {/* Years of experience */}
        <div className="dpp-field">
          <label htmlFor="dpp-years" className="dpp-label">
            Years of experience
          </label>
          <input
            id="dpp-years"
            type="number"
            min="0"
            max="70"
            step="1"
            className={`dpp-input${fieldErrors.yearsOfExperience ? ' is-invalid' : ''}`}
            value={profile.yearsOfExperience ?? ''}
            onChange={(e) => setField('yearsOfExperience', e.target.value === '' ? null : Number(e.target.value))}
            placeholder="15"
            disabled={saving}
          />
          {fieldErrors.yearsOfExperience && <p className="dpp-field-error" role="alert">{fieldErrors.yearsOfExperience}</p>}
        </div>

        {/* Hospital / clinic name */}
        <div className="dpp-field">
          <label htmlFor="dpp-hospital" className="dpp-label">
            Hospital / clinic name
          </label>
          <input
            id="dpp-hospital"
            type="text"
            className={`dpp-input${fieldErrors.hospitalClinicName ? ' is-invalid' : ''}`}
            value={profile.hospitalClinicName ?? ''}
            onChange={(e) => setField('hospitalClinicName', e.target.value)}
            placeholder="St. Vincent's Hospital"
            disabled={saving}
          />
          {fieldErrors.hospitalClinicName && <p className="dpp-field-error" role="alert">{fieldErrors.hospitalClinicName}</p>}
        </div>

        {/* Hospital / clinic helpline */}
        <div className="dpp-field">
          <label htmlFor="dpp-helpline" className="dpp-label">
            Hospital / clinic helpline
          </label>
          <input
            id="dpp-helpline"
            type="tel"
            className={`dpp-input${fieldErrors.hospitalClinicHelpline ? ' is-invalid' : ''}`}
            value={profile.hospitalClinicHelpline ?? ''}
            onChange={(e) => setField('hospitalClinicHelpline', e.target.value)}
            placeholder="+61 2 1234 5678"
            disabled={saving}
          />
          {fieldErrors.hospitalClinicHelpline && <p className="dpp-field-error" role="alert">{fieldErrors.hospitalClinicHelpline}</p>}
        </div>

        {/* Save / error / success */}
        {saveError && (
          <div className="dpp-save-error" role="alert">{saveError}</div>
        )}
        {saveMsg && (
          <div className="dpp-save-msg" role="status">{saveMsg}</div>
        )}

        <div className="dpp-actions">
          <button type="submit" className="dpp-save-btn" disabled={saving}>
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </div>
      </form>
    </div>
  );
}

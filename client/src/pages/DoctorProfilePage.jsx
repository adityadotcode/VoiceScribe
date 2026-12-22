/**
 * DoctorProfilePage — Milestone 1 + address/education enhancements
 *
 * Renders at /profile under PrivateRoute.
 *
 * Fields
 * ──────
 * Existing: fullName, qualifications, specialty, yearsOfExperience,
 *           hospitalClinicName, hospitalClinicHelpline
 * New:      educationInstitution, clinicAddress (manual + map picker),
 *           clinicAddressLat, clinicAddressLng, clinicAddressMapUrl
 *
 * Address entry
 * ─────────────
 * The doctor has two ways to provide an address:
 *   A) Type it directly into the clinicAddress textarea.
 *   B) Click "Select location on Google Maps" to open an interactive map,
 *      click / drag a marker to the clinic, and have the address
 *      reverse-geocoded and filled in automatically.
 *
 * Address text and map coordinates are independent:
 *   • Editing the text after a map selection does NOT clear the coordinates.
 *   • Clicking "Clear map location" sets both coordinates to null and
 *     removes the map link; the typed address is left untouched.
 *
 * Self-entered qualifications, experience, and education are NOT verified.
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiGetDoctorProfile, apiUpdateDoctorProfile } from '../services/api/doctorProfile.js';
import GoogleMapPicker from '../components/GoogleMapPicker.jsx';

const MAX_STRING  = 200;
const MAX_ADDRESS = 500;

export default function DoctorProfilePage() {
  const navigate = useNavigate();

  const [profile,     setProfile]     = useState(null);
  const [loading,     setLoading]     = useState(true);
  const [saving,      setSaving]      = useState(false);
  const [saveError,   setSaveError]   = useState('');
  const [saveMsg,     setSaveMsg]     = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  // Map picker visibility
  const [showMap, setShowMap] = useState(false);

  const saveMsgTimerRef = useRef(null);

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
          // If a map location is already saved, show the map open by default
          if (data.profile.clinicAddressLat != null) setShowMap(true);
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

  // Clean up the success-message timer on unmount
  useEffect(() => () => clearTimeout(saveMsgTimerRef.current), []);

  function setField(key, value) {
    setProfile((p) => ({ ...p, [key]: value }));
    if (fieldErrors[key]) setFieldErrors((e) => ({ ...e, [key]: '' }));
  }

  // ── Map location selected ─────────────────────────────────────────────
  // onLocationSelect is called by GoogleMapPicker with either
  //   { lat, lng, address } — location chosen / updated
  //   null                  — location cleared
  function handleLocationSelect(location) {
    if (!location) {
      // Clear coordinates and map URL; leave address text untouched
      setProfile((p) => ({
        ...p,
        clinicAddressLat:    null,
        clinicAddressLng:    null,
        clinicAddressMapUrl: null,
      }));
      return;
    }

    const { lat, lng, address } = location;
    setProfile((p) => ({
      ...p,
      clinicAddressLat:    lat,
      clinicAddressLng:    lng,
      // Derive the map URL client-side so it displays immediately;
      // the backend will also compute it on save.
      clinicAddressMapUrl: `https://www.google.com/maps?q=${lat},${lng}`,
      // Only overwrite the address text when the geocoder returned something.
      // An empty address means the geocoder failed; the doctor keeps whatever
      // they typed before.
      ...(address ? { clinicAddress: address } : {}),
    }));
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
    if (profile.educationInstitution && profile.educationInstitution.trim().length > MAX_STRING) {
      errs.educationInstitution = `Education institution must be ${MAX_STRING} characters or less.`;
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
    if (profile.clinicAddress && profile.clinicAddress.trim().length > MAX_ADDRESS) {
      errs.clinicAddress = `Clinic address must be ${MAX_ADDRESS} characters or less.`;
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
      fullName:               profile.fullName               ?? '',
      qualifications:          profile.qualifications          ?? '',
      specialty:               profile.specialty               ?? '',
      yearsOfExperience:       profile.yearsOfExperience === '' ? null : profile.yearsOfExperience,
      hospitalClinicName:      profile.hospitalClinicName      ?? '',
      hospitalClinicHelpline:  profile.hospitalClinicHelpline  ?? '',
      educationInstitution:    profile.educationInstitution    ?? '',
      clinicAddress:           profile.clinicAddress           ?? '',
      // Send coordinates; backend validates and derives the mapUrl.
      // Send null explicitly when clearing.
      clinicAddressLat:        profile.clinicAddressLat  ?? null,
      clinicAddressLng:        profile.clinicAddressLng  ?? null,
    };

    const data = await apiUpdateDoctorProfile(body);
    setSaving(false);

    if (!data.success) {
      setSaveError(data.message || 'Could not save profile.');
      return;
    }

    setProfile(data.profile);
    setSaveMsg('✅ Profile saved.');
    clearTimeout(saveMsgTimerRef.current);
    saveMsgTimerRef.current = setTimeout(() => setSaveMsg(''), 4000);
  }

  // ── Loading ────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="dpp-page">
        <p className="dpp-loading" aria-live="polite">Loading profile…</p>
      </div>
    );
  }

  // ── Error state ────────────────────────────────────────────────────────
  if (!profile) {
    return (
      <div className="dpp-page">
        <div className="dpp-error" role="alert">{saveError || 'Could not load profile.'}</div>
      </div>
    );
  }

  const hasMapLocation = profile.clinicAddressLat != null && profile.clinicAddressLng != null;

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
          and PDFs. Self-entered qualifications and credentials are not
          independently verified.
        </span>
      </div>

      <form className="dpp-form" onSubmit={handleSave} noValidate>

        {/* ── Identity ─────────────────────────────────────────────────── */}
        <div className="dpp-section-label">Identity</div>

        <div className="dpp-field">
          <label htmlFor="dpp-fullName" className="dpp-label">Full name</label>
          <input
            id="dpp-fullName"
            type="text"
            className={`dpp-input${fieldErrors.fullName ? ' is-invalid' : ''}`}
            value={profile.fullName ?? ''}
            onChange={(e) => setField('fullName', e.target.value)}
            placeholder="Dr. Jane Smith"
            disabled={saving}
          />
          {fieldErrors.fullName && (
            <p className="dpp-field-error" role="alert">{fieldErrors.fullName}</p>
          )}
        </div>

        {/* ── Qualifications & education ───────────────────────────────── */}
        <div className="dpp-section-label">Qualifications &amp; education</div>

        <div className="dpp-field">
          <label htmlFor="dpp-qualifications" className="dpp-label">Qualifications</label>
          <input
            id="dpp-qualifications"
            type="text"
            className={`dpp-input${fieldErrors.qualifications ? ' is-invalid' : ''}`}
            value={profile.qualifications ?? ''}
            onChange={(e) => setField('qualifications', e.target.value)}
            placeholder="MBBS, MD (Internal Medicine)"
            disabled={saving}
          />
          {fieldErrors.qualifications && (
            <p className="dpp-field-error" role="alert">{fieldErrors.qualifications}</p>
          )}
        </div>

        <div className="dpp-field">
          <label htmlFor="dpp-educationInstitution" className="dpp-label">
            Education institution
          </label>
          <input
            id="dpp-educationInstitution"
            type="text"
            className={`dpp-input${fieldErrors.educationInstitution ? ' is-invalid' : ''}`}
            value={profile.educationInstitution ?? ''}
            onChange={(e) => setField('educationInstitution', e.target.value)}
            placeholder="University of Sydney, Royal College of Surgeons"
            disabled={saving}
          />
          <p className="dpp-field-hint">
            Institution(s) where you obtained your medical education. Not independently verified.
          </p>
          {fieldErrors.educationInstitution && (
            <p className="dpp-field-error" role="alert">{fieldErrors.educationInstitution}</p>
          )}
        </div>

        {/* ── Practice ─────────────────────────────────────────────────── */}
        <div className="dpp-section-label">Practice</div>

        <div className="dpp-field">
          <label htmlFor="dpp-specialty" className="dpp-label">Specialty</label>
          <input
            id="dpp-specialty"
            type="text"
            className={`dpp-input${fieldErrors.specialty ? ' is-invalid' : ''}`}
            value={profile.specialty ?? ''}
            onChange={(e) => setField('specialty', e.target.value)}
            placeholder="Internal Medicine"
            disabled={saving}
          />
          {fieldErrors.specialty && (
            <p className="dpp-field-error" role="alert">{fieldErrors.specialty}</p>
          )}
        </div>

        <div className="dpp-field">
          <label htmlFor="dpp-years" className="dpp-label">Years of experience</label>
          <input
            id="dpp-years"
            type="number"
            min="0"
            max="70"
            step="1"
            className={`dpp-input dpp-input--narrow${fieldErrors.yearsOfExperience ? ' is-invalid' : ''}`}
            value={profile.yearsOfExperience ?? ''}
            onChange={(e) => setField('yearsOfExperience', e.target.value === '' ? null : Number(e.target.value))}
            placeholder="15"
            disabled={saving}
          />
          {fieldErrors.yearsOfExperience && (
            <p className="dpp-field-error" role="alert">{fieldErrors.yearsOfExperience}</p>
          )}
        </div>

        {/* ── Clinic / hospital ─────────────────────────────────────────── */}
        <div className="dpp-section-label">Clinic / hospital</div>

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
          {fieldErrors.hospitalClinicName && (
            <p className="dpp-field-error" role="alert">{fieldErrors.hospitalClinicName}</p>
          )}
        </div>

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
          {fieldErrors.hospitalClinicHelpline && (
            <p className="dpp-field-error" role="alert">{fieldErrors.hospitalClinicHelpline}</p>
          )}
        </div>

        {/* ── Clinic address ────────────────────────────────────────────── */}
        <div className="dpp-field">
          <label htmlFor="dpp-clinicAddress" className="dpp-label">
            Clinic / hospital address
          </label>
          <textarea
            id="dpp-clinicAddress"
            className={`dpp-textarea${fieldErrors.clinicAddress ? ' is-invalid' : ''}`}
            value={profile.clinicAddress ?? ''}
            onChange={(e) => setField('clinicAddress', e.target.value)}
            placeholder="123 Health Street, Sydney NSW 2000"
            rows={3}
            disabled={saving}
          />
          <p className="dpp-field-hint">
            Type the address manually, or use the Google Maps picker below to
            select the exact location and auto-fill this field.
            You can edit the address text after selecting a map location.
          </p>
          {fieldErrors.clinicAddress && (
            <p className="dpp-field-error" role="alert">{fieldErrors.clinicAddress}</p>
          )}
        </div>

        {/* Map location status indicator */}
        {hasMapLocation && (
          <div className="dpp-map-location-badge" aria-live="polite">
            <span aria-hidden="true">📍</span>
            <span>
              Map location saved ({profile.clinicAddressLat.toFixed(5)},{' '}
              {profile.clinicAddressLng.toFixed(5)}).{' '}
              {profile.clinicAddressMapUrl && (
                <a
                  href={profile.clinicAddressMapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="dpp-map-link"
                >
                  View on Google Maps ↗
                </a>
              )}
            </span>
          </div>
        )}

        {/* Map picker toggle */}
        <div className="dpp-map-toggle-row">
          <button
            type="button"
            className="dpp-map-toggle-btn"
            onClick={() => setShowMap((v) => !v)}
            aria-expanded={showMap}
            aria-controls="dpp-map-picker"
            disabled={saving}
          >
            {showMap ? '▲ Hide map' : '🗺️ Select location on Google Maps'}
          </button>
        </div>

        {/* Map picker panel */}
        {showMap && (
          <div
            id="dpp-map-picker"
            className="dpp-map-picker-panel"
            aria-label="Google Maps location picker"
          >
            <GoogleMapPicker
              initialLat={profile.clinicAddressLat}
              initialLng={profile.clinicAddressLng}
              onLocationSelect={handleLocationSelect}
            />
          </div>
        )}

        {/* ── Form controls ─────────────────────────────────────────────── */}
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

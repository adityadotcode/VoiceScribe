/**
 * GoogleMapPicker.jsx
 *
 * Interactive Google Maps location picker for the doctor profile page.
 *
 * The doctor can click anywhere on the map or drag the marker to select
 * the exact clinic/hospital location.  After selection, the Google
 * Geocoder API is called to obtain a human-readable address from the
 * coordinates (reverse geocoding).  The parent receives:
 *
 *   onLocationSelect({ lat, lng, address })   — location chosen / updated
 *   onLocationSelect(null)                    — location cleared
 *
 * Design decisions
 * ─────────────────
 * • The API key is read from import.meta.env.VITE_GOOGLE_MAPS_API_KEY.
 *   If the key is absent the component renders a clear configuration
 *   message instead of silently pretending the map works.  Manual address
 *   entry on DoctorProfilePage continues to function in that case.
 *
 * • The Maps JS API script is loaded lazily (only when this component
 *   mounts) to avoid adding the third-party script to pages that never
 *   open the picker.
 *
 * • The component accepts an optional _mapsApiOverride prop for unit
 *   testing without a real Maps API key or DOM environment.
 *
 * Required Google Cloud APIs (enable in Cloud Console):
 *   - Maps JavaScript API
 *   - Geocoding API
 *
 * Recommended API key restrictions:
 *   - Application restriction: HTTP referrers (web)
 *   - Referrer: your production domain + localhost for dev
 *   - API restriction: Maps JavaScript API, Geocoding API only
 */

import { useEffect, useRef, useState } from 'react';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';

// Default map centre — Sydney, Australia (a sensible default for this app)
const DEFAULT_LAT = -33.8688;
const DEFAULT_LNG =  151.2093;
const DEFAULT_ZOOM = 13;

// ---------------------------------------------------------------------------
// Script loader — loads the Maps JS API once per page and resolves when ready
// ---------------------------------------------------------------------------

let _scriptPromise = null;

function loadMapsScript(apiKey) {
  if (_scriptPromise) return _scriptPromise;

  _scriptPromise = new Promise((resolve, reject) => {
    // Already loaded (e.g. hot-reload)
    if (window.google?.maps) {
      resolve(window.google.maps);
      return;
    }

    const callbackName = '__voicescribe_maps_ready__';
    window[callbackName] = () => {
      resolve(window.google.maps);
      delete window[callbackName];
    };

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&callback=${callbackName}&loading=async`;
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      _scriptPromise = null; // allow retry
      reject(new Error('Failed to load Google Maps script. Check your API key and network.'));
    };
    document.head.appendChild(script);
  });

  return _scriptPromise;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * @param {object}   props
 * @param {number|null} props.initialLat   — pre-select a location on open
 * @param {number|null} props.initialLng
 * @param {function} props.onLocationSelect   — called with {lat,lng,address} or null
 * @param {object}   [props._mapsApiOverride] — inject a mock Maps API for tests
 */
export default function GoogleMapPicker({
  initialLat,
  initialLng,
  onLocationSelect,
  _mapsApiOverride,
}) {
  const mapDivRef   = useRef(null);
  const mapRef      = useRef(null);
  const markerRef   = useRef(null);
  const geocoderRef = useRef(null);

  const [loadState, setLoadState] = useState('idle'); // 'idle'|'loading'|'ready'|'error'
  const [loadError, setLoadError] = useState('');
  const [status,    setStatus]    = useState('');     // reverse-geocode feedback

  const hasKey = Boolean(MAPS_API_KEY) || Boolean(_mapsApiOverride);

  // --------------------------------------------------------------------------
  // Load + initialise the map
  // --------------------------------------------------------------------------
  useEffect(() => {
    if (!hasKey) return; // no key → show config message, skip loading

    setLoadState('loading');
    setLoadError('');

    const getApi = _mapsApiOverride
      ? Promise.resolve(_mapsApiOverride)
      : loadMapsScript(MAPS_API_KEY);

    let cancelled = false;

    getApi
      .then((mapsApi) => {
        if (cancelled || !mapDivRef.current) return;

        // Centre: use the pre-selected location when available
        const centre = (initialLat != null && initialLng != null)
          ? { lat: initialLat, lng: initialLng }
          : { lat: DEFAULT_LAT, lng: DEFAULT_LNG };

        const map = new mapsApi.Map(mapDivRef.current, {
          center:            centre,
          zoom:              DEFAULT_ZOOM,
          streetViewControl: false,
          mapTypeControl:    false,
          fullscreenControl: false,
        });

        const marker = new mapsApi.Marker({
          map,
          position:  (initialLat != null && initialLng != null) ? centre : null,
          draggable: true,
          title:     'Clinic / hospital location',
          // Only visible when a position has been set
          visible:   (initialLat != null && initialLng != null),
        });

        const geocoder = new mapsApi.Geocoder();

        mapRef.current      = map;
        markerRef.current   = marker;
        geocoderRef.current = geocoder;

        setLoadState('ready');

        // ── Map click: move marker + reverse-geocode ─────────────────────
        map.addListener('click', (e) => {
          const lat = e.latLng.lat();
          const lng = e.latLng.lng();
          marker.setPosition(e.latLng);
          marker.setVisible(true);
          reverseGeocode(geocoder, lat, lng);
        });

        // ── Marker drag-end: reverse-geocode new position ────────────────
        marker.addListener('dragend', (e) => {
          const lat = e.latLng.lat();
          const lng = e.latLng.lng();
          reverseGeocode(geocoder, lat, lng);
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadState('error');
        setLoadError(err.message ?? 'Failed to load Google Maps.');
      });

    return () => { cancelled = true; };
    // We intentionally only run this on mount — the map is initialised once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --------------------------------------------------------------------------
  // Reverse geocoding
  // --------------------------------------------------------------------------
  function reverseGeocode(geocoder, lat, lng) {
    setStatus('Obtaining address…');

    geocoder.geocode({ location: { lat, lng } }, (results, status) => {
      if (status === 'OK' && results && results[0]) {
        const address = results[0].formatted_address;
        setStatus('');
        onLocationSelect({ lat, lng, address });
      } else {
        // Geocoding failed — still report coordinates, leave address blank
        setStatus('Could not obtain address — coordinates saved. You can type the address manually.');
        onLocationSelect({ lat, lng, address: '' });
      }
    });
  }

  // --------------------------------------------------------------------------
  // Clear location
  // --------------------------------------------------------------------------
  function handleClear() {
    if (markerRef.current) {
      markerRef.current.setVisible(false);
      markerRef.current.setPosition(null);
    }
    setStatus('');
    onLocationSelect(null);
  }

  // --------------------------------------------------------------------------
  // Render: no API key configured
  // --------------------------------------------------------------------------
  if (!hasKey) {
    return (
      <div className="gmp-no-key" role="status" aria-label="Google Maps not configured">
        <span className="gmp-no-key-icon" aria-hidden="true">🗺️</span>
        <p className="gmp-no-key-title">Google Maps not configured</p>
        <p className="gmp-no-key-body">
          Set <code>VITE_GOOGLE_MAPS_API_KEY</code> in your <code>.env</code> file
          and restart the dev server to enable the interactive map picker.
          You can still type the clinic address manually in the field above.
        </p>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // Render: loading / error / map
  // --------------------------------------------------------------------------
  return (
    <div className="gmp-wrapper">
      {loadState === 'loading' && (
        <div className="gmp-loading" aria-live="polite">
          Loading map…
        </div>
      )}

      {loadState === 'error' && (
        <div className="gmp-error" role="alert">
          <strong>Map unavailable:</strong> {loadError}
          <br />
          You can still type the clinic address manually in the field above.
        </div>
      )}

      {/* The map div — always in the DOM once the key is present so the Maps
          SDK can mount into it.  Hidden via CSS while loading. */}
      <div
        ref={mapDivRef}
        className={`gmp-map-canvas${loadState === 'ready' ? '' : ' gmp-map-hidden'}`}
        aria-label="Select clinic location on map"
        role="application"
      />

      {loadState === 'ready' && (
        <div className="gmp-controls">
          <p className="gmp-hint">
            Click the map or drag the marker to select your clinic location.
            The address field will be populated automatically and can be edited.
          </p>
          {status && (
            <p className="gmp-status" aria-live="polite">{status}</p>
          )}
          <button
            type="button"
            className="gmp-clear-btn"
            onClick={handleClear}
          >
            ✕ Clear selected location
          </button>
        </div>
      )}
    </div>
  );
}

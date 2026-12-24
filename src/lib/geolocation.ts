import { apiFetch } from './api';

export const GOOD_GPS_ACCURACY_M = 15;
export const POOR_GPS_ACCURACY_M = 30;

export type GpsAccuracyLevel = 'high' | 'moderate' | 'poor';

export interface GpsReading {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
  level: GpsAccuracyLevel;
}

export type GpsErrorCode =
  | 'unsupported'
  | 'insecure_context'
  | 'permission_denied'
  | 'unavailable'
  | 'timeout'
  | 'unknown';

export interface GpsErrorInfo {
  code: GpsErrorCode;
  message: string;
}

export function classifyGpsAccuracy(accuracyM: number): GpsAccuracyLevel {
  if (!Number.isFinite(accuracyM) || accuracyM < 0) return 'poor';
  if (accuracyM <= GOOD_GPS_ACCURACY_M) return 'high';
  if (accuracyM <= POOR_GPS_ACCURACY_M) return 'moderate';
  return 'poor';
}

export function parseCoordInput(
  raw: string | number | null | undefined,
  min: number,
  max: number
): number | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

export function requestHighAccuracyLocation(timeoutMs = 15000): Promise<GpsReading> {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined') {
      const host = window.location.hostname;
      const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      if (!window.isSecureContext && !isLocal) {
        reject({
          code: 'insecure_context',
          message: 'High-accuracy GPS requires HTTPS. Open this site over https:// and try again.',
        } satisfies GpsErrorInfo);
        return;
      }
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({
        code: 'unsupported',
        message: 'Browser geolocation is not supported on this device.',
      } satisfies GpsErrorInfo);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(7));
        const lng = Number(pos.coords.longitude.toFixed(7));
        const accuracy = Number(pos.coords.accuracy.toFixed(1));
        resolve({
          latitude: lat,
          longitude: lng,
          accuracy,
          timestamp: pos.timestamp || Date.now(),
          level: classifyGpsAccuracy(accuracy),
        });
      },
      (err) => {
        let info: GpsErrorInfo;
        switch (err.code) {
          case err.PERMISSION_DENIED:
            info = {
              code: 'permission_denied',
              message:
                'Location permission was denied. Enable location access for this site in your browser or device settings, then click Retry Location.',
            };
            break;
          case err.POSITION_UNAVAILABLE:
            info = {
              code: 'unavailable',
              message:
                'Location is unavailable. Make sure GPS / Location Services are turned on for this device, then click Retry Location.',
            };
            break;
          case err.TIMEOUT:
            info = {
              code: 'timeout',
              message:
                'GPS signal timed out while acquiring a high-accuracy fix. Move to an open area away from thick canopy or walls and click Retry Location.',
            };
            break;
          default:
            info = {
              code: 'unknown',
              message: err.message
                ? `Could not detect GPS location: ${err.message}`
                : 'Could not detect GPS location. Check device GPS settings and try again.',
            };
        }
        reject(info);
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 0,
      }
    );
  });
}

export async function reverseGeocodeLocation(
  lat: number,
  lng: number,
  signal?: AbortSignal
): Promise<{ address: string | null; unavailableReason?: string }> {
  try {
    const res = await apiFetch<{ address: string | null; provider: string | null }>(
      `/api/geo/reverse-geocode?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`,
      { signal }
    );
    if (res && typeof res.address === 'string' && res.address.trim()) {
      return { address: res.address.trim() };
    }
    return {
      address: null,
      unavailableReason: 'Reverse geocoding returned no address for these coordinates. You may enter a readable location manually.',
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { address: null };
    }
    return {
      address: null,
      unavailableReason: 'Could not look up a readable address right now. Original GPS coordinates are kept; you can type the location manually.',
    };
  }
}

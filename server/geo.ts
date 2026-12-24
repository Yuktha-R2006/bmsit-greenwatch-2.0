import fs from 'fs';
import path from 'path';
import { GEOJSON_DIR } from './paths.ts';

export interface LatLng {
  lat: number;
  lng: number;
}

const DEFAULT_BOUNDARY_PATH = path.join(GEOJSON_DIR, 'campus_boundary.geojson');
const DEFAULT_BUILDINGS_PATH = path.join(GEOJSON_DIR, 'campus_buildings.geojson');
const DEFAULT_ROADS_PATH = path.join(GEOJSON_DIR, 'campus_roads.geojson');

export function readGeoJsonFile(filename: 'campus_boundary.geojson' | 'campus_buildings.geojson' | 'campus_roads.geojson') {
  const safePath = path.resolve(GEOJSON_DIR, filename);
  if (!safePath.startsWith(GEOJSON_DIR + path.sep)) {
    throw new Error('Invalid GeoJSON path');
  }
  if (!fs.existsSync(safePath)) {
    return { type: 'FeatureCollection', features: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(safePath, 'utf8'));
  } catch {
    return { type: 'FeatureCollection', features: [] };
  }
}

export function writeGeoJsonFile(
  filename: 'campus_boundary.geojson' | 'campus_buildings.geojson' | 'campus_roads.geojson',
  geojson: unknown
) {
  const safePath = path.resolve(GEOJSON_DIR, filename);
  if (!safePath.startsWith(GEOJSON_DIR + path.sep)) {
    throw new Error('Invalid GeoJSON path');
  }
  fs.writeFileSync(safePath, JSON.stringify(geojson, null, 2), 'utf8');
}

export function haversineDistanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function isPointInGeometry(lat: number, lng: number, geometry: { type: string; coordinates: any }): boolean {
  if (!geometry) return false;
  if (geometry.type === 'Polygon') {
    const outer = geometry.coordinates?.[0];
    if (!Array.isArray(outer)) return false;
    return pointInRing(lng, lat, outer);
  }
  if (geometry.type === 'MultiPolygon') {
    return (geometry.coordinates || []).some((poly: number[][][]) => poly[0] && pointInRing(lng, lat, poly[0]));
  }
  return false;
}

export function isInsideCampusBoundary(lat: number, lng: number): boolean {
  if (!fs.existsSync(DEFAULT_BOUNDARY_PATH)) return true;
  try {
    const fc = JSON.parse(fs.readFileSync(DEFAULT_BOUNDARY_PATH, 'utf8'));
    const features = Array.isArray(fc?.features) ? fc.features : [];
    if (features.length === 0) return true;
    return features.some((f: any) => isPointInGeometry(lat, lng, f.geometry));
  } catch {
    return true;
  }
}

export function ensureDefaultBuildingsAndRoadsExist() {
  if (!fs.existsSync(DEFAULT_BUILDINGS_PATH)) {
    writeGeoJsonFile('campus_buildings.geojson', { type: 'FeatureCollection', features: [] });
  }
  if (!fs.existsSync(DEFAULT_ROADS_PATH)) {
    writeGeoJsonFile('campus_roads.geojson', { type: 'FeatureCollection', features: [] });
  }
}

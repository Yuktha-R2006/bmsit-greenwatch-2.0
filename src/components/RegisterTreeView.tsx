import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Compass,
  Leaf,
  Loader2,
  MapPin,
  QrCode,
  RotateCcw,
  Ruler,
  ShieldAlert,
  Sparkles,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { apiFetch, resolveApiUrl } from '../lib/api';
import {
  classifyGpsAccuracy,
  GOOD_GPS_ACCURACY_M,
  parseCoordInput,
  POOR_GPS_ACCURACY_M,
  requestHighAccuracyLocation,
  reverseGeocodeLocation,
  type GpsErrorInfo,
  type GpsReading,
} from '../lib/geolocation';
import { optimizeTreeImageForUpload } from '../lib/imageResize';
import { saveOfflineDraft } from '../lib/offlineDb';
import {
  HEALTH_RUBRIC,
  type AIHealthReport,
  type Species,
  type User,
  type Zone,
} from '../types';
import { CameraCaptureModal } from './CameraCaptureModal';
import { MobileQRModal } from './MobileQRModal';

interface SelectedFieldPhoto {
  id: string;
  file: File;
  previewUrl: string;
  category: string;
}

const PHOTO_CATEGORIES = [
  { value: 'full_tree', label: 'Full tree' },
  { value: 'leaves', label: 'Leaves' },
  { value: 'branches_crown', label: 'Branches & crown' },
  { value: 'trunk_bark', label: 'Trunk & bark' },
  { value: 'base_roots', label: 'Base & roots' },
  { value: 'additional', label: 'Additional' },
];

const MAX_FIELD_AI_PHOTOS = 6;

function isValidIdentifiedName(val: string | null | undefined): boolean {
  if (!val) return false;
  const norm = val.trim().toLowerCase();
  if (!norm) return false;
  return ![
    'unknown',
    'unable to identify clearly',
    'not clearly identifiable',
    'unidentified',
    'n/a',
    'none',
  ].includes(norm);
}

function normalizeSpeciesText(val: string): string {
  return val
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(sp|spp|var|subsp|cf|aff|l|linn)\.?$/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBinomial(scientific: string): string {
  const words = normalizeSpeciesText(scientific).split(' ').filter(Boolean);
  return words.length >= 2 ? `${words[0]} ${words[1]}` : words[0] || '';
}

function findMatchingSpecies(
  speciesList: Species[],
  detectedCommon: string,
  detectedScientific: string
): Species | null {
  const sciValid = isValidIdentifiedName(detectedScientific);
  const comValid = isValidIdentifiedName(detectedCommon);
  if (!sciValid && !comValid) return null;

  const sciNorm = sciValid ? normalizeSpeciesText(detectedScientific) : '';
  const sciBinomial = sciValid ? extractBinomial(detectedScientific) : '';
  const comAliases = comValid
    ? detectedCommon
        .split(/[/,;]+|\(([^)]+)\)/)
        .map((s) => normalizeSpeciesText(s || ''))
        .filter((s) => s.length >= 3)
    : [];

  // 1. Exact normalized scientific name
  if (sciNorm) {
    const exactSci = speciesList.find((s) => normalizeSpeciesText(s.scientific_name) === sciNorm);
    if (exactSci) return exactSci;
  }

  // 2. Exact genus + species binomial match (handles author suffixes like "Mangifera indica L.")
  if (sciBinomial && sciBinomial.includes(' ')) {
    const binMatch = speciesList.find((s) => extractBinomial(s.scientific_name) === sciBinomial);
    if (binMatch) return binMatch;
  }

  // 3. Exact normalized common name (or alias inside slash/comma/parenthetical)
  if (comAliases.length > 0) {
    for (const alias of comAliases) {
      const exactCom = speciesList.find((s) => {
        const sAliases = s.common_name
          .split(/[/,;]+|\(([^)]+)\)/)
          .map((x) => normalizeSpeciesText(x || ''))
          .filter(Boolean);
        return sAliases.includes(alias);
      });
      if (exactCom) return exactCom;
    }
  }

  // 4. Whole-word boundary containment on common name (>= 4 chars) to avoid false matches like "ash" -> "ashoka"
  if (comAliases.length > 0) {
    const partialCom = speciesList.find((s) => {
      const target = normalizeSpeciesText(s.common_name);
      if (target.length < 4) return false;
      const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const targetRx = new RegExp(`\\b${escapedTarget}\\b`, 'i');
      return comAliases.some((alias) => {
        if (targetRx.test(alias)) return true;
        if (alias.length < 4) return false;
        const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escapedAlias}\\b`, 'i').test(target);
      });
    });
    if (partialCom) return partialCom;
  }

  return null;
}

const CUSTOM_SPECIES_VALUE = '__custom__';

function getScoreBadgeColor(score: number | null): string {
  if (score === null) return '#64748B';
  return HEALTH_RUBRIC.find((r) => r.score === Math.round(score))?.color || '#14532D';
}

// Used ONLY as the initial visual viewport center for the campus map when no GPS fix exists yet.
// Never saved as a tree's coordinates or substituted when GPS detection fails.
const BMSIT_VIEWPORT_CENTER: [number, number] = [13.1337434, 77.5681741];

function featureCentroid(feature: any): [number, number] | null {
  const geom = feature?.geometry;
  if (!geom) return null;
  if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
    return [geom.coordinates[1], geom.coordinates[0]];
  }
  const ring =
    geom.type === 'Polygon'
      ? geom.coordinates?.[0]
      : geom.type === 'MultiPolygon'
        ? geom.coordinates?.[0]?.[0]
        : null;
  if (!Array.isArray(ring) || ring.length === 0) return null;
  let latSum = 0;
  let lngSum = 0;
  for (const pt of ring) {
    lngSum += pt[0];
    latSum += pt[1];
  }
  return [latSum / ring.length, lngSum / ring.length];
}

interface RegisterTreeViewProps {
  user: User;
  speciesList: Species[];
  zones: Zone[];
  initialCoords?: { lat: number; lng: number } | null;
  isOnline: boolean;
  realtimeTick?: number;
  onSuccess: () => void;
  onOfflineSaved: () => void;
}

export const RegisterTreeView: React.FC<RegisterTreeViewProps> = ({
  user,
  speciesList,
  zones,
  initialCoords,
  isOnline,
  realtimeTick = 0,
  onSuccess,
  onOfflineSaved,
}) => {
  const miniMapEl = useRef<HTMLDivElement | null>(null);
  const miniMapRef = useRef<L.Map | null>(null);
  const pinMarkerRef = useRef<L.Marker | null>(null);
  const miniOsmRef = useRef<L.TileLayer | null>(null);
  const miniSatRef = useRef<L.TileLayer | null>(null);

  const [miniBaseLayer, setMiniBaseLayer] = useState<'street' | 'satellite'>('satellite');
  const [nextCode, setNextCode] = useState('BMS-0001');
  const [physicalTagNo, setPhysicalTagNo] = useState('');
  const [speciesSearch, setSpeciesSearch] = useState('');
  const [speciesId, setSpeciesId] = useState<string>('');
  const [customSpeciesCommon, setCustomSpeciesCommon] = useState<string>('');
  const [customSpeciesScientific, setCustomSpeciesScientific] = useState<string>('');
  const [zoneId, setZoneId] = useState<string>('');
  const [latitude, setLatitude] = useState<number | null>(initialCoords ? Number(initialCoords.lat.toFixed(7)) : null);
  const [longitude, setLongitude] = useState<number | null>(initialCoords ? Number(initialCoords.lng.toFixed(7)) : null);
  const [gpsAccuracy, setGpsAccuracy] = useState<string>('');
  const [locationAddress, setLocationAddress] = useState<string>('');
  const [gpsSource, setGpsSource] = useState<'gps' | 'map' | 'manual' | null>(initialCoords ? 'map' : null);
  const [gpsLoading, setGpsLoading] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<GpsErrorInfo | null>(null);
  const [poorAccuracyReading, setPoorAccuracyReading] = useState<GpsReading | null>(null);
  const [geocoding, setGeocoding] = useState<boolean>(false);
  const [geocodeNotice, setGeocodeNotice] = useState<string | null>(null);
  const geocodeAbortRef = useRef<AbortController | null>(null);
  const [girthCm, setGirthCm] = useState<string>('');
  const [heightM, setHeightM] = useState<string>('');
  const [canopyM, setCanopyM] = useState<string>('');
  const [healthScore, setHealthScore] = useState<number>(5);
  const [status, setStatus] = useState<'Alive' | 'Newly Planted' | 'Dead' | 'Felled' | 'Missing'>('Alive');
  const [conditionNotes, setConditionNotes] = useState('');
  const [surveyDate, setSurveyDate] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [surveyorName, setSurveyorName] = useState(user.name);
  const [photos, setPhotos] = useState<SelectedFieldPhoto[]>([]);
  const photosRef = useRef<SelectedFieldPhoto[]>([]);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [photoBusy, setPhotoBusy] = useState(false);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<{ report: AIHealthReport; model: string; analyzedAt: string } | null>(null);
  const [aiAppliedScore, setAiAppliedScore] = useState(false);
  const [aiAppliedSpecies, setAiAppliedSpecies] = useState(false);
  const [speciesManuallySelected, setSpeciesManuallySelected] = useState(false);
  const [entryMode, setEntryMode] = useState<'quick' | 'manual'>('quick');
  const autoGpsTriggeredRef = useRef(false);
  const lastAutoNoteRef = useRef<string>('');
  const [aiFilledFields, setAiFilledFields] = useState<{
    girth: boolean;
    height: boolean;
    canopy: boolean;
    species: boolean;
  }>({ girth: false, height: false, canopy: false, species: false });
  const [autoFillNotice, setAutoFillNotice] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);

  const [insideCampus, setInsideCampus] = useState<boolean>(true);
  const [nearbyDuplicates, setNearbyDuplicates] = useState<{ tree_code: string; distance_m: number }[]>([]);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [landmarks, setLandmarks] = useState<{ name: string; lat: number; lng: number }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  useEffect(() => {
    return () => {
      photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      geocodeAbortRef.current?.abort();
    };
  }, []);

  const usingCustomSpecies = speciesId === CUSTOM_SPECIES_VALUE;

  const selectedSpecies = useMemo(
    () => (speciesId && speciesId !== CUSTOM_SPECIES_VALUE ? speciesList.find((s) => s.id === Number(speciesId)) || null : null),
    [speciesList, speciesId]
  );

  const filteredSpecies = useMemo(() => {
    const q = speciesSearch.trim().toLowerCase();
    if (!q) return speciesList;
    return speciesList.filter(
      (s) => s.common_name.toLowerCase().includes(q) || s.scientific_name.toLowerCase().includes(q)
    );
  }, [speciesList, speciesSearch]);

  // Automatic Diameter = Girth / pi
  const computedDiameter = useMemo(() => {
    const g = parseFloat(girthCm);
    if (!Number.isFinite(g) || g <= 0) return '0.00';
    return (g / Math.PI).toFixed(2);
  }, [girthCm]);

  // Fetch next BMS-000X tree code when online or on real-time inventory updates
  useEffect(() => {
    if (!isOnline) {
      setNextCode('OFFLINE-DRAFT');
      return;
    }
    apiFetch<{ next_code: string }>('/api/trees/next-code')
      .then((r) => setNextCode(r.next_code))
      .catch(() => {});
  }, [isOnline, realtimeTick]);

  // Validate coordinates against campus boundary & 1m duplicate check
  useEffect(() => {
    if (!isOnline || latitude === null || longitude === null) {
      if (latitude === null || longitude === null) {
        setInsideCampus(true);
        setNearbyDuplicates([]);
      }
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<{
        insideCampus: boolean;
        suggestedZoneId: number | null;
        nearbyDuplicates: { tree_code: string; distance_m: number }[];
      }>('/api/trees/validate-location', {
        method: 'POST',
        body: JSON.stringify({ latitude, longitude }),
      })
        .then((res) => {
          setInsideCampus(res.insideCampus);
          setNearbyDuplicates(res.nearbyDuplicates || []);
          if (!zoneId && res.suggestedZoneId) {
            setZoneId(String(res.suggestedZoneId));
          }
        })
        .catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [latitude, longitude, isOnline, zoneId]);

  // Sync initialCoords when user explicitly picks a tree location from the main map
  useEffect(() => {
    if (initialCoords) {
      const lat = Number(initialCoords.lat.toFixed(7));
      const lng = Number(initialCoords.lng.toFixed(7));
      setLatitude(lat);
      setLongitude(lng);
      setGpsSource('map');
      setGpsError(null);
      setPoorAccuracyReading(null);
      setGpsStatus('Location selected directly on campus map.');
      void triggerReverseGeocode(lat, lng);
    }
  }, [initialCoords]);

  // Load named campus landmarks once on mount so the jump dropdown works in both Quick and Manual modes
  useEffect(() => {
    if (!isOnline) return;
    let active = true;
    fetch(resolveApiUrl('/api/geojson/buildings'))
      .then((r) => r.json())
      .then((buildingsGeo) => {
        if (!active || !buildingsGeo?.features) return;
        const namedLandmarks: { name: string; lat: number; lng: number }[] = [];
        const seenNames = new Set<string>();
        for (const feature of buildingsGeo.features) {
          const name = feature?.properties?.name;
          if (name && !['Campus Building', 'Campus Gate', 'BMSIT'].includes(name) && !seenNames.has(name)) {
            const c = featureCentroid(feature);
            if (c) {
              seenNames.add(name);
              namedLandmarks.push({ name: String(name), lat: Number(c[0].toFixed(7)), lng: Number(c[1].toFixed(7)) });
            }
          }
        }
        setLandmarks(namedLandmarks.sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOnline]);

  // Mini draggable pin map with full verified BMSIT campus GeoJSON context
  useEffect(() => {
    if (entryMode !== 'manual' || !miniMapEl.current || miniMapRef.current) return;

    const campusMaxBounds = L.latLngBounds([13.128, 77.561], [13.140, 77.575]);
    const initialCenter: [number, number] =
      latitude !== null && longitude !== null ? [latitude, longitude] : BMSIT_VIEWPORT_CENTER;
    const map = L.map(miniMapEl.current, {
      center: initialCenter,
      zoom: latitude !== null && longitude !== null ? 18 : 17,
      minZoom: 15,
      maxZoom: 20,
      maxBounds: campusMaxBounds,
      maxBoundsViscosity: 0.85,
    });

    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap',
    });
    const sat = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxNativeZoom: 18,
        maxZoom: 20,
        attribution: 'Tiles &copy; Esri',
      }
    );
    sat.addTo(map);
    miniOsmRef.current = osm;
    miniSatRef.current = sat;

    Promise.all([
      fetch(resolveApiUrl('/api/geojson/boundary')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/roads')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/buildings')).then((r) => r.json()),
    ])
      .then(([boundaryGeo, roadsGeo, buildingsGeo]) => {
        if (!miniMapRef.current) return;

        L.geoJSON(roadsGeo, {
          style: { color: '#CBD5E1', weight: 1.5, opacity: 0.7 },
        }).addTo(map);

        L.geoJSON(boundaryGeo, {
          style: { color: '#22C55E', weight: 2.5, fillColor: '#22C55E', fillOpacity: 0.06, dashArray: '6 4' },
        }).addTo(map);

        const namedLandmarks: { name: string; lat: number; lng: number }[] = [];
        const seenNames = new Set<string>();

        L.geoJSON(buildingsGeo, {
          pointToLayer: (_f, latlng) =>
            L.circleMarker(latlng, {
              radius: 4,
              fillColor: '#0F172A',
              color: '#FFFFFF',
              weight: 1.5,
              fillOpacity: 0.9,
            }),
          style: { color: '#E2E8F0', weight: 1.2, fillColor: '#1E293B', fillOpacity: 0.35 },
          onEachFeature: (feature, layer) => {
            const name = feature?.properties?.name;
            if (name && !['Campus Building', 'Campus Gate', 'BMSIT'].includes(name)) {
              layer.bindTooltip(String(name), { direction: 'center', className: 'bmsit-building-label' });
              if (!seenNames.has(name)) {
                const c = featureCentroid(feature);
                if (c) {
                  seenNames.add(name);
                  namedLandmarks.push({ name, lat: Number(c[0].toFixed(7)), lng: Number(c[1].toFixed(7)) });
                }
              }
            }
          },
        }).addTo(map);

        setLandmarks(namedLandmarks.sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch(() => {});

    for (const z of zones) {
      if (!z.boundary_geojson) continue;
      try {
        L.geoJSON(JSON.parse(z.boundary_geojson), {
          style: { color: z.color || '#166534', weight: 1, fillOpacity: 0.05 },
        })
          .bindTooltip(`${z.code}: ${z.name}`, { sticky: true })
          .addTo(map);
      } catch {
        // ignore invalid polygon
      }
    }

    const createPinMarker = (lat: number, lng: number) => {
      const pinIcon = L.divIcon({
        className: 'custom-tree-pin',
        html: `<div style="width:22px;height:22px;border-radius:9999px;background:#14532D;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const marker = L.marker([lat, lng], { draggable: true, icon: pinIcon }).addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        const nextLat = Number(pos.lat.toFixed(7));
        const nextLng = Number(pos.lng.toFixed(7));
        setLatitude(nextLat);
        setLongitude(nextLng);
        setGpsAccuracy('');
        setGpsSource('map');
        setGpsError(null);
        setPoorAccuracyReading(null);
        setGpsStatus('Location adjusted manually on campus map.');
        void triggerReverseGeocode(nextLat, nextLng);
      });
      return marker;
    };

    if (latitude !== null && longitude !== null) {
      pinMarkerRef.current = createPinMarker(latitude, longitude);
    }

    map.on('click', (e: L.LeafletMouseEvent) => {
      const nextLat = Number(e.latlng.lat.toFixed(7));
      const nextLng = Number(e.latlng.lng.toFixed(7));
      if (pinMarkerRef.current) {
        pinMarkerRef.current.setLatLng(e.latlng);
      } else {
        pinMarkerRef.current = createPinMarker(nextLat, nextLng);
      }
      setLatitude(nextLat);
      setLongitude(nextLng);
      setGpsAccuracy('');
      setGpsSource('map');
      setGpsError(null);
      setPoorAccuracyReading(null);
      setGpsStatus('Location pinned manually on campus map.');
      void triggerReverseGeocode(nextLat, nextLng);
    });

    miniMapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    if (miniMapEl.current) ro.observe(miniMapEl.current);

    return () => {
      ro.disconnect();
      map.remove();
      miniMapRef.current = null;
      pinMarkerRef.current = null;
      miniOsmRef.current = null;
      miniSatRef.current = null;
    };
  }, [entryMode]);

  // Auto-detect GPS once when entering Quick Photo Log mode (unless coordinates were passed from map)
  useEffect(() => {
    if (entryMode === 'quick' && !autoGpsTriggeredRef.current && !initialCoords) {
      autoGpsTriggeredRef.current = true;
      handleUseMyLocation();
    }
  }, [entryMode, initialCoords]);

  useEffect(() => {
    const map = miniMapRef.current;
    if (!map || !miniOsmRef.current || !miniSatRef.current) return;
    if (miniBaseLayer === 'satellite') {
      if (map.hasLayer(miniOsmRef.current)) map.removeLayer(miniOsmRef.current);
      if (!map.hasLayer(miniSatRef.current)) miniSatRef.current.addTo(map);
    } else {
      if (map.hasLayer(miniSatRef.current)) map.removeLayer(miniSatRef.current);
      if (!map.hasLayer(miniOsmRef.current)) miniOsmRef.current.addTo(map);
    }
  }, [miniBaseLayer]);

  useEffect(() => {
    const map = miniMapRef.current;
    if (!map) return;
    if (latitude === null || longitude === null) {
      if (pinMarkerRef.current) {
        map.removeLayer(pinMarkerRef.current);
        pinMarkerRef.current = null;
      }
      return;
    }
    if (pinMarkerRef.current) {
      pinMarkerRef.current.setLatLng([latitude, longitude]);
    } else {
      const pinIcon = L.divIcon({
        className: 'custom-tree-pin',
        html: `<div style="width:22px;height:22px;border-radius:9999px;background:#14532D;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const marker = L.marker([latitude, longitude], { draggable: true, icon: pinIcon }).addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        const nextLat = Number(pos.lat.toFixed(7));
        const nextLng = Number(pos.lng.toFixed(7));
        setLatitude(nextLat);
        setLongitude(nextLng);
        setGpsAccuracy('');
        setGpsSource('map');
        setGpsError(null);
        setPoorAccuracyReading(null);
        setGpsStatus('Location adjusted manually on campus map.');
        void triggerReverseGeocode(nextLat, nextLng);
      });
      pinMarkerRef.current = marker;
    }
    map.panTo([latitude, longitude]);
  }, [latitude, longitude]);

  async function triggerReverseGeocode(lat: number, lng: number) {
    geocodeAbortRef.current?.abort();
    if (!navigator.onLine) {
      setGeocodeNotice('Offline: readable address lookup unavailable. Original GPS coordinates are kept.');
      return;
    }
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    setGeocoding(true);
    setGeocodeNotice(null);
    const result = await reverseGeocodeLocation(lat, lng, controller.signal);
    if (controller.signal.aborted) return;
    setGeocoding(false);
    if (result.address) {
      setLocationAddress(result.address);
      setGeocodeNotice(null);
    } else if (result.unavailableReason) {
      setGeocodeNotice(result.unavailableReason);
    }
  }

  function applyGpsReading(reading: GpsReading, forced = false) {
    setLatitude(reading.latitude);
    setLongitude(reading.longitude);
    setGpsAccuracy(String(reading.accuracy));
    setGpsSource('gps');
    setGpsError(null);
    setPoorAccuracyReading(null);
    if (reading.level === 'high') {
      setGpsStatus(`High-accuracy GPS locked (±${reading.accuracy} m).`);
    } else if (reading.level === 'moderate') {
      setGpsStatus(`GPS locked with moderate accuracy (±${reading.accuracy} m). You may retry in open sky for a tighter fix.`);
    } else {
      setGpsStatus(
        forced
          ? `Using low-accuracy GPS reading (±${reading.accuracy} m) as requested. Consider retrying outdoors for better precision.`
          : `GPS accuracy is poor (±${reading.accuracy} m).`
      );
    }
    void triggerReverseGeocode(reading.latitude, reading.longitude);
  }

  async function handleUseMyLocation() {
    setGpsLoading(true);
    setGpsError(null);
    setPoorAccuracyReading(null);
    setGpsStatus('Requesting high-accuracy GPS fix from your device...');

    try {
      const reading = await requestHighAccuracyLocation(15000);
      if (reading.level === 'poor') {
        setPoorAccuracyReading(reading);
        setGpsStatus(
          `GPS accuracy is too poor (±${reading.accuracy} m > ${POOR_GPS_ACCURACY_M} m) to accept automatically. Move to an open sky area and retry, or accept explicitly below.`
        );
        return;
      }
      applyGpsReading(reading, false);
    } catch (err: any) {
      const info: GpsErrorInfo =
        err && typeof err.message === 'string' && err.code
          ? err
          : { code: 'unknown', message: 'Unable to detect device GPS location. Please try again.' };
      setGpsError(info);
      setGpsStatus(null);
    } finally {
      setGpsLoading(false);
    }
  }

  async function handleAddPhotos(fileList: FileList | File[] | null) {
    if (!fileList || fileList.length === 0) return;
    setAiError(null);
    const remainingSlots = Math.max(0, MAX_FIELD_AI_PHOTOS - photos.length);
    if (remainingSlots === 0) {
      setAiError(`You can attach up to ${MAX_FIELD_AI_PHOTOS} photographs per entry.`);
      return;
    }

    const incoming = Array.from(fileList).slice(0, remainingSlots);
    setPhotoBusy(true);
    const added: SelectedFieldPhoto[] = [];
    const errors: string[] = [];

    for (let i = 0; i < incoming.length; i++) {
      try {
        const optimized = await optimizeTreeImageForUpload(incoming[i]);
        const nextIdx = photos.length + added.length;
        const defaultCategory = PHOTO_CATEGORIES[nextIdx]?.value || 'additional';
        added.push({
          id: `fp_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          file: optimized,
          previewUrl: URL.createObjectURL(optimized),
          category: defaultCategory,
        });
      } catch (err: any) {
        errors.push(err?.message || `Could not process "${incoming[i].name}".`);
      }
    }

    if (added.length > 0) {
      setPhotos((prev) => [...prev, ...added]);
      setAiAppliedScore(false);
      setAiAppliedSpecies(false);
    }
    if (errors.length > 0) {
      setAiError(errors[0]);
    }
    setPhotoBusy(false);
  }

  function handleRemovePhoto(id: string) {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  }

  function handlePhotoCategoryChange(id: string, category: string) {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, category } : p)));
  }

  function clearAllPhotos() {
    photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setPhotos([]);
    setAiResult(null);
    setAiError(null);
    setAiAppliedScore(false);
    setAiAppliedSpecies(false);
    lastAutoNoteRef.current = '';
  }

  async function handleRunAIAnalysis() {
    if (!isOnline) {
      setAiError('AI health analysis requires an internet connection. Your photos will still save offline with your draft.');
      return;
    }
    if (photos.length === 0) {
      setAiError('Capture or upload at least one clear tree photograph first.');
      return;
    }

    setAiAnalyzing(true);
    setAiError(null);
    setAutoFillNotice(null);
    setAiAppliedScore(false);
    setAiAppliedSpecies(false);

    try {
      const fd = new FormData();
      photos.forEach((p) => fd.append('photos', p.file));
      fd.append('categories', JSON.stringify(photos.map((p) => p.category)));
      // Only send species hint when the user explicitly selected one manually.
      // Never bias Gemini Vision with the default first dropdown item (e.g. African Tulip).
      if (speciesManuallySelected && selectedSpecies) {
        fd.append('common_name', selectedSpecies.common_name);
        fd.append('scientific_name', selectedSpecies.scientific_name);
      }
      const zoneObj = zones.find((z) => String(z.id) === zoneId);
      if (zoneObj) fd.append('zone_name', zoneObj.name);
      if (girthCm) fd.append('girth_cm', girthCm);
      if (heightM) fd.append('height_m', heightM);
      if (canopyM) fd.append('canopy_spread_m', canopyM);
      fd.append('status', status);

      const res = await apiFetch<{
        report?: AIHealthReport;
        model?: string;
        analyzed_at?: string;
      }>('/api/ai/analyze-tree-preview', {
        method: 'POST',
        body: fd,
      });

      const report = res?.report;
      if (!report || typeof report !== 'object') {
        setAiResult(null);
        throw new Error('AI analysis returned an incomplete response. Please try again.');
      }

      setAiResult({
        report,
        model: res.model || 'gemini-vision',
        analyzedAt: res.analyzed_at || new Date().toISOString(),
      });

      // Automatically fill ALL form details (species, dendrometry, health score, status, and condition notes)
      const filledNames: string[] = [];
      const nextFilled = { girth: false, height: false, canopy: false, species: false };

      if (report.plantIdentification) {
        const rawCommon = (report.plantIdentification.detectedCommonName || '').trim();
        const rawSci = (report.plantIdentification.detectedScientificName || '').trim();
        const hasValidId = isValidIdentifiedName(rawCommon) || isValidIdentifiedName(rawSci);

        if (hasValidId) {
          const matched = findMatchingSpecies(speciesList, rawCommon, rawSci);
          if (matched) {
            setSpeciesId(String(matched.id));
            setCustomSpeciesCommon('');
            setCustomSpeciesScientific('');
            setSpeciesManuallySelected(false);
            setAiAppliedSpecies(true);
            nextFilled.species = true;
            filledNames.push(`species (${matched.common_name})`);
          } else {
            const displayCommon = isValidIdentifiedName(rawCommon) ? rawCommon : rawSci;
            const displaySci = isValidIdentifiedName(rawSci) ? rawSci : '';
            setSpeciesId(CUSTOM_SPECIES_VALUE);
            setCustomSpeciesCommon(displayCommon);
            setCustomSpeciesScientific(displaySci);
            setSpeciesManuallySelected(false);
            setAiAppliedSpecies(true);
            nextFilled.species = true;
            filledNames.push(`species (${displayCommon} — new catalog entry)`);
          }
        }
      }

      const d = report.estimatedDendrometry;
      if (d) {
        if (d.girthCm !== null && Number.isFinite(d.girthCm)) {
          setGirthCm(String(d.girthCm));
          nextFilled.girth = true;
          filledNames.push(`girth (${d.girthCm} cm)`);
        }
        if (d.heightM !== null && Number.isFinite(d.heightM)) {
          setHeightM(String(d.heightM));
          nextFilled.height = true;
          filledNames.push(`height (${d.heightM} m)`);
        }
        if (d.canopySpreadM !== null && Number.isFinite(d.canopySpreadM)) {
          setCanopyM(String(d.canopySpreadM));
          nextFilled.canopy = true;
          filledNames.push(`canopy (${d.canopySpreadM} m)`);
        }
      }

      // Auto-fill health score, tree status, and condition notes when assessment is conclusive
      if (
        report.assessmentOutcome === 'assessed' &&
        report.overallHealthScore !== null &&
        Number.isFinite(report.overallHealthScore)
      ) {
        const clamped = Math.max(0, Math.min(5, Math.round(report.overallHealthScore)));
        handleHealthChange(clamped);
        filledNames.push(`health (${clamped}/5 ${report.healthCategory})`);
        setAiAppliedScore(true);

        const noteText = buildAIConditionNote(report);
        if (noteText) {
          setConditionNotes((prev) => {
            const cleaned = lastAutoNoteRef.current && prev.includes(lastAutoNoteRef.current)
              ? prev.replace(lastAutoNoteRef.current, '').trim()
              : prev.trim();
            lastAutoNoteRef.current = noteText;
            return cleaned ? `${cleaned}\n\n${noteText}` : noteText;
          });
          filledNames.push('condition notes');
        }
      }

      setAiFilledFields((prev) => ({
        girth: nextFilled.girth || prev.girth,
        height: nextFilled.height || prev.height,
        canopy: nextFilled.canopy || prev.canopy,
        species: nextFilled.species || prev.species,
      }));

      if (filledNames.length > 0) {
        setAutoFillNotice(
          `Auto-filled from photo analysis: ${filledNames.join(', ')}. Review or edit any field before submitting.`
        );
      }
    } catch (err: any) {
      setAiError(err?.message || 'AI health analysis failed. Please try again with clearer photos.');
    } finally {
      setAiAnalyzing(false);
    }
  }

  function handleHealthChange(score: number) {
    setHealthScore(score);
    if (score === 0 && !['Dead', 'Felled', 'Missing'].includes(status)) {
      setStatus('Dead');
    } else if (score > 0 && ['Dead', 'Felled', 'Missing'].includes(status)) {
      setStatus('Alive');
    }
  }

  const matchedAISpecies = useMemo(() => {
    const pid = aiResult?.report?.plantIdentification;
    if (!pid) return null;
    return findMatchingSpecies(speciesList, pid.detectedCommonName, pid.detectedScientificName);
  }, [aiResult, speciesList]);

  function buildAIConditionNote(r: AIHealthReport): string {
    const aiNoteParts: string[] = [];
    if (
      r.plantIdentification?.detectedCommonName &&
      r.plantIdentification.detectedCommonName !== 'Unable to identify clearly'
    ) {
      aiNoteParts.push(
        `AI ID: ${r.plantIdentification.detectedCommonName}${
          r.plantIdentification.detectedScientificName &&
          r.plantIdentification.detectedScientificName !== 'Not clearly identifiable' &&
          r.plantIdentification.detectedScientificName !== 'Unknown'
            ? ` (${r.plantIdentification.detectedScientificName})`
            : ''
        }`
      );
    }
    if (r.overallHealthScore !== null) {
      aiNoteParts.push(
        `AI visual health: ${r.overallHealthScore}/5 (${r.healthCategory}, ${r.confidenceLevel} confidence).`
      );
    }
    if (r.majorPossibleDiseases && r.majorPossibleDiseases.length > 0) {
      aiNoteParts.push(
        `Possible issues (visual screening): ${r.majorPossibleDiseases.map((d) => d.diseaseName).join(', ')}.`
      );
    }
    if (r.overallSolutionConclusion) {
      aiNoteParts.push(`Recommendation: ${r.overallSolutionConclusion}`);
    } else if (r.summary) {
      aiNoteParts.push(r.summary);
    }
    return aiNoteParts.join(' ').trim();
  }

  function handleApplyAIScoreAndNotes() {
    if (!aiResult?.report) return;
    const r = aiResult.report;
    if (r.overallHealthScore !== null && Number.isFinite(r.overallHealthScore)) {
      const clamped = Math.max(0, Math.min(5, Math.round(r.overallHealthScore)));
      handleHealthChange(clamped);
    }
    const noteText = buildAIConditionNote(r);
    if (noteText) {
      setConditionNotes((prev) => {
        const cleaned =
          lastAutoNoteRef.current && prev.includes(lastAutoNoteRef.current)
            ? prev.replace(lastAutoNoteRef.current, '').trim()
            : prev.trim();
        lastAutoNoteRef.current = noteText;
        return cleaned ? `${cleaned}\n\n${noteText}` : noteText;
      });
    }
    setAiAppliedScore(true);
  }

  function handleApplyAIDendrometry() {
    const d = aiResult?.report?.estimatedDendrometry;
    if (!d) return;
    const filled = { ...aiFilledFields };
    if (d.girthCm !== null) {
      setGirthCm(String(d.girthCm));
      filled.girth = true;
    }
    if (d.heightM !== null) {
      setHeightM(String(d.heightM));
      filled.height = true;
    }
    if (d.canopySpreadM !== null) {
      setCanopyM(String(d.canopySpreadM));
      filled.canopy = true;
    }
    setAiFilledFields(filled);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setError('A valid GPS location is required before submitting. Click Detect / Retry Location or explicitly pin the tree on the campus map.');
      return;
    }

    if (usingCustomSpecies) {
      if (!customSpeciesCommon.trim()) {
        setError('Please enter the tree species common name (or select a species from the list).');
        return;
      }
    } else if (!speciesId || !Number.isFinite(Number(speciesId))) {
      setError('Please select a tree species or run AI photo analysis to auto-identify the species before submitting.');
      return;
    }

    setSubmitting(true);

    const photoFilesToSubmit = photos.slice(0, 3).map((p) => p.file);

    // Determine accurate measurement source for audit logs & tree record
    const hasGirth = girthCm.trim() !== '' && Number(girthCm) > 0;
    const hasHeight = heightM.trim() !== '' && Number(heightM) > 0;
    const hasCanopy = canopyM.trim() !== '' && Number(canopyM) > 0;
    const enteredCount = [hasGirth, hasHeight, hasCanopy].filter(Boolean).length;
    const aiFilledEnteredCount = [
      hasGirth && aiFilledFields.girth,
      hasHeight && aiFilledFields.height,
      hasCanopy && aiFilledFields.canopy,
    ].filter(Boolean).length;
    const measurementSource =
      enteredCount === 0
        ? 'not_recorded'
        : aiFilledEnteredCount === enteredCount
          ? 'ai_estimated'
          : aiFilledEnteredCount > 0
            ? 'mixed'
            : 'manual';

    const pid = aiResult?.report?.plantIdentification;
    const aiSpeciesDetected =
      pid && pid.detectedCommonName && pid.detectedCommonName !== 'Unable to identify clearly'
        ? `${pid.detectedCommonName}${
            pid.detectedScientificName && pid.detectedScientificName !== 'Not clearly identifiable'
              ? ` (${pid.detectedScientificName})`
              : ''
          }`
        : '';

    const offlineClientId = `tree_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const payloadObj: Record<string, string | number> = {
      physical_tag_no: physicalTagNo,
      species_id: usingCustomSpecies ? '' : speciesId,
      custom_common_name: usingCustomSpecies ? customSpeciesCommon.trim() : '',
      custom_scientific_name: usingCustomSpecies ? customSpeciesScientific.trim() : '',
      zone_id: zoneId || '',
      latitude,
      longitude,
      gps_accuracy_m: gpsAccuracy || '',
      location_address: locationAddress.trim(),
      girth_cm: girthCm.trim(),
      height_m: heightM.trim(),
      canopy_spread_m: canopyM.trim(),
      measurement_source: measurementSource,
      ai_dendrometry_json: aiResult?.report?.estimatedDendrometry
        ? JSON.stringify(aiResult.report.estimatedDendrometry)
        : '',
      ai_species_detected: aiSpeciesDetected,
      ai_health_category: aiResult?.report?.healthCategory || '',
      health_score: healthScore,
      status,
      is_newly_planted: status === 'Newly Planted' ? '1' : '0',
      condition_notes: conditionNotes,
      survey_date: new Date(surveyDate).toISOString(),
      surveyor_name: surveyorName,
      offline_client_id: offlineClientId,
    };

    const saveToIndexedDb = async () => {
      await saveOfflineDraft({
        id: offlineClientId,
        kind: 'new_tree',
        payload: payloadObj,
        photos: photoFilesToSubmit,
        createdAt: new Date().toISOString(),
      });
      onOfflineSaved();
      setSuccessMsg('Saved locally to IndexedDB offline queue. Will auto-sync when internet connectivity returns.');
    };

    if (!isOnline) {
      await saveToIndexedDb();
      setSubmitting(false);
      return;
    }

    try {
      const formData = new FormData();
      Object.entries(payloadObj).forEach(([k, v]) => formData.append(k, String(v)));
      photoFilesToSubmit.forEach((file) => formData.append('photos', file));

      const res = await apiFetch<{ tree: { tree_code: string } }>('/api/trees', {
        method: 'POST',
        body: formData,
      });
      setSuccessMsg(`Tree ${res.tree.tree_code} submitted for Faculty Verification.`);
      setPhysicalTagNo('');
      setGirthCm('');
      setHeightM('');
      setCanopyM('');
      setConditionNotes('');
      setLatitude(null);
      setLongitude(null);
      setGpsAccuracy('');
      setLocationAddress('');
      setGpsSource(null);
      setGpsStatus(null);
      setGpsError(null);
      setPoorAccuracyReading(null);
      setGeocodeNotice(null);
      setZoneId('');
      setSpeciesId('');
      setCustomSpeciesCommon('');
      setCustomSpeciesScientific('');
      setAiFilledFields({ girth: false, height: false, canopy: false, species: false });
      setSpeciesManuallySelected(false);
      setAiAppliedSpecies(false);
      setAutoFillNotice(null);
      clearAllPhotos();
      const now = new Date();
      now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
      setSurveyDate(now.toISOString().slice(0, 16));
      apiFetch<{ next_code: string }>('/api/trees/next-code')
        .then((r) => setNextCode(r.next_code))
        .catch(() => {});
      onSuccess();
    } catch (err: any) {
      if (!navigator.onLine || err?.message === 'Failed to fetch') {
        await saveToIndexedDb();
      } else {
        setError(err?.message || 'Failed to register tree');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const accuracyNum = parseFloat(gpsAccuracy);
  const accuracyLevel = Number.isFinite(accuracyNum) ? classifyGpsAccuracy(accuracyNum) : null;
  const moderateAccuracy = accuracyLevel === 'moderate';
  const lowAccuracy = accuracyLevel === 'poor';
  const hasCoords = latitude !== null && longitude !== null;
  const selectedZoneObj = zones.find((z) => String(z.id) === zoneId) || null;
  const selectedHealthMeta = HEALTH_RUBRIC.find((h) => h.score === healthScore) || HEALTH_RUBRIC[5];

  const renderPhotoAndAIPanel = (prominent: boolean) => (
    <div
      className={`space-y-3 rounded-xl border ${
        prominent
          ? 'border-emerald-300 bg-white p-5 shadow-xs'
          : 'border-emerald-200/80 bg-emerald-50/30 p-4'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4
            className={`flex items-center gap-1.5 font-semibold text-[#14532D] ${
              prominent ? 'text-sm' : 'text-xs'
            }`}
          >
            <Sparkles className="h-4 w-4" />
            {prominent
              ? '2. Capture or Upload Tree Photos & Auto-Analyze'
              : '4. Tree Photos & AI Health Analysis (Auto-Fills Form)'}
          </h4>
          <p className="mt-0.5 text-[11px] text-slate-600">
            Upload one or more clear tree angles — Gemini Vision will analyze health, species, possible diseases, and dendrometry, and auto-fill all form fields for you.
          </p>
        </div>
        {photos.length > 0 && (
          <button
            type="button"
            onClick={clearAllPhotos}
            className="text-[11px] font-medium text-slate-500 hover:text-red-700"
          >
            Clear photos
          </button>
        )}
      </div>

      {/* Camera & Upload Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={photoBusy || photos.length >= MAX_FIELD_AI_PHOTOS}
          onClick={() => setCameraOpen(true)}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-50"
        >
          <Camera className="h-4 w-4" />
          Take Photo
        </button>
        <button
          type="button"
          disabled={photoBusy || photos.length >= MAX_FIELD_AI_PHOTOS}
          onClick={() => uploadInputRef.current?.click()}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <Upload className="h-4 w-4" />
          Upload Photos
        </button>
        <button
          type="button"
          onClick={handleRunAIAnalysis}
          disabled={aiAnalyzing || photoBusy || photos.length === 0 || !isOnline}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          {aiAnalyzing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="h-4 w-4" />
          )}
          {aiAnalyzing
            ? 'Analyzing & Auto-Filling...'
            : prominent
              ? 'Analyze & Auto-Fill Everything'
              : 'Analyze & Auto-Fill Form'}
        </button>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            handleAddPhotos(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="hidden"
          onChange={(e) => {
            handleAddPhotos(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {prominent && photos.length === 0 && (
        <div
          onClick={() => uploadInputRef.current?.click()}
          className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-emerald-300/90 bg-emerald-50/40 px-4 py-8 text-center transition-colors hover:bg-emerald-50"
        >
          <Camera className="h-8 w-8 text-[#14532D]/80" />
          <div className="text-sm font-semibold text-slate-800">
            Drop or tap to add tree photos
          </div>
          <p className="max-w-md text-xs text-slate-500">
            Best results: capture a full tree shot (showing height, canopy, and trunk) plus close-up leaves or bark if any issues are visible.
          </p>
        </div>
      )}

      {photoBusy && (
        <p className="flex items-center gap-1.5 text-[11px] text-slate-600">
          <Loader2 className="h-3 w-3 animate-spin" /> Optimizing photo for upload...
        </p>
      )}

      {!isOnline && (
        <p className="text-[11px] text-amber-800">
          Offline: AI analysis is paused until connected. Up to 3 photos will save with your offline draft.
        </p>
      )}

      {photos.length > 3 && (
        <p className="text-[11px] text-amber-800">
          All {photos.length} photos are analyzed by Gemini Vision. The first 3 photos will be attached to the tree record on submit.
        </p>
      )}

      {aiError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
          <span>{aiError}</span>
        </div>
      )}

      {/* Selected Photo Thumbnails */}
      {photos.length > 0 && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {photos.map((p, idx) => (
            <div
              key={p.id}
              className="relative overflow-hidden rounded-lg border border-slate-200 bg-white"
            >
              <img
                src={p.previewUrl}
                alt={`Tree photo ${idx + 1}`}
                className={`${prominent ? 'h-32' : 'h-24'} w-full object-cover`}
              />
              <button
                type="button"
                onClick={() => handleRemovePhoto(p.id)}
                className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-red-600"
                aria-label="Remove photo"
              >
                <X className="h-3.5 w-3.5" />
              </button>
              <div className="border-t border-slate-100 p-1.5">
                <select
                  value={p.category}
                  onChange={(e) => handlePhotoCategoryChange(p.id, e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[10px] font-medium text-slate-700"
                >
                  {PHOTO_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Inline AI Analysis Loading State */}
      {aiAnalyzing && (
        <div className="flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50/40 px-3.5 py-3 text-xs text-slate-700">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#14532D]" />
          <span>
            Examining {photos.length} photo{photos.length > 1 ? 's' : ''} with Gemini Vision to identify species, dendrometry measurements, health score, possible diseases, and auto-fill the form...
          </span>
        </div>
      )}

      {/* Inline AI Analysis Report */}
      {aiResult?.report && !aiAnalyzing && (
        <div className="space-y-3 rounded-xl border border-emerald-300 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <span
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-mono text-sm font-bold text-white"
                style={{ backgroundColor: getScoreBadgeColor(aiResult.report.overallHealthScore) }}
              >
                {aiResult.report.overallHealthScore !== null ? `${aiResult.report.overallHealthScore}/5` : '?'}
              </span>
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  {aiResult.report.healthCategory}
                  <span className="ml-2 text-[11px] font-normal text-slate-500">
                    {aiResult.report.confidenceLevel} confidence
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">{aiResult.report.summary}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleApplyAIScoreAndNotes}
              disabled={aiResult.report.assessmentOutcome === 'inconclusive'}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#14532D] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#166534] disabled:opacity-50"
            >
              {aiAppliedScore ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
              {aiAppliedScore ? 'Applied to Form' : 'Apply Score & Notes'}
            </button>
          </div>

          {aiResult.report.assessmentOutcome === 'inconclusive' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              <strong>Inconclusive:</strong>{' '}
              {aiResult.report.inconclusiveReason || 'Please capture clearer daylight photos showing the leaves, trunk, and crown.'}
            </div>
          )}

          {/* Plant & Species Identification */}
          {aiResult.report.plantIdentification && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#14532D]">
                  <Leaf className="h-3.5 w-3.5" /> Detected Plant &amp; Species
                </div>
                <div className="mt-0.5 text-xs font-semibold text-slate-900">
                  {aiResult.report.plantIdentification.detectedCommonName}
                  {aiResult.report.plantIdentification.detectedScientificName &&
                    aiResult.report.plantIdentification.detectedScientificName !== 'Unknown' && (
                      <span className="ml-1.5 font-normal italic text-slate-600">
                        ({aiResult.report.plantIdentification.detectedScientificName})
                      </span>
                    )}
                </div>
                <div className="text-[10px] text-slate-500">
                  Visual ID confidence: {aiResult.report.plantIdentification.confidenceLevel}
                  {aiResult.report.plantIdentification.notes ? ` · ${aiResult.report.plantIdentification.notes}` : ''}
                </div>
              </div>
              {(matchedAISpecies ||
                isValidIdentifiedName(aiResult.report.plantIdentification.detectedCommonName) ||
                isValidIdentifiedName(aiResult.report.plantIdentification.detectedScientificName)) && (
                <button
                  type="button"
                  onClick={() => {
                    const rawCommon = (aiResult.report.plantIdentification?.detectedCommonName || '').trim();
                    const rawSci = (aiResult.report.plantIdentification?.detectedScientificName || '').trim();
                    if (matchedAISpecies) {
                      setSpeciesId(String(matchedAISpecies.id));
                      setCustomSpeciesCommon('');
                      setCustomSpeciesScientific('');
                    } else {
                      setSpeciesId(CUSTOM_SPECIES_VALUE);
                      setCustomSpeciesCommon(isValidIdentifiedName(rawCommon) ? rawCommon : rawSci);
                      setCustomSpeciesScientific(isValidIdentifiedName(rawSci) ? rawSci : '');
                    }
                    setSpeciesManuallySelected(false);
                    setAiAppliedSpecies(true);
                    setAiFilledFields((prev) => ({ ...prev, species: true }));
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#14532D] hover:bg-emerald-100"
                >
                  {aiAppliedSpecies ? <Check className="h-3 w-3" /> : <Leaf className="h-3 w-3" />}
                  {aiAppliedSpecies
                    ? matchedAISpecies
                      ? `Selected: ${matchedAISpecies.common_name}`
                      : `Applied: ${customSpeciesCommon || aiResult.report.plantIdentification.detectedCommonName}`
                    : 'Use Detected Species'}
                </button>
              )}
            </div>
          )}

          {/* Estimated Dendrometry Measurements */}
          {aiResult.report.estimatedDendrometry && (
            <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-800">
                  <Ruler className="h-3.5 w-3.5 text-[#14532D]" />
                  Estimated Dendrometry Measurements
                  <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium normal-case text-slate-700">
                    {aiResult.report.estimatedDendrometry.confidenceLevel} conf
                  </span>
                </div>
                {(aiResult.report.estimatedDendrometry.girthCm !== null ||
                  aiResult.report.estimatedDendrometry.heightM !== null ||
                  aiResult.report.estimatedDendrometry.canopySpreadM !== null) && (
                  <button
                    type="button"
                    onClick={handleApplyAIDendrometry}
                    className="text-[11px] font-semibold text-[#14532D] hover:underline"
                  >
                    Re-apply to form
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">Girth (1.37 m)</div>
                  <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {aiResult.report.estimatedDendrometry.girthCm !== null
                      ? `${aiResult.report.estimatedDendrometry.girthCm} cm`
                      : 'Not visible'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">Diameter (G/π)</div>
                  <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {aiResult.report.estimatedDendrometry.diameterCm !== null
                      ? `${aiResult.report.estimatedDendrometry.diameterCm} cm`
                      : 'Not visible'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">Height</div>
                  <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {aiResult.report.estimatedDendrometry.heightM !== null
                      ? `${aiResult.report.estimatedDendrometry.heightM} m`
                      : 'Not visible'}
                  </div>
                </div>
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">Canopy Spread</div>
                  <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    {aiResult.report.estimatedDendrometry.canopySpreadM !== null
                      ? `${aiResult.report.estimatedDendrometry.canopySpreadM} m`
                      : 'Not visible'}
                  </div>
                </div>
              </div>
              <p className="text-[10px] leading-snug text-slate-500">
                {aiResult.report.estimatedDendrometry.estimationBasis}{' '}
                <span className="italic">{aiResult.report.estimatedDendrometry.limitations}</span>
              </p>
            </div>
          )}

          {/* Major Possible Diseases */}
          {aiResult.report.majorPossibleDiseases && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                Major Possible Diseases (Visual Screening)
              </div>
              {aiResult.report.majorPossibleDiseases.length === 0 ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  No major visible disease indicators detected from these photos.
                </p>
              ) : (
                <div className="space-y-2">
                  {aiResult.report.majorPossibleDiseases.map((disease, idx) => (
                    <div
                      key={`${disease.diseaseName}-${idx}`}
                      className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-2.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{disease.diseaseName}</span>
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                          {disease.likelihood} likelihood
                        </span>
                      </div>
                      {disease.symptoms?.length > 0 && (
                        <p className="mt-1 text-slate-700">
                          <strong>Symptoms:</strong> {disease.symptoms.join('; ')}
                        </p>
                      )}
                      {disease.causes?.length > 0 && (
                        <p className="mt-0.5 text-slate-700">
                          <strong>Possible causes:</strong> {disease.causes.join('; ')}
                        </p>
                      )}
                      {disease.careGuidance && (
                        <p className="mt-0.5 text-emerald-900">
                          <strong>Suggested care:</strong> {disease.careGuidance}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Compact 8-Factor Visual Breakdown */}
          {aiResult.report.assessmentFactors && aiResult.report.assessmentFactors.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                <span className="font-semibold uppercase tracking-wide text-slate-700">
                  8-Factor Visual Condition Estimate
                </span>
                <span className="text-[10px] text-slate-400">
                  AI visual estimates (not lab measurements)
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {aiResult.report.assessmentFactors.map((factor) => {
                  const pct = factor.assessed ? factor.estimatedConditionPercent : null;
                  const barClr =
                    pct === null
                      ? 'bg-slate-300'
                      : pct >= 75
                        ? 'bg-emerald-600'
                        : pct >= 50
                          ? 'bg-amber-500'
                          : 'bg-red-500';
                  return (
                    <div
                      key={factor.key}
                      className="rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px]">
                        <span className="truncate font-medium text-slate-800">{factor.name}</span>
                        <span className="font-mono text-[10px] font-semibold text-slate-600 tabular-nums">
                          {pct !== null ? `${pct}%` : '—'}
                        </span>
                      </div>
                      {pct !== null ? (
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                          <div className={`h-full rounded-full ${barClr}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
                        </div>
                      ) : (
                        <div className="mt-0.5 text-[10px] italic text-slate-500">
                          Insufficient visual evidence.
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Overall Solution & Conclusion */}
          {aiResult.report.overallSolutionConclusion && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-950">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[#14532D]">
                Overall Solution &amp; Conclusion
              </div>
              <p className="leading-relaxed">{aiResult.report.overallSolutionConclusion}</p>
            </div>
          )}

          <p className="text-[10px] text-slate-400">
            Visual screening by Gemini Vision ({aiResult.model}) — not a laboratory-confirmed diagnosis. Confirm severe issues with campus arborists or faculty.
          </p>
        </div>
      )}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} className="mx-auto max-w-5xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Field Tree Registration</h2>
          <p className="text-xs text-slate-500">
            Choose quick AI photo logging or full manual entry · Auto-ID{' '}
            <span className="font-mono font-semibold text-[#14532D]">{nextCode}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isOnline && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800">
              <WifiOff className="h-3.5 w-3.5" />
              Offline Mode
            </div>
          )}
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#14532D] hover:bg-emerald-100"
          >
            <QrCode className="h-3.5 w-3.5" />
            Open on Phone (QR)
          </button>
        </div>
      </div>

      {/* Two Separate Logging Options Switcher */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setEntryMode('quick')}
          className={`flex items-start gap-3 rounded-xl border-2 p-4 text-left transition-all ${
            entryMode === 'quick'
              ? 'border-[#14532D] bg-emerald-50/70 shadow-xs'
              : 'border-slate-200 bg-white hover:border-emerald-300 hover:bg-slate-50'
          }`}
        >
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              entryMode === 'quick' ? 'bg-[#14532D] text-white' : 'bg-emerald-100 text-[#14532D]'
            }`}
          >
            <Camera className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900">
              Quick Photo Log (AI Auto-Fill)
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Auto-detect GPS, upload tree photos, and let Gemini Vision fill species, dendrometry, health score &amp; notes automatically.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setEntryMode('manual')}
          className={`flex items-start gap-3 rounded-xl border-2 p-4 text-left transition-all ${
            entryMode === 'manual'
              ? 'border-[#14532D] bg-emerald-50/70 shadow-xs'
              : 'border-slate-200 bg-white hover:border-emerald-300 hover:bg-slate-50'
          }`}
        >
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              entryMode === 'manual' ? 'bg-[#14532D] text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            <ClipboardList className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900">
              Manual Entry Form
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              Enter all details manually with the campus map pin &amp; upload photos (AI auto-fill still works inside this form too).
            </p>
          </div>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
      )}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* ==================== OPTION 1: QUICK PHOTO LOG (AI AUTO-FILL) ==================== */}
      {entryMode === 'quick' && (
        <div className="space-y-5">
          {/* Step 1: Auto-Detected Location */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-[#14532D]" />
                <h3 className="text-sm font-semibold text-slate-900">1. Auto-Detected GPS Location</h3>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={gpsLoading}
                  onClick={handleUseMyLocation}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#14532D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-60"
                >
                  {gpsLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : hasCoords || gpsError || poorAccuracyReading ? (
                    <RotateCcw className="h-3.5 w-3.5" />
                  ) : (
                    <Compass className="h-3.5 w-3.5" />
                  )}
                  {gpsLoading ? 'Detecting GPS...' : hasCoords || gpsError || poorAccuracyReading ? 'Retry Location' : 'Detect My Location'}
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode('manual')}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Pick on Map
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Latitude</div>
                <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                  {latitude !== null ? latitude.toFixed(6) : 'Not detected'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Longitude</div>
                <div className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                  {longitude !== null ? longitude.toFixed(6) : 'Not detected'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">GPS Accuracy</div>
                <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tabular-nums">
                  {gpsAccuracy ? (
                    <>
                      <span
                        className={
                          accuracyLevel === 'high'
                            ? 'text-emerald-700'
                            : accuracyLevel === 'moderate'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        ±{gpsAccuracy} m
                      </span>
                      <span className="font-sans text-[10px] font-medium text-slate-500">
                        ({accuracyLevel === 'high' ? 'High' : accuracyLevel === 'moderate' ? 'Moderate' : 'Low'})
                      </span>
                    </>
                  ) : (
                    <span className="text-slate-500">{gpsSource === 'map' ? 'Map pin' : 'Pending GPS'}</span>
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">Campus Zone</div>
                <div className="truncate text-xs font-semibold text-slate-900">
                  {selectedZoneObj ? `${selectedZoneObj.code} · ${selectedZoneObj.name}` : hasCoords ? 'Auto-detected' : 'Awaiting location'}
                </div>
              </div>
            </div>

            {/* Readable Location / Address (reverse-geocoded, manually editable without changing GPS coords) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-slate-600">
                  Readable Location / Address{' '}
                  <span className="font-normal text-slate-400">(editable — does not alter GPS coordinates)</span>
                </label>
                {geocoding && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-[#14532D]">
                    <Loader2 className="h-3 w-3 animate-spin" /> Looking up address...
                  </span>
                )}
              </div>
              <input
                type="text"
                value={locationAddress}
                onChange={(e) => setLocationAddress(e.target.value)}
                placeholder={
                  geocoding
                    ? 'Converting GPS coordinates to address...'
                    : hasCoords
                      ? 'Enter or refine readable location description...'
                      : 'Will auto-fill once GPS location is detected'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400"
              />
              {geocodeNotice && <p className="text-[11px] text-amber-800">{geocodeNotice}</p>}
            </div>

            {gpsLoading && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-[#14532D]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Requesting high-accuracy GPS location from your device...</span>
              </div>
            )}

            {!gpsLoading && gpsStatus && !gpsError && !poorAccuracyReading && (
              <p className="text-xs text-slate-600">{gpsStatus}</p>
            )}

            {gpsError && (
              <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                  <span>{gpsError.message}</span>
                </div>
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  className="shrink-0 rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100"
                >
                  Retry Location
                </button>
              </div>
            )}

            {poorAccuracyReading && (
              <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div>
                    <div className="font-semibold">
                      Poor GPS Accuracy (±{poorAccuracyReading.accuracy} m)
                    </div>
                    <p className="mt-0.5">
                      Detected <span className="font-mono">{poorAccuracyReading.latitude.toFixed(6)}, {poorAccuracyReading.longitude.toFixed(6)}</span>, which exceeds the {POOR_GPS_ACCURACY_M} m high-accuracy threshold. This reading was <strong>not</strong> accepted automatically. Move into open sky and retry, or accept it explicitly if necessary.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pl-6">
                  <button
                    type="button"
                    onClick={handleUseMyLocation}
                    className="rounded-md bg-[#14532D] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#166534]"
                  >
                    Retry Location
                  </button>
                  <button
                    type="button"
                    onClick={() => applyGpsReading(poorAccuracyReading, true)}
                    className="rounded-md border border-amber-400 bg-white px-3 py-1.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                  >
                    Use This Reading Anyway
                  </button>
                </div>
              </div>
            )}

            {hasCoords && moderateAccuracy && !poorAccuracyReading && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  GPS accuracy is ±{accuracyNum} m (moderate, above {GOOD_GPS_ACCURACY_M} m). Consider retrying outdoors or fine-tuning the pin on the satellite map.
                </span>
              </div>
            )}

            {hasCoords && lowAccuracy && !poorAccuracyReading && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                <span>
                  Saved coordinates have low GPS accuracy (±{accuracyNum} m). Click Retry Location or adjust on the map before submitting.
                </span>
              </div>
            )}

            {landmarks.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const found = landmarks.find((l) => l.name === e.target.value);
                  if (found) {
                    setLatitude(found.lat);
                    setLongitude(found.lng);
                    setGpsAccuracy('');
                    setGpsSource('map');
                    setGpsError(null);
                    setPoorAccuracyReading(null);
                    setGpsStatus(`Location manually set near campus landmark: ${found.name}.`);
                    void triggerReverseGeocode(found.lat, found.lng);
                  }
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 sm:max-w-sm"
              >
                <option value="">Optional: jump to a campus block / landmark manually...</option>
                {landmarks.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}

            {hasCoords && !insideCampus && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                <span>Your detected coordinates fall outside the verified BMSIT campus boundary polygon. Your real GPS reading has been preserved — retry when on campus or verify the location.</span>
              </div>
            )}
            {hasCoords && nearbyDuplicates.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  Possible duplicate within 1 m: {nearbyDuplicates.map((d) => `${d.tree_code} (${d.distance_m.toFixed(2)}m)`).join(', ')}.
                </span>
              </div>
            )}
          </div>

          {/* Step 2: Prominent Photo Upload + Direct Gemini Vision Auto-Fill Report */}
          {renderPhotoAndAIPanel(true)}

          {/* Step 3: Review Auto-Filled Details & Submit */}
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">3. Review Auto-Filled Details &amp; Submit</h3>
              <button
                type="button"
                onClick={() => setEntryMode('manual')}
                className="text-xs font-semibold text-[#14532D] hover:underline"
              >
                Edit all details in full form
              </button>
            </div>

            {autoFillNotice && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#14532D]" />
                <span>{autoFillNotice}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2 space-y-1.5">
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Species{' '}
                  {aiFilledFields.species ? (
                    <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#14532D]">
                      {usingCustomSpecies ? 'AI identified (new)' : 'AI matched'}
                    </span>
                  ) : !speciesManuallySelected && !speciesId ? (
                    <span className="ml-1 text-[10px] font-normal text-slate-400">
                      (will auto-detect from photos)
                    </span>
                  ) : null}
                </label>
                <select
                  required
                  value={speciesId}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSpeciesId(nextVal);
                    setSpeciesManuallySelected(nextVal !== '' && nextVal !== CUSTOM_SPECIES_VALUE);
                    setAiFilledFields((prev) => ({ ...prev, species: false }));
                    if (nextVal !== CUSTOM_SPECIES_VALUE) {
                      setCustomSpeciesCommon('');
                      setCustomSpeciesScientific('');
                    }
                  }}
                  className={`w-full rounded-lg border px-3 py-2 text-xs ${
                    aiFilledFields.species ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300 bg-white'
                  }`}
                >
                  <option value="">-- Auto-detect from photo or select species --</option>
                  <option value={CUSTOM_SPECIES_VALUE}>
                    {customSpeciesCommon
                      ? `AI Detected (New): ${customSpeciesCommon}${customSpeciesScientific ? ` (${customSpeciesScientific})` : ''}`
                      : '+ Other / newly identified species'}
                  </option>
                  {speciesList.map((sp) => (
                    <option key={sp.id} value={String(sp.id)}>
                      {sp.common_name} — {sp.scientific_name}
                    </option>
                  ))}
                </select>
                {usingCustomSpecies && (
                  <div className="grid grid-cols-1 gap-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-0.5 block text-[10px] font-medium text-slate-600">
                        Identified Common Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={customSpeciesCommon}
                        onChange={(e) => setCustomSpeciesCommon(e.target.value)}
                        placeholder="e.g. Mango, Gulmohar, Neem"
                        className="w-full rounded border border-emerald-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10px] font-medium text-slate-600">
                        Scientific Name (optional)
                      </label>
                      <input
                        type="text"
                        value={customSpeciesScientific}
                        onChange={(e) => setCustomSpeciesScientific(e.target.value)}
                        placeholder="e.g. Mangifera indica"
                        className="w-full rounded border border-emerald-300 bg-white px-2 py-1.5 text-xs italic"
                      />
                    </div>
                    <p className="text-[10px] text-slate-500 sm:col-span-2">
                      Not in preset list yet — submitting will add this species to the campus catalog automatically.
                    </p>
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Health Score {aiAppliedScore && <span className="text-[#14532D] font-semibold">· AI</span>}
                </label>
                <div className="flex items-center gap-2">
                  <span
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold text-white"
                    style={{ backgroundColor: selectedHealthMeta.color }}
                  >
                    {healthScore}
                  </span>
                  <select
                    value={healthScore}
                    onChange={(e) => {
                      handleHealthChange(Number(e.target.value));
                      setAiAppliedScore(false);
                    }}
                    className={`w-full rounded-lg border px-2 py-2 text-xs font-medium ${
                      aiAppliedScore ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300 bg-white'
                    }`}
                  >
                    {HEALTH_RUBRIC.map((item) => (
                      <option key={item.score} value={item.score}>
                        {item.score} — {item.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">Tree Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as any)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="Alive">Alive</option>
                  <option value="Newly Planted">Newly Planted</option>
                  <option value="Dead">Dead</option>
                  <option value="Felled">Felled</option>
                  <option value="Missing">Missing</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Girth (cm) {aiFilledFields.girth && <span className="text-[#14532D] font-semibold">· AI</span>}
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={girthCm}
                  onChange={(e) => {
                    setGirthCm(e.target.value);
                    setAiFilledFields((prev) => ({ ...prev, girth: false }));
                  }}
                  placeholder="Optional / AI"
                  className={`w-full rounded-lg border px-3 py-2 font-mono text-xs tabular-nums ${
                    aiFilledFields.girth ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                  }`}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">Diameter (cm)</label>
                <input
                  type="text"
                  readOnly
                  value={computedDiameter}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600 tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Height (m) {aiFilledFields.height && <span className="text-[#14532D] font-semibold">· AI</span>}
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={heightM}
                  onChange={(e) => {
                    setHeightM(e.target.value);
                    setAiFilledFields((prev) => ({ ...prev, height: false }));
                  }}
                  placeholder="Optional / AI"
                  className={`w-full rounded-lg border px-3 py-2 font-mono text-xs tabular-nums ${
                    aiFilledFields.height ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                  }`}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Canopy (m) {aiFilledFields.canopy && <span className="text-[#14532D] font-semibold">· AI</span>}
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={canopyM}
                  onChange={(e) => {
                    setCanopyM(e.target.value);
                    setAiFilledFields((prev) => ({ ...prev, canopy: false }));
                  }}
                  placeholder="Optional / AI"
                  className={`w-full rounded-lg border px-3 py-2 font-mono text-xs tabular-nums ${
                    aiFilledFields.canopy ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                  }`}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Condition Notes (auto-filled by AI)</label>
              <textarea
                rows={2}
                value={conditionNotes}
                onChange={(e) => setConditionNotes(e.target.value)}
                placeholder="Auto-filled after analyzing photos, or type your own notes..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-[11px] text-slate-500">
                Surveyor: <strong className="text-slate-700">{surveyorName}</strong> · Saved to inventory &amp; audit logs on submit.
              </p>
              <button
                type="submit"
                disabled={submitting || aiAnalyzing}
                className="w-full rounded-lg bg-[#14532D] px-6 py-3 text-sm font-semibold text-white hover:bg-[#166534] disabled:opacity-60 sm:w-auto"
              >
                {submitting ? 'Submitting...' : isOnline ? 'Submit Tree Entry' : 'Save Offline Draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== OPTION 2: FULL MANUAL ENTRY FORM ==================== */}
      {entryMode === 'manual' && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: GPS & Campus Map Pin */}
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">1. GPS Location &amp; Map Pin</h3>
            <button
              type="button"
              disabled={gpsLoading}
              onClick={handleUseMyLocation}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-3 py-2 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-60"
            >
              {gpsLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : hasCoords || gpsError || poorAccuracyReading ? (
                <RotateCcw className="h-3.5 w-3.5" />
              ) : (
                <Compass className="h-3.5 w-3.5" />
              )}
              {gpsLoading ? 'Detecting...' : hasCoords || gpsError || poorAccuracyReading ? 'Retry Location' : 'Use My Location'}
            </button>
          </div>

          {gpsLoading && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-[#14532D]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Requesting high-accuracy GPS location...</span>
            </div>
          )}

          {!gpsLoading && gpsStatus && !gpsError && !poorAccuracyReading && (
            <p className="text-xs text-slate-600">{gpsStatus}</p>
          )}

          {gpsError && (
            <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                <span>{gpsError.message}</span>
              </div>
              <button
                type="button"
                onClick={handleUseMyLocation}
                className="rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-800 hover:bg-red-100"
              >
                Retry Location
              </button>
            </div>
          )}

          {poorAccuracyReading && (
            <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <div className="font-semibold">Poor GPS Accuracy (±{poorAccuracyReading.accuracy} m)</div>
                  <p className="mt-0.5">
                    Reading <span className="font-mono">{poorAccuracyReading.latitude.toFixed(6)}, {poorAccuracyReading.longitude.toFixed(6)}</span> was not accepted automatically because accuracy exceeds {POOR_GPS_ACCURACY_M} m.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  className="rounded bg-[#14532D] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#166534]"
                >
                  Retry Location
                </button>
                <button
                  type="button"
                  onClick={() => applyGpsReading(poorAccuracyReading, true)}
                  className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                >
                  Use This Reading Anyway
                </button>
              </div>
            </div>
          )}

          {hasCoords && moderateAccuracy && !poorAccuracyReading && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>GPS accuracy is ±{accuracyNum} m (&gt;{GOOD_GPS_ACCURACY_M} m). Retry outdoors or drag the pin on the map to refine the trunk location.</span>
            </div>
          )}

          {hasCoords && lowAccuracy && !poorAccuracyReading && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
              <span>GPS accuracy is low (±{accuracyNum} m). Retry Location or adjust the pin precisely on the satellite view.</span>
            </div>
          )}

          {hasCoords && !insideCampus && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
              <span>Coordinates fall outside the verified BMSIT campus boundary polygon. Your real GPS reading has been preserved.</span>
            </div>
          )}

          {hasCoords && nearbyDuplicates.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                Possible duplicate within 1 metre: {nearbyDuplicates.map((d) => `${d.tree_code} (${d.distance_m.toFixed(2)}m)`).join(', ')}. Consider adding a repeat survey instead.
              </span>
            </div>
          )}

          {landmarks.length > 0 && (
            <div className="flex items-center gap-2">
              <select
                value=""
                onChange={(e) => {
                  const found = landmarks.find((l) => l.name === e.target.value);
                  if (found) {
                    setLatitude(found.lat);
                    setLongitude(found.lng);
                    setGpsAccuracy('');
                    setGpsSource('map');
                    setGpsError(null);
                    setPoorAccuracyReading(null);
                    setGpsStatus(`Location manually set near campus landmark: ${found.name}.`);
                    miniMapRef.current?.setView([found.lat, found.lng], 19);
                    void triggerReverseGeocode(found.lat, found.lng);
                  }
                }}
                className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="">Jump map pin to campus block / landmark...</option>
                {landmarks.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => miniMapRef.current?.setView(BMSIT_VIEWPORT_CENTER, 17)}
                title="Re-center map view on BMSIT campus (does not change saved coordinates)"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
              >
                <MapPin className="h-3.5 w-3.5" />
                View
              </button>
            </div>
          )}

          <div ref={miniMapEl} className="h-56 w-full overflow-hidden rounded-lg border border-slate-200 sm:h-64" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">
              {hasCoords ? 'Tap map or drag pin on satellite view to fine-tune.' : 'Tap Use My Location or tap the exact tree spot on the map.'}
            </p>
            <div className="flex rounded-md bg-slate-100 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setMiniBaseLayer('satellite')}
                className={`rounded px-2 py-0.5 font-medium ${miniBaseLayer === 'satellite' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'}`}
              >
                Satellite
              </button>
              <button
                type="button"
                onClick={() => setMiniBaseLayer('street')}
                className={`rounded px-2 py-0.5 font-medium ${miniBaseLayer === 'street' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'}`}
              >
                Street
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Latitude</label>
              <input
                type="number"
                step="0.0000001"
                required
                placeholder="Detect GPS"
                value={latitude ?? ''}
                onChange={(e) => {
                  const parsed = parseCoordInput(e.target.value, -90, 90);
                  setLatitude(parsed);
                  setGpsSource('manual');
                  if (parsed !== null && longitude !== null) {
                    void triggerReverseGeocode(parsed, longitude);
                  }
                }}
                className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Longitude</label>
              <input
                type="number"
                step="0.0000001"
                required
                placeholder="Detect GPS"
                value={longitude ?? ''}
                onChange={(e) => {
                  const parsed = parseCoordInput(e.target.value, -180, 180);
                  setLongitude(parsed);
                  setGpsSource('manual');
                  if (latitude !== null && parsed !== null) {
                    void triggerReverseGeocode(latitude, parsed);
                  }
                }}
                className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Accuracy (m)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={gpsAccuracy}
                onChange={(e) => setGpsAccuracy(e.target.value)}
                placeholder="Auto GPS"
                className="w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-slate-600">
                Readable Location / Address
              </label>
              {geocoding && (
                <span className="inline-flex items-center gap-1 text-[10px] text-[#14532D]">
                  <Loader2 className="h-3 w-3 animate-spin" /> Looking up...
                </span>
              )}
            </div>
            <input
              type="text"
              value={locationAddress}
              onChange={(e) => setLocationAddress(e.target.value)}
              placeholder="Auto-filled from GPS reverse geocoding; editable without changing coordinates"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400"
            />
            {geocodeNotice && <p className="text-[11px] text-amber-800">{geocodeNotice}</p>}
          </div>

          <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            GPS tip: Stand beside the tree trunk under open sky for accuracy under 10–15 m. Editing the readable address never alters the saved GPS coordinates.
          </p>
        </div>

        {/* Right Column: Species, Dendrometry, Health & Photos */}
        <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">2. Species &amp; Dendrometry Measurements</h3>
            <span className="text-[11px] font-medium text-[#14532D]">
              Optional — auto-filled from AI photos
            </span>
          </div>

          {autoFillNotice && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px] text-emerald-900">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#14532D]" />
              <span>{autoFillNotice}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="mb-1 block text-xs font-medium text-slate-700">Filter Species</label>
              <input
                type="text"
                value={speciesSearch}
                onChange={(e) => setSpeciesSearch(e.target.value)}
                placeholder="Type common or scientific name..."
                className="mb-1.5 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <select
                required
                value={speciesId}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setSpeciesId(nextVal);
                  setSpeciesManuallySelected(nextVal !== '' && nextVal !== CUSTOM_SPECIES_VALUE);
                  setAiFilledFields((prev) => ({ ...prev, species: false }));
                  if (nextVal !== CUSTOM_SPECIES_VALUE) {
                    setCustomSpeciesCommon('');
                    setCustomSpeciesScientific('');
                  }
                }}
                className={`w-full rounded-lg border px-3 py-2 text-sm ${
                  aiFilledFields.species ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300 bg-white'
                }`}
              >
                <option value="">-- Select or auto-detect species --</option>
                <option value={CUSTOM_SPECIES_VALUE}>
                  {customSpeciesCommon
                    ? `AI Detected (New): ${customSpeciesCommon}${customSpeciesScientific ? ` (${customSpeciesScientific})` : ''}`
                    : '+ Other / newly identified species'}
                </option>
                {filteredSpecies.map((sp) => (
                  <option key={sp.id} value={String(sp.id)}>
                    {sp.common_name} — {sp.scientific_name}
                  </option>
                ))}
              </select>
              {usingCustomSpecies && (
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">Common Name *</label>
                    <input
                      type="text"
                      required
                      value={customSpeciesCommon}
                      onChange={(e) => setCustomSpeciesCommon(e.target.value)}
                      placeholder="e.g. Mango, Gulmohar, Neem"
                      className="w-full rounded border border-emerald-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">Scientific Name</label>
                    <input
                      type="text"
                      value={customSpeciesScientific}
                      onChange={(e) => setCustomSpeciesScientific(e.target.value)}
                      placeholder="e.g. Mangifera indica"
                      className="w-full rounded border border-emerald-300 bg-white px-2.5 py-1.5 text-xs italic"
                    />
                  </div>
                  <p className="text-[10px] text-slate-500 sm:col-span-2">
                    Will be added automatically to the campus species catalog on submit.
                  </p>
                </div>
              )}
              {selectedSpecies && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                  <span className="italic">{selectedSpecies.scientific_name}</span> · {selectedSpecies.native_status}
                  {aiFilledFields.species && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#14532D]">
                      AI matched
                    </span>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Campus Zone</label>
              <select
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Auto-detect from GPS</option>
                {zones.map((z) => (
                  <option key={z.id} value={String(z.id)}>
                    {z.code} · {z.name}
                  </option>
                ))}
              </select>
              <label className="mb-1 mt-3 block text-xs font-medium text-slate-700">Tree Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="Alive">Alive</option>
                <option value="Newly Planted">Newly Planted</option>
                <option value="Dead">Dead</option>
                <option value="Felled">Felled</option>
                <option value="Missing">Missing</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Physical Tag</label>
              <input
                type="text"
                value={physicalTagNo}
                onChange={(e) => setPhysicalTagNo(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Girth (cm)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={girthCm}
                onChange={(e) => {
                  setGirthCm(e.target.value);
                  setAiFilledFields((prev) => ({ ...prev, girth: false }));
                }}
                placeholder="Optional / AI"
                className={`w-full rounded-lg border px-3 py-2 font-mono text-sm tabular-nums ${
                  aiFilledFields.girth ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                }`}
              />
              <span className="text-[10px] text-slate-400">
                {aiFilledFields.girth ? (
                  <span className="font-medium text-[#14532D]">AI est. (at 1.37 m)</span>
                ) : (
                  'Optional · at 1.37 m'
                )}
              </span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Diameter (cm)</label>
              <input
                type="text"
                readOnly
                value={computedDiameter}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-600 tabular-nums"
              />
              <span className="text-[10px] text-slate-400">Auto: Girth / π</span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Height (m)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={heightM}
                onChange={(e) => {
                  setHeightM(e.target.value);
                  setAiFilledFields((prev) => ({ ...prev, height: false }));
                }}
                placeholder="Optional / AI"
                className={`w-full rounded-lg border px-3 py-2 font-mono text-sm tabular-nums ${
                  aiFilledFields.height ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                }`}
              />
              <span className="text-[10px] text-slate-400">
                {aiFilledFields.height ? (
                  <span className="font-medium text-[#14532D]">AI est.</span>
                ) : (
                  'Optional'
                )}
              </span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Canopy (m)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={canopyM}
                onChange={(e) => {
                  setCanopyM(e.target.value);
                  setAiFilledFields((prev) => ({ ...prev, canopy: false }));
                }}
                placeholder="Optional / AI"
                className={`w-full rounded-lg border px-3 py-2 font-mono text-sm tabular-nums ${
                  aiFilledFields.canopy ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-300'
                }`}
              />
              <span className="text-[10px] text-slate-400">
                {aiFilledFields.canopy ? (
                  <span className="font-medium text-[#14532D]">AI est.</span>
                ) : (
                  'Optional'
                )}
              </span>
            </div>
          </div>

          {/* 5-Point Health Rating System + Embedded Rubric */}
          <div className="space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-800">3. Health Rating Rubric (0–5)</label>
              <span className="text-xs text-slate-500">Tap rating matching visual inspection</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {HEALTH_RUBRIC.map((item) => {
                const selected = healthScore === item.score;
                return (
                  <button
                    key={item.score}
                    type="button"
                    onClick={() => handleHealthChange(item.score)}
                    className={`flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-[#14532D] bg-emerald-50/60'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold text-white"
                      style={{ backgroundColor: item.color }}
                    >
                      {item.score}
                    </span>
                    <div>
                      <div className="text-xs font-semibold text-slate-900">{item.label}</div>
                      <div className="text-[11px] leading-snug text-slate-500">{item.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-slate-100 pt-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Survey Date &amp; Time</label>
              <input
                type="datetime-local"
                required
                value={surveyDate}
                onChange={(e) => setSurveyDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Surveyor Name</label>
              <input
                type="text"
                required
                value={surveyorName}
                onChange={(e) => setSurveyorName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Tree Condition Notes</label>
            <textarea
              rows={2}
              value={conditionNotes}
              onChange={(e) => setConditionNotes(e.target.value)}
              placeholder="Foliage condition, pests, pruning marks, proximity to walkways..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {/* Section 4: Tree Photographs + Inline Gemini Vision AI Health Analysis */}
          {renderPhotoAndAIPanel(false)}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="submit"
              disabled={submitting || aiAnalyzing}
              className="w-full rounded-lg bg-[#14532D] px-6 py-3 text-sm font-semibold text-white hover:bg-[#166534] disabled:opacity-60 sm:w-auto"
            >
              {submitting ? 'Submitting...' : isOnline ? 'Submit Tree Entry' : 'Save Offline Draft'}
            </button>
          </div>
        </div>
      </div>
      )}

      <CameraCaptureModal
        isOpen={cameraOpen}
        remainingSlots={Math.max(0, MAX_FIELD_AI_PHOTOS - photos.length)}
        onCapture={(file) => {
          handleAddPhotos([file]);
        }}
        onFallbackUpload={() => cameraInputRef.current?.click()}
        onClose={() => setCameraOpen(false)}
      />

      <MobileQRModal
        isOpen={qrOpen}
        defaultTargetTab="register"
        userRole={user.role}
        onClose={() => setQrOpen(false)}
      />
    </form>
  );
};

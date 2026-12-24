import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { MarkerClusterGroup } from 'leaflet.markercluster';
import { HeatLayer } from 'leaflet.heat';
import {
  ArrowUpDown,
  Compass,
  Flame,
  Info,
  Layers,
  List,
  Map as MapIcon,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { apiFetch, resolveApiUrl } from '../lib/api';
import { POOR_GPS_ACCURACY_M, requestHighAccuracyLocation } from '../lib/geolocation';
import { getHealthMeta, HEALTH_RUBRIC, type Species, type TreeRecord, type User, type Zone } from '../types';

// Verified OpenStreetMap center for BMSIT, Avalahalli, Yelahanka, Bengaluru
const BMSIT_CENTER: [number, number] = [13.1337434, 77.5681741];

interface CampusMapViewProps {
  user: User | null;
  speciesList: Species[];
  zones: Zone[];
  realtimeTick?: number;
  geojsonTick?: number;
  onSelectTree: (treeId: number) => void;
  onQuickRegisterAt?: (lat: number, lng: number) => void;
}

export const CampusMapView: React.FC<CampusMapViewProps> = ({
  user,
  speciesList,
  zones,
  realtimeTick = 0,
  geojsonTick = 0,
  onSelectTree,
  onQuickRegisterAt,
}) => {
  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const osmLayerRef = useRef<L.TileLayer | null>(null);
  const satLayerRef = useRef<L.TileLayer | null>(null);
  const boundaryLayerRef = useRef<L.GeoJSON | null>(null);
  const buildingsLayerRef = useRef<L.GeoJSON | null>(null);
  const roadsLayerRef = useRef<L.GeoJSON | null>(null);
  const zonesLayerRef = useRef<L.LayerGroup | null>(null);
  const clusterGroupRef = useRef<any>(null);
  const nonClusterGroupRef = useRef<L.LayerGroup | null>(null);
  const heatLayerRef = useRef<any>(null);
  const userLocationLayerRef = useRef<L.LayerGroup | null>(null);
  const hasLoadedTreesRef = useRef(false);

  const [trees, setTrees] = useState<TreeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'map' | 'list'>('map');
  const [baseLayer, setBaseLayer] = useState<'street' | 'satellite'>('street');
  const [showBoundary, setShowBoundary] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [useClustering, setUseClustering] = useState(true);
  const [scaleByGirth, setScaleByGirth] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [pickLocationMode, setPickLocationMode] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [mobileLayersOpen, setMobileLayersOpen] = useState(false);
  const [mobileLegendOpen, setMobileLegendOpen] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [healthFilter, setHealthFilter] = useState<string>('All');
  const [speciesFilter, setSpeciesFilter] = useState<string>('All');
  const [zoneFilter, setZoneFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [surveyDate, setSurveyDate] = useState<string>('');
  const [minGirth, setMinGirth] = useState<string>('');
  const [maxGirth, setMaxGirth] = useState<string>('');

  // List view sorting & pagination
  const [sortField, setSortField] = useState<'tree_code' | 'common_name' | 'current_girth_cm' | 'current_health_score' | 'last_survey_date'>('tree_code');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const markerByIdRef = useRef<Map<number, L.CircleMarker>>(new Map());

  // Load filtered trees
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams();
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    if (healthFilter !== 'All') params.set('health_score', healthFilter);
    if (speciesFilter !== 'All') params.set('species_id', speciesFilter);
    if (zoneFilter !== 'All') params.set('zone_id', zoneFilter);
    if (statusFilter !== 'All') params.set('status', statusFilter);
    if (surveyDate) params.set('date', surveyDate);
    if (minGirth) params.set('min_girth', minGirth);
    if (maxGirth) params.set('max_girth', maxGirth);
    if (user?.role === 'student') params.set('mine', '1');

    if (!hasLoadedTreesRef.current) setLoading(true);
    apiFetch<{ trees: TreeRecord[] }>(`/api/trees?${params.toString()}`)
      .then((res) => {
        if (active) {
          setTrees(res.trees || []);
          if (!hasLoadedTreesRef.current) setPage(1);
          hasLoadedTreesRef.current = true;
        }
      })
      .catch(() => {
        if (active && !hasLoadedTreesRef.current) setTrees([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [searchQuery, healthFilter, speciesFilter, zoneFilter, statusFilter, surveyDate, minGirth, maxGirth, user, realtimeTick]);

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const campusMaxBounds = L.latLngBounds([13.128, 77.561], [13.140, 77.575]);
    const map = L.map(mapContainerRef.current, {
      center: BMSIT_CENTER,
      zoom: 17,
      minZoom: 15,
      maxZoom: 20,
      maxBounds: campusMaxBounds,
      maxBoundsViscosity: 0.8,
      zoomControl: false,
    });

    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap contributors',
    });

    const esriSat = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxNativeZoom: 18,
        maxZoom: 20,
        attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
      }
    );

    osm.addTo(map);
    L.control.scale({ metric: true, imperial: false, position: 'bottomleft' }).addTo(map);

    osmLayerRef.current = osm;
    satLayerRef.current = esriSat;
    zonesLayerRef.current = L.layerGroup().addTo(map);
    userLocationLayerRef.current = L.layerGroup().addTo(map);
    nonClusterGroupRef.current = L.layerGroup().addTo(map);
    clusterGroupRef.current = new MarkerClusterGroup({
      maxClusterRadius: 36,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
    });
    map.addLayer(clusterGroupRef.current);

    // Load verified campus GeoJSON layers separated from app code
    Promise.all([
      fetch(resolveApiUrl('/api/geojson/boundary')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/buildings')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/roads')).then((r) => r.json()),
    ])
      .then(([boundaryGeo, buildingsGeo, roadsGeo]) => {
        if (!mapRef.current) return;

        roadsLayerRef.current = L.geoJSON(roadsGeo, {
          style: (feature) => ({
            color: feature?.properties?.highway === 'primary' ? '#475569' : '#64748B',
            weight: feature?.properties?.highway === 'primary' ? 3 : 1.8,
            opacity: 0.75,
            dashArray: feature?.properties?.highway === 'service' ? '4 4' : undefined,
          }),
        }).addTo(map);

        boundaryLayerRef.current = L.geoJSON(boundaryGeo, {
          style: {
            color: '#14532D',
            weight: 3,
            opacity: 0.95,
            fillColor: '#22C55E',
            fillOpacity: 0.05,
            dashArray: '8 4',
          },
        }).addTo(map);

        buildingsLayerRef.current = L.geoJSON(buildingsGeo, {
          pointToLayer: (feature, latlng) => {
            const isGate = feature?.properties?.category === 'gate';
            return L.circleMarker(latlng, {
              radius: isGate ? 5 : 6,
              fillColor: isGate ? '#0F172A' : '#1E293B',
              color: '#FFFFFF',
              weight: 1.5,
              fillOpacity: 0.9,
            });
          },
          style: (feature) => {
            const cat = feature?.properties?.category;
            if (cat === 'green_space') {
              return { color: '#15803D', weight: 1.5, fillColor: '#4ADE80', fillOpacity: 0.25 };
            }
            if (cat === 'sports_ground') {
              return { color: '#0F766E', weight: 1.5, fillColor: '#2DD4BF', fillOpacity: 0.2 };
            }
            if (cat === 'parking') {
              return { color: '#475569', weight: 1, fillColor: '#94A3B8', fillOpacity: 0.28 };
            }
            if (cat === 'canteen') {
              return { color: '#B45309', weight: 1.5, fillColor: '#F59E0B', fillOpacity: 0.28 };
            }
            return { color: '#1E293B', weight: 1.5, fillColor: '#334155', fillOpacity: 0.32 };
          },
          onEachFeature: (feature, layer) => {
            const name = feature?.properties?.name;
            if (name && name !== 'Campus Building' && name !== 'Campus Gate') {
              layer.bindTooltip(String(name), {
                permanent: ['BS Narayan Block', 'CV Raman Block', 'Silver Jubilee Block', 'College Canteen A', 'Football/Cricket ground', 'BMS School of Architecture'].includes(name),
                direction: 'center',
                className: 'bmsit-building-label',
              });
            }
          },
        }).addTo(map);

        const bounds = boundaryLayerRef.current.getBounds();
        if (bounds.isValid()) {
          map.fitBounds(bounds, { padding: [24, 24] });
        }
      })
      .catch(() => {});

    mapRef.current = map;

    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setTimeout(() => map.invalidateSize(), 150);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    if (mapContainerRef.current) ro.observe(mapContainerRef.current);

    return () => {
      ro.disconnect();
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      map.remove();
      mapRef.current = null;
      nonClusterGroupRef.current = null;
      clusterGroupRef.current = null;
    };
  }, []);

  // Reload GeoJSON campus layers in real time when updated by Admin
  useEffect(() => {
    const map = mapRef.current;
    if (!map || geojsonTick === 0) return;

    Promise.all([
      fetch(resolveApiUrl('/api/geojson/boundary')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/buildings')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/roads')).then((r) => r.json()),
    ])
      .then(([boundaryGeo, buildingsGeo, roadsGeo]) => {
        if (!mapRef.current) return;
        if (roadsLayerRef.current) map.removeLayer(roadsLayerRef.current);
        if (boundaryLayerRef.current) map.removeLayer(boundaryLayerRef.current);
        if (buildingsLayerRef.current) map.removeLayer(buildingsLayerRef.current);

        roadsLayerRef.current = L.geoJSON(roadsGeo, {
          style: (feature) => ({
            color: feature?.properties?.highway === 'primary' ? '#475569' : '#64748B',
            weight: feature?.properties?.highway === 'primary' ? 3 : 1.8,
            opacity: 0.75,
            dashArray: feature?.properties?.highway === 'service' ? '4 4' : undefined,
          }),
        }).addTo(map);

        boundaryLayerRef.current = L.geoJSON(boundaryGeo, {
          style: {
            color: '#14532D',
            weight: 3,
            opacity: 0.95,
            fillColor: '#22C55E',
            fillOpacity: 0.05,
            dashArray: '8 4',
          },
        });
        if (showBoundary) boundaryLayerRef.current.addTo(map);

        buildingsLayerRef.current = L.geoJSON(buildingsGeo, {
          pointToLayer: (feature, latlng) => {
            const isGate = feature?.properties?.category === 'gate';
            return L.circleMarker(latlng, {
              radius: isGate ? 5 : 6,
              fillColor: isGate ? '#0F172A' : '#1E293B',
              color: '#FFFFFF',
              weight: 1.5,
              fillOpacity: 0.9,
            });
          },
          style: (feature) => {
            const cat = feature?.properties?.category;
            if (cat === 'green_space') {
              return { color: '#15803D', weight: 1.5, fillColor: '#4ADE80', fillOpacity: 0.25 };
            }
            if (cat === 'sports_ground') {
              return { color: '#0F766E', weight: 1.5, fillColor: '#2DD4BF', fillOpacity: 0.2 };
            }
            if (cat === 'parking') {
              return { color: '#475569', weight: 1, fillColor: '#94A3B8', fillOpacity: 0.28 };
            }
            if (cat === 'canteen') {
              return { color: '#B45309', weight: 1.5, fillColor: '#F59E0B', fillOpacity: 0.28 };
            }
            return { color: '#1E293B', weight: 1.5, fillColor: '#334155', fillOpacity: 0.32 };
          },
          onEachFeature: (feature, layer) => {
            const name = feature?.properties?.name;
            if (name && name !== 'Campus Building' && name !== 'Campus Gate') {
              layer.bindTooltip(String(name), {
                permanent: ['BS Narayan Block', 'CV Raman Block', 'Silver Jubilee Block', 'College Canteen A', 'Football/Cricket ground', 'BMS School of Architecture'].includes(name),
                direction: 'center',
                className: 'bmsit-building-label',
              });
            }
          },
        });
        if (showBuildings) buildingsLayerRef.current.addTo(map);
      })
      .catch(() => {});
  }, [geojsonTick, showBoundary, showBuildings]);

  // Base layer switch
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !osmLayerRef.current || !satLayerRef.current) return;
    if (baseLayer === 'satellite') {
      if (map.hasLayer(osmLayerRef.current)) map.removeLayer(osmLayerRef.current);
      if (!map.hasLayer(satLayerRef.current)) satLayerRef.current.addTo(map);
    } else {
      if (map.hasLayer(satLayerRef.current)) map.removeLayer(satLayerRef.current);
      if (!map.hasLayer(osmLayerRef.current)) osmLayerRef.current.addTo(map);
    }
  }, [baseLayer]);

  // Overlay toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (boundaryLayerRef.current) {
      if (showBoundary && !map.hasLayer(boundaryLayerRef.current)) boundaryLayerRef.current.addTo(map);
      if (!showBoundary && map.hasLayer(boundaryLayerRef.current)) map.removeLayer(boundaryLayerRef.current);
    }
    if (buildingsLayerRef.current) {
      if (showBuildings && !map.hasLayer(buildingsLayerRef.current)) buildingsLayerRef.current.addTo(map);
      if (!showBuildings && map.hasLayer(buildingsLayerRef.current)) map.removeLayer(buildingsLayerRef.current);
    }
  }, [showBoundary, showBuildings]);

  // Render Zone Polygons
  useEffect(() => {
    const map = mapRef.current;
    const zGroup = zonesLayerRef.current;
    if (!map || !zGroup) return;
    zGroup.clearLayers();
    if (!showZones) return;

    for (const z of zones) {
      if (!z.boundary_geojson) continue;
      try {
        const parsed = JSON.parse(z.boundary_geojson);
        const layer = L.geoJSON(parsed, {
          style: {
            color: z.color || '#166534',
            weight: 1.5,
            fillColor: z.color || '#166534',
            fillOpacity: 0.08,
          },
        });
        layer.bindTooltip(`${z.code}: ${z.name}`, { sticky: true });
        zGroup.addLayer(layer);
      } catch {
        // ignore invalid zone polygon
      }
    }
  }, [zones, showZones]);

  // Render Tree Markers + Clustering + Heatmap
  useEffect(() => {
    const map = mapRef.current;
    const cluster = clusterGroupRef.current;
    const nonClusterGroup = nonClusterGroupRef.current;
    if (!map || !cluster || !nonClusterGroup) return;

    cluster.clearLayers();
    nonClusterGroup.clearLayers();
    markerByIdRef.current.clear();
    if (heatLayerRef.current) {
      map.removeLayer(heatLayerRef.current);
      heatLayerRef.current = null;
    }

    for (const tree of trees) {
      const healthMeta = getHealthMeta(tree.current_health_score);
      const isDead = ['Dead', 'Felled', 'Missing'].includes(tree.status) || tree.current_health_score === 0;
      const fillColor = isDead ? '#64748B' : healthMeta.color;
      const scaledRadius = scaleByGirth
        ? Math.max(5, Math.min(14, 5 + (tree.current_girth_cm || 30) / 35))
        : 7;

      const marker = L.circleMarker([tree.latitude, tree.longitude], {
        radius: scaledRadius,
        fillColor,
        color: tree.verification_status === 'Pending' ? '#0F172A' : '#FFFFFF',
        weight: tree.verification_status === 'Pending' ? 2.5 : 2,
        opacity: 1,
        fillOpacity: 0.92,
      });
      markerByIdRef.current.set(tree.id, marker);

      // Build XSS-safe DOM popup (no raw HTML string interpolation)
      const popupRoot = document.createElement('div');
      popupRoot.className = 'w-[min(270px,calc(100vw-72px))] bg-white text-slate-900';

      if (tree.primary_photo) {
        const img = document.createElement('img');
        img.src = tree.primary_photo;
        img.alt = `${tree.common_name} (${tree.tree_code})`;
        img.className = 'h-32 w-full object-cover';
        popupRoot.appendChild(img);
      }

      const body = document.createElement('div');
      body.className = 'p-3.5 space-y-2';

      const headerRow = document.createElement('div');
      headerRow.className = 'flex items-start justify-between gap-2';

      const titleCol = document.createElement('div');
      const codeEl = document.createElement('div');
      codeEl.className = 'font-mono text-xs font-semibold text-[#14532D]';
      codeEl.textContent = tree.tree_code;
      const spEl = document.createElement('div');
      spEl.className = 'text-sm font-semibold text-slate-900 leading-tight';
      spEl.textContent = tree.common_name;
      const sciEl = document.createElement('div');
      sciEl.className = 'text-xs italic text-slate-500';
      sciEl.textContent = tree.scientific_name;
      titleCol.append(codeEl, spEl, sciEl);

      const healthEl = document.createElement('div');
      healthEl.className = 'text-right shrink-0';
      const scoreEl = document.createElement('div');
      scoreEl.className = 'text-xs font-semibold';
      scoreEl.style.color = fillColor;
      scoreEl.textContent = `${tree.current_health_score}/5 · ${healthMeta.label}`;
      const statusEl = document.createElement('div');
      statusEl.className = 'text-[11px] text-slate-500';
      statusEl.textContent = tree.status;
      healthEl.append(scoreEl, statusEl);

      headerRow.append(titleCol, healthEl);
      body.appendChild(headerRow);

      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-xs';
      const pairs: [string, string][] = [
        ['Girth', `${tree.current_girth_cm} cm`],
        ['Height', `${tree.current_height_m} m`],
        ['Zone', tree.zone_name || 'Unassigned'],
        ['Surveyed', (tree.last_survey_date || '').slice(0, 10)],
      ];
      for (const [k, v] of pairs) {
        const cell = document.createElement('div');
        const label = document.createElement('span');
        label.className = 'text-slate-400';
        label.textContent = `${k}: `;
        const val = document.createElement('span');
        val.className = 'font-medium text-slate-800';
        val.textContent = v;
        cell.append(label, val);
        grid.appendChild(cell);
      }
      body.appendChild(grid);

      if (tree.verification_status !== 'Approved') {
        const pendEl = document.createElement('div');
        pendEl.className = 'text-[11px] font-medium text-amber-700';
        pendEl.textContent = `Verification: ${tree.verification_status}`;
        body.appendChild(pendEl);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'mt-1 w-full rounded-lg bg-[#14532D] px-3 py-2 text-xs font-medium text-white hover:bg-[#166534] transition-colors';
      btn.textContent = 'View Details & Survey History';
      btn.addEventListener('click', () => onSelectTree(tree.id));
      body.appendChild(btn);

      popupRoot.appendChild(body);
      marker.bindPopup(popupRoot);

      if (useClustering) {
        cluster.addLayer(marker);
      } else {
        nonClusterGroup.addLayer(marker);
      }
    }

    if (showHeatmap && trees.length > 0) {
      const points = trees.map((t) => [t.latitude, t.longitude, Math.max(0.3, (t.current_health_score + 1) / 6)]);
      heatLayerRef.current = new HeatLayer(points as any, {
        radius: 26,
        blur: 18,
        maxZoom: 19,
        gradient: { 0.2: '#DCFCE7', 0.5: '#22C55E', 0.8: '#15803D', 1.0: '#14532D' },
      });
      heatLayerRef.current.addTo(map);
    }
  }, [trees, showHeatmap, useClustering, scaleByGirth, onSelectTree]);

  // Click map to pick exact tree coordinates when in pickLocationMode
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !onQuickRegisterAt || !pickLocationMode) return;

    const container = map.getContainer();
    container.style.cursor = 'crosshair';
    const onMapClick = (e: L.LeafletMouseEvent) => {
      setPickLocationMode(false);
      onQuickRegisterAt(Number(e.latlng.lat.toFixed(7)), Number(e.latlng.lng.toFixed(7)));
    };
    map.on('click', onMapClick);

    return () => {
      container.style.cursor = '';
      map.off('click', onMapClick);
    };
  }, [pickLocationMode, onQuickRegisterAt]);

  async function handleLocateMe() {
    setLocating(true);
    setLocationNote(null);
    try {
      const reading = await requestHighAccuracyLocation(15000);
      const { latitude, longitude, accuracy } = reading;
      const campusMaxBounds = L.latLngBounds([13.128, 77.561], [13.140, 77.575]);
      const accuracyWarn =
        accuracy > POOR_GPS_ACCURACY_M ? ` — poor accuracy (>${POOR_GPS_ACCURACY_M} m), move outdoors to retry` : '';
      const map = mapRef.current;
      const uLayer = userLocationLayerRef.current;
      if (map && uLayer) {
        uLayer.clearLayers();
        L.circle([latitude, longitude], {
          radius: accuracy,
          color: accuracy > POOR_GPS_ACCURACY_M ? '#D97706' : '#2563EB',
          fillColor: accuracy > POOR_GPS_ACCURACY_M ? '#F59E0B' : '#3B82F6',
          fillOpacity: 0.14,
          weight: 1.5,
        }).addTo(uLayer);
        L.circleMarker([latitude, longitude], {
          radius: 7,
          color: '#FFFFFF',
          fillColor: accuracy > POOR_GPS_ACCURACY_M ? '#D97706' : '#2563EB',
          fillOpacity: 1,
          weight: 2,
        })
          .bindTooltip(`Your GPS (±${Math.round(accuracy)} m)`)
          .addTo(uLayer);
        if (campusMaxBounds.contains([latitude, longitude])) {
          map.setView([latitude, longitude], 18);
        }
      }
      if (!campusMaxBounds.contains([latitude, longitude])) {
        setLocationNote(
          `Device GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)} (±${Math.round(accuracy)} m) — outside BMSIT campus bounds${accuracyWarn}.`
        );
      } else {
        setLocationNote(
          `GPS locked: ${latitude.toFixed(6)}, ${longitude.toFixed(6)} (±${Math.round(accuracy)} m)${accuracyWarn}.`
        );
      }
    } catch (err: any) {
      setLocationNote(err?.message || 'Unable to detect your GPS location.');
    } finally {
      setLocating(false);
    }
  }

  function handleResetView() {
    const map = mapRef.current;
    if (!map) return;
    if (boundaryLayerRef.current && boundaryLayerRef.current.getBounds().isValid()) {
      map.fitBounds(boundaryLayerRef.current.getBounds(), { padding: [24, 24] });
    } else {
      map.setView(BMSIT_CENTER, 17);
    }
  }

  function toggleFullscreen() {
    if (!mapWrapperRef.current) return;
    if (!document.fullscreenElement) {
      mapWrapperRef.current.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  const counts = useMemo(() => {
    const healthy = trees.filter((t) => t.current_health_score >= 4 && !['Dead', 'Felled', 'Missing'].includes(t.status)).length;
    const attention = trees.filter((t) => t.current_health_score >= 1 && t.current_health_score <= 3 && !['Dead', 'Felled', 'Missing'].includes(t.status)).length;
    const lost = trees.filter((t) => t.current_health_score === 0 || ['Dead', 'Felled', 'Missing'].includes(t.status)).length;
    return { total: trees.length, healthy, attention, lost };
  }, [trees]);

  const sortedTrees = useMemo(() => {
    const copy = [...trees];
    copy.sort((a, b) => {
      const av = a[sortField] ?? '';
      const bv = b[sortField] ?? '';
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av;
      }
      return sortDir === 'asc'
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    });
    return copy;
  }, [trees, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedTrees.length / pageSize));
  const pagedTrees = sortedTrees.slice((page - 1) * pageSize, page * pageSize);

  function toggleSort(field: typeof sortField) {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  }

  function handleZoomToTree(tree: TreeRecord) {
    setViewMode('map');
    setTimeout(() => {
      const map = mapRef.current;
      if (map) {
        map.invalidateSize();
        map.setView([tree.latitude, tree.longitude], 19);
        const mk = markerByIdRef.current.get(tree.id);
        if (mk) mk.openPopup();
      }
    }, 80);
  }

  return (
    <div ref={mapWrapperRef} className="flex h-full flex-col gap-3 bg-[#F6F8F6]">
      {/* Map Toolbar */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 sm:px-4 sm:py-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2 min-w-0 lg:flex-1">
          <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] lg:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Tree ID, species, zone, or surveyor..."
              className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-[#14532D] focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              showFilters
                ? 'border-[#14532D] bg-[#14532D] text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters
          </button>

          <div className="flex items-center rounded-lg bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => {
                setViewMode('map');
                setTimeout(() => mapRef.current?.invalidateSize(), 60);
              }}
              className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                viewMode === 'map' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MapIcon className="h-3.5 w-3.5" /> Map
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                viewMode === 'list' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="h-3.5 w-3.5" /> Table ({counts.total})
            </button>
          </div>

          <div className="flex items-center rounded-lg bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setBaseLayer('street')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                baseLayer === 'street' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Street
            </button>
            <button
              type="button"
              onClick={() => setBaseLayer('satellite')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                baseLayer === 'satellite' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Satellite
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={locating}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Compass className="h-3.5 w-3.5 text-[#14532D]" />
            {locating ? 'Locating...' : 'Locate Me'}
          </button>

          <button
            type="button"
            onClick={() => setShowHeatmap((v) => !v)}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              showHeatmap
                ? 'border-[#14532D] bg-emerald-50 text-[#14532D]'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            Heatmap
          </button>

          {onQuickRegisterAt && (
            <>
              <button
                type="button"
                onClick={() => {
                  setViewMode('map');
                  setPickLocationMode((v) => !v);
                }}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  pickLocationMode
                    ? 'border-amber-500 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MapPin className="h-3.5 w-3.5 text-[#14532D]" />
                {pickLocationMode ? 'Tap Map to Place Tree...' : 'Pick Spot on Map'}
              </button>

              <button
                type="button"
                onClick={() => {
                  const c = mapRef.current?.getCenter();
                  onQuickRegisterAt(c?.lat ?? BMSIT_CENTER[0], c?.lng ?? BMSIT_CENTER[1]);
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#14532D] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#166534] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add / Log Tree
              </button>
            </>
          )}
        </div>
      </div>

      {pickLocationMode && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900">
          Click or tap the exact tree location on the BMSIT campus map to open the registration form at those coordinates.
        </div>
      )}

      {/* Expandable GIS Filter Bar */}
      {showFilters && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Health Score</label>
            <select
              value={healthFilter}
              onChange={(e) => setHealthFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="All">All Scores</option>
              <option value="healthy">Healthy (4–5)</option>
              <option value="attention">Needs Attention (1–3)</option>
              {HEALTH_RUBRIC.map((h) => (
                <option key={h.score} value={String(h.score)}>
                  Score {h.score} — {h.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Species</label>
            <select
              value={speciesFilter}
              onChange={(e) => setSpeciesFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="All">All Species</option>
              {speciesList.map((sp) => (
                <option key={sp.id} value={String(sp.id)}>
                  {sp.common_name} ({sp.scientific_name})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Campus Zone</label>
            <select
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="All">All Zones</option>
              {zones.map((z) => (
                <option key={z.id} value={String(z.id)}>
                  {z.code} — {z.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Tree Status</label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
            >
              <option value="All">All Statuses</option>
              <option value="Alive">Alive</option>
              <option value="Newly Planted">Newly Planted</option>
              <option value="Dead">Dead</option>
              <option value="Felled">Felled</option>
              <option value="Missing">Missing</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Min Girth (cm)</label>
            <input
              type="number"
              min="0"
              value={minGirth}
              onChange={(e) => setMinGirth(e.target.value)}
              placeholder="e.g. 20"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs text-slate-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Max Girth (cm)</label>
            <input
              type="number"
              min="0"
              value={maxGirth}
              onChange={(e) => setMaxGirth(e.target.value)}
              placeholder="e.g. 300"
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs text-slate-800"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Survey Snapshot Date</label>
            <input
              type="date"
              value={surveyDate}
              onChange={(e) => setSurveyDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800"
            />
          </div>
          <div className="flex flex-col justify-end">
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setHealthFilter('All');
                setSpeciesFilter('All');
                setZoneFilter('All');
                setStatusFilter('All');
                setSurveyDate('');
                setMinGirth('');
                setMaxGirth('');
              }}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Clear All Filters
            </button>
          </div>
        </div>
      )}

      {locationNote && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900">
          {locationNote}
        </div>
      )}

      {/* Sortable Paginated Table / Mobile Card List View */}
      {viewMode === 'list' && (
        <div className="flex-1 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Campus Tree Inventory List ({sortedTrees.length})</h3>
              <p className="text-xs text-slate-500">Tap any entry to zoom the map directly to that tree</p>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-600 tabular-nums">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="min-h-[34px] rounded border border-slate-200 px-2.5 py-1 disabled:opacity-40"
              >
                Prev
              </button>
              <span>Page {page} of {totalPages}</span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="min-h-[34px] rounded border border-slate-200 px-2.5 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>

          {pagedTrees.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No trees match the current search or filters.
            </div>
          ) : (
            <>
              {/* Mobile Cards */}
              <div className="divide-y divide-slate-100 sm:hidden">
                {pagedTrees.map((t) => {
                  const hm = getHealthMeta(t.current_health_score);
                  return (
                    <div
                      key={t.id}
                      onClick={() => handleZoomToTree(t)}
                      className="flex items-center justify-between gap-3 py-3 cursor-pointer"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-[#14532D]">{t.tree_code}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-slate-900 truncate">{t.common_name}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {t.zone_name || 'Unassigned'} · {t.current_girth_cm} cm · {t.status}
                        </div>
                        <div className="text-[11px] font-medium" style={{ color: hm.color }}>
                          Health {t.current_health_score}/5 · {hm.label}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectTree(t.id);
                        }}
                        className="min-h-[36px] shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-[#14532D] hover:bg-emerald-50"
                      >
                        Open
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Tablet & Desktop Table */}
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">
                        <button type="button" onClick={() => toggleSort('tree_code')} className="inline-flex items-center gap-1 hover:text-slate-900">
                          Tree ID <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="py-2 pr-3 font-medium">
                        <button type="button" onClick={() => toggleSort('common_name')} className="inline-flex items-center gap-1 hover:text-slate-900">
                          Species <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="py-2 pr-3 font-medium">Zone</th>
                      <th className="py-2 pr-3 text-right font-medium">
                        <button type="button" onClick={() => toggleSort('current_girth_cm')} className="inline-flex items-center gap-1 hover:text-slate-900">
                          Girth <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="py-2 pr-3 font-medium">
                        <button type="button" onClick={() => toggleSort('current_health_score')} className="inline-flex items-center gap-1 hover:text-slate-900">
                          Health <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">
                        <button type="button" onClick={() => toggleSort('last_survey_date')} className="inline-flex items-center gap-1 hover:text-slate-900">
                          Surveyed <ArrowUpDown className="h-3 w-3" />
                        </button>
                      </th>
                      <th className="py-2 text-right font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedTrees.map((t) => {
                      const hm = getHealthMeta(t.current_health_score);
                      return (
                        <tr
                          key={t.id}
                          onClick={() => handleZoomToTree(t)}
                          className="cursor-pointer hover:bg-slate-50"
                        >
                          <td className="py-2.5 pr-3 font-mono font-semibold text-[#14532D]">{t.tree_code}</td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-900">{t.common_name}</div>
                            <div className="text-[11px] italic text-slate-400">{t.scientific_name}</div>
                          </td>
                          <td className="py-2.5 pr-3 text-slate-600">{t.zone_name || '—'}</td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{t.current_girth_cm} cm</td>
                          <td className="py-2.5 pr-3 font-medium" style={{ color: hm.color }}>
                            {t.current_health_score}/5 · {hm.label}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-700">{t.status}</td>
                          <td className="py-2.5 pr-3 font-mono text-slate-500 tabular-nums">
                            {(t.last_survey_date || '').slice(0, 10)}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTree(t.id);
                              }}
                              className="rounded border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-[#14532D] hover:bg-emerald-50"
                            >
                              Open
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Map Viewport + Floating Controls + Legend */}
      <div
        className={`relative flex-1 overflow-hidden rounded-xl border border-slate-200 bg-white ${
          isFullscreen
            ? 'h-dvh rounded-none border-0'
            : 'h-[calc(100dvh-230px)] min-h-[380px] sm:min-h-[480px] lg:min-h-[540px]'
        } ${viewMode === 'list' ? 'hidden' : ''}`}
      >
        <div ref={mapContainerRef} className="h-full w-full" />

        {/* Right Top Zoom & Fullscreen Controls */}
        <div className="absolute right-2.5 top-2.5 z-[400] flex flex-col gap-1.5 sm:right-3 sm:top-3">
          <button
            type="button"
            onClick={() => mapRef.current?.zoomIn()}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
            title="Zoom in"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.zoomOut()}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
            title="Zoom out"
          >
            <Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleResetView}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
            title="Fit BMSIT Campus"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>

        {/* Left Top Layer Toggles (Collapsible on mobile, expanded on sm+) */}
        <div className="absolute left-2.5 top-2.5 z-[400] sm:left-3 sm:top-3">
          <button
            type="button"
            onClick={() => setMobileLayersOpen((v) => !v)}
            className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs font-semibold text-slate-700 shadow-sm backdrop-blur-xs sm:hidden"
          >
            <Layers className="h-3.5 w-3.5 text-[#14532D]" />
            Layers
          </button>
          <div
            className={`${
              mobileLayersOpen ? 'mt-1.5 block' : 'hidden'
            } rounded-lg border border-slate-200 bg-white/95 p-2.5 shadow-sm backdrop-blur-xs sm:block`}
          >
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
              <Layers className="h-3.5 w-3.5 text-[#14532D]" />
              GIS Layers
            </div>
            <div className="space-y-1.5 text-xs text-slate-700">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={showBoundary} onChange={(e) => setShowBoundary(e.target.checked)} className="accent-[#14532D]" />
                Campus Boundary
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={showBuildings} onChange={(e) => setShowBuildings(e.target.checked)} className="accent-[#14532D]" />
                OSM Buildings &amp; Landmarks
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={showZones} onChange={(e) => setShowZones(e.target.checked)} className="accent-[#14532D]" />
                Survey Zones
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={useClustering} onChange={(e) => setUseClustering(e.target.checked)} className="accent-[#14532D]" />
                Marker Clustering
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={scaleByGirth} onChange={(e) => setScaleByGirth(e.target.checked)} className="accent-[#14532D]" />
                Scale Size by Girth
              </label>
            </div>
          </div>
        </div>

        {/* Bottom Right Map Legend (Collapsible on mobile, expanded on sm+) */}
        <div className="absolute bottom-2.5 right-2.5 z-[400] flex flex-col items-end sm:bottom-3 sm:right-3">
          <div
            className={`${
              mobileLegendOpen ? 'mb-1.5 block' : 'hidden'
            } max-w-[230px] rounded-lg border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur-xs sm:mb-0 sm:block`}
          >
            <div className="mb-1.5 text-[11px] font-semibold text-slate-800">Tree Health Legend</div>
            <div className="space-y-1 text-[11px] text-slate-700">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#16A34A] shrink-0" />
                <span>Score 4–5 · Healthy</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#EAB308] shrink-0" />
                <span>Score 3 · Fair</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#EA580C] shrink-0" />
                <span>Score 2 · Poor</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#DC2626] shrink-0" />
                <span>Score 1 · Critical</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-[#64748B] shrink-0" />
                <span>Dead / Felled / Missing</span>
              </div>
            </div>
            <div className="mt-2 border-t border-slate-100 pt-1.5 text-[10px] text-slate-500">
              OSM Verified · 13.1337° N, 77.5682° E
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileLegendOpen((v) => !v)}
            className="flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm backdrop-blur-xs sm:hidden"
          >
            <Info className="h-3.5 w-3.5 text-[#14532D]" />
            {mobileLegendOpen ? 'Hide Legend' : 'Legend'}
          </button>
        </div>

        {/* Empty State Notice when 0 trees match */}
        {!loading && trees.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-14 z-[400] flex justify-center px-3 sm:px-4">
            <div className="pointer-events-auto max-w-md rounded-lg border border-slate-200 bg-white/95 px-3.5 py-2 text-center shadow-sm backdrop-blur-xs sm:px-4 sm:py-2.5">
              <p className="text-xs font-medium text-slate-800">
                No approved trees match the current map filter.
              </p>
              <p className="text-[11px] text-slate-500">
                {onQuickRegisterAt
                  ? 'Verified BMSIT OpenStreetMap buildings, boundary, and zones are active. Tap "Add / Log Tree" or "Pick Spot on Map" to register a tree.'
                  : 'Verified BMSIT OpenStreetMap buildings, boundary, and zones are active. Approved campus trees appear here once verified.'}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

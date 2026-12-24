import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Calendar, Pause, Play, RotateCcw } from 'lucide-react';
import { apiFetch, resolveApiUrl } from '../lib/api';
import { getHealthMeta, type LossStats, type TreeRecord } from '../types';

const BMSIT_CENTER: [number, number] = [13.1337434, 77.5681741];

interface TemporalChangeViewProps {
  realtimeTick?: number;
  onSelectTree: (treeId: number) => void;
}

export const TemporalChangeView: React.FC<TemporalChangeViewProps> = ({
  realtimeTick = 0,
  onSelectTree,
}) => {
  const mapEl = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);

  const [lossData, setLossData] = useState<LossStats | null>(null);
  const [snapshotTrees, setSnapshotTrees] = useState<TreeRecord[]>([]);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [sliderIdx, setSliderIdx] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [viewMode, setViewMode] = useState<'snapshot' | 'diff'>('diff');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (realtimeTick === 0) setLoading(true);
    const params = new URLSearchParams();
    if (fromDate) params.set('from_date', fromDate);
    if (toDate) params.set('to_date', toDate);

    apiFetch<LossStats>(`/api/stats/loss?${params.toString()}`)
      .then((res) => {
        setLossData(res);
        if (!fromDate && res.fromDate) setFromDate(res.fromDate);
        if (!toDate && res.toDate) setToDate(res.toDate);
        if (res.dates.length > 0 && sliderIdx >= res.dates.length) {
          setSliderIdx(res.dates.length - 1);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [fromDate, toDate, realtimeTick]);

  // Load snapshot trees at selected timeline date
  useEffect(() => {
    const dates = lossData?.dates || [];
    const activeDate = dates[sliderIdx] || toDate;
    if (!activeDate) {
      setSnapshotTrees([]);
      return;
    }
    apiFetch<{ trees: TreeRecord[] }>(`/api/trees?date=${encodeURIComponent(activeDate)}`)
      .then((r) => setSnapshotTrees(r.trees || []))
      .catch(() => setSnapshotTrees([]));
  }, [lossData?.dates, sliderIdx, toDate, realtimeTick]);

  // Playback timer across real survey dates
  useEffect(() => {
    const dates = lossData?.dates || [];
    if (!isPlaying || dates.length < 2) return;
    const id = setInterval(() => {
      setSliderIdx((prev) => {
        if (prev + 1 >= dates.length) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 1300);
    return () => clearInterval(id);
  }, [isPlaying, lossData?.dates]);

  // Initialize Map
  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    const map = L.map(mapEl.current, { center: BMSIT_CENTER, zoom: 17, maxZoom: 20 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxNativeZoom: 19,
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    Promise.all([
      fetch(resolveApiUrl('/api/geojson/boundary')).then((r) => r.json()),
      fetch(resolveApiUrl('/api/geojson/buildings')).then((r) => r.json()),
    ])
      .then(([boundary, buildings]) => {
        L.geoJSON(boundary, { style: { color: '#14532D', weight: 2.5, fillOpacity: 0.04, dashArray: '6 4' } }).addTo(map);
        L.geoJSON(buildings, { style: { color: '#334155', weight: 1, fillOpacity: 0.2 } }).addTo(map);
      })
      .catch(() => {});

    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.invalidateSize();
    });
    if (mapEl.current) ro.observe(mapEl.current);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Render either snapshot markers or diff markers
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (viewMode === 'diff' && lossData) {
      for (const ch of lossData.changes) {
        const colorMap: Record<string, string> = {
          newly_planted: '#0D9488',
          lost: '#DC2626',
          improved: '#16A34A',
          declined: '#EA580C',
        };
        const labelMap: Record<string, string> = {
          newly_planted: 'Newly Planted',
          lost: 'Lost / Dead / Felled',
          improved: 'Health Improved',
          declined: 'Health Declined',
        };
        const marker = L.circleMarker([ch.latitude, ch.longitude], {
          radius: 8,
          fillColor: colorMap[ch.changeType] || '#64748B',
          color: '#FFFFFF',
          weight: 2,
          fillOpacity: 0.92,
        });
        const root = document.createElement('div');
        root.className = 'p-3 text-xs space-y-1';
        const title = document.createElement('div');
        title.className = 'font-semibold text-slate-900';
        title.textContent = `${ch.tree_code} · ${ch.common_name}`;
        const sub = document.createElement('div');
        sub.className = 'font-medium';
        sub.style.color = colorMap[ch.changeType];
        sub.textContent = labelMap[ch.changeType];
        const btn = document.createElement('button');
        btn.className = 'mt-1 rounded bg-[#14532D] px-2.5 py-1 text-[11px] text-white';
        btn.textContent = 'View Tree History';
        btn.addEventListener('click', () => onSelectTree(ch.id));
        root.append(title, sub, btn);
        marker.bindPopup(root);
        layer.addLayer(marker);
      }
    } else {
      for (const t of snapshotTrees) {
        const hm = getHealthMeta(t.current_health_score);
        const marker = L.circleMarker([t.latitude, t.longitude], {
          radius: 7,
          fillColor: hm.color,
          color: '#FFFFFF',
          weight: 2,
          fillOpacity: 0.92,
        });
        const root = document.createElement('div');
        root.className = 'p-3 text-xs space-y-1';
        const title = document.createElement('div');
        title.className = 'font-semibold text-slate-900';
        title.textContent = `${t.tree_code} · ${t.common_name}`;
        const meta = document.createElement('div');
        meta.className = 'text-slate-600';
        meta.textContent = `Health ${t.current_health_score}/5 (${hm.label}) · ${t.status}`;
        const btn = document.createElement('button');
        btn.className = 'mt-1 rounded bg-[#14532D] px-2.5 py-1 text-[11px] text-white';
        btn.textContent = 'View History';
        btn.addEventListener('click', () => onSelectTree(t.id));
        root.append(title, meta, btn);
        marker.bindPopup(root);
        layer.addLayer(marker);
      }
    }
  }, [viewMode, lossData, snapshotTrees, onSelectTree]);

  const dates = lossData?.dates || [];
  const activeSnapshotDate = dates[sliderIdx] || 'No surveys yet';
  const m = lossData?.metrics;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Green Cover Change Visualization</h2>
          <p className="text-xs text-slate-500">
            Strictly computed from recorded survey snapshots — zero fabricated historical data
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setViewMode('diff')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              viewMode === 'diff' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Date Comparison
          </button>
          <button
            type="button"
            onClick={() => setViewMode('snapshot')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              viewMode === 'snapshot' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Timeline Playback
          </button>
        </div>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Total Trees Lost</div>
          <div className="mt-1 font-mono text-xl font-semibold text-red-700 tabular-nums">{m?.totalLost ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Newly Planted</div>
          <div className="mt-1 font-mono text-xl font-semibold text-teal-700 tabular-nums">{m?.newlyPlanted ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Net Tree Change</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {m ? (m.netChange >= 0 ? `+${m.netChange}` : m.netChange) : 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Canopy Change</div>
          <div className="mt-1 font-mono text-xl font-semibold text-[#14532D] tabular-nums">
            {m ? `${m.canopyAreaChangeM2 >= 0 ? '+' : ''}${m.canopyAreaChangeM2} m²` : '0 m²'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Health Improved</div>
          <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 tabular-nums">{m?.healthImprovements ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] text-slate-500">Health Declined</div>
          <div className="mt-1 font-mono text-xl font-semibold text-amber-700 tabular-nums">{m?.healthDeclines ?? 0}</div>
        </div>
      </div>

      {/* Controls: Date Comparison + Timeline Slider */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-4 lg:grid-cols-2">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Baseline Survey Date</label>
            <select
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              disabled={dates.length === 0}
              className="rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs"
            >
              {dates.length === 0 && <option value="">No survey dates</option>}
              {dates.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Comparison Date</label>
            <select
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              disabled={dates.length === 0}
              className="rounded-lg border border-slate-200 px-3 py-1.5 font-mono text-xs"
            >
              {dates.length === 0 && <option value="">No survey dates</option>}
              {dates.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
              <Calendar className="h-3.5 w-3.5 text-[#14532D]" />
              Timeline Snapshot: <strong className="font-mono">{activeSnapshotDate}</strong>
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={dates.length < 2}
                onClick={() => {
                  setViewMode('snapshot');
                  setIsPlaying((p) => !p);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                disabled={dates.length === 0}
                onClick={() => { setIsPlaying(false); setSliderIdx(0); }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(0, dates.length - 1)}
            value={sliderIdx}
            disabled={dates.length <= 1}
            onChange={(e) => {
              setViewMode('snapshot');
              setSliderIdx(Number(e.target.value));
            }}
            className="w-full accent-[#14532D]"
          />
        </div>
      </div>

      {/* Temporal Map + Legend */}
      <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div ref={mapEl} className="h-[340px] w-full sm:h-[420px] lg:h-[460px]" />
        {!loading && dates.length === 0 && (
          <div className="absolute inset-x-0 bottom-6 z-[400] flex justify-center px-4">
            <div className="rounded-lg border border-slate-200 bg-white/95 px-4 py-2.5 text-center text-xs text-slate-700 shadow-sm">
              No approved multi-date surveys recorded yet. Log initial and repeat surveys to visualize canopy and health changes over time.
            </div>
          </div>
        )}
      </div>

      {/* Zone-wise Green Cover Loss & Planting Breakdown */}
      {lossData?.zoneBreakdown && lossData.zoneBreakdown.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Zone-Wise Green Cover Change</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Campus Zone</th>
                  <th className="py-2 pr-3 text-right font-medium">Baseline Live Trees</th>
                  <th className="py-2 pr-3 text-right font-medium">Trees Lost / Felled</th>
                  <th className="py-2 pr-3 text-right font-medium">Loss %</th>
                  <th className="py-2 text-right font-medium">Newly Planted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lossData.zoneBreakdown.map((z) => (
                  <tr key={z.zone_name}>
                    <td className="py-2.5 pr-3 font-medium text-slate-800">{z.zone_name}</td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{z.baseline_count}</td>
                    <td className="py-2.5 pr-3 text-right font-mono text-red-700 tabular-nums">{z.lost_count}</td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{z.loss_pct}%</td>
                    <td className="py-2.5 text-right font-mono text-teal-700 tabular-nums">{z.newly_planted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

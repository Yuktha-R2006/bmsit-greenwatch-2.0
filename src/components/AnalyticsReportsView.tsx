import React, { useEffect, useState } from 'react';
import '../lib/charts';
import { Bar, Line } from 'react-chartjs-2';
import { Download, Printer, Upload } from 'lucide-react';
import { apiFetch, getAuthToken, resolveApiUrl } from '../lib/api';
import type { DashboardStats, LossStats, User } from '../types';

interface AnalyticsReportsViewProps {
  stats: DashboardStats | null;
  user: User | null;
  realtimeTick?: number;
  onDataChanged: () => void;
}

export const AnalyticsReportsView: React.FC<AnalyticsReportsViewProps> = ({
  stats,
  user,
  realtimeTick = 0,
  onDataChanged,
}) => {
  const [lossData, setLossData] = useState<LossStats | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<LossStats>('/api/stats/loss')
      .then(setLossData)
      .catch(() => {});
  }, [stats, realtimeTick]);

  function handleDownload(format: 'csv' | 'geojson') {
    const token = getAuthToken();
    const url = resolveApiUrl(`/api/export?format=${format}`);
    if (!token) {
      window.location.href = url;
      return;
    }
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.blob())
      .then((blob) => {
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = format === 'geojson' ? 'bmsit_trees.geojson' : 'bmsit_trees.csv';
        a.click();
        URL.revokeObjectURL(objUrl);
      });
  }

  async function handleBulkImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportStatus('Parsing file...');
    try {
      const text = await file.text();
      let records: any[] = [];
      if (file.name.endsWith('.geojson') || file.name.endsWith('.json')) {
        const parsed = JSON.parse(text);
        if (parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
          records = parsed.features
            .filter((f: any) => f.geometry?.type === 'Point')
            .map((f: any) => ({
              ...(f.properties || {}),
              longitude: f.geometry.coordinates[0],
              latitude: f.geometry.coordinates[1],
            }));
        } else if (Array.isArray(parsed)) {
          records = parsed;
        }
      } else {
        // Parse standard CSV
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        if (lines.length >= 2) {
          const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
          for (let i = 1; i < lines.length; i++) {
            const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
            const obj: Record<string, string> = {};
            headers.forEach((h, idx) => {
              obj[h] = cols[idx] ?? '';
            });
            records.push(obj);
          }
        }
      }

      if (records.length === 0) {
        setImportStatus('No valid point records found in file.');
        return;
      }

      const res = await apiFetch<{ imported: number; errors: string[] }>('/api/trees/import', {
        method: 'POST',
        body: JSON.stringify({ records }),
      });
      setImportStatus(`Imported ${res.imported} tree record(s).${res.errors.length ? ` Skipped ${res.errors.length} invalid row(s).` : ''}`);
      onDataChanged();
    } catch (err: any) {
      setImportStatus(`Import error: ${err?.message || 'Invalid file format'}`);
    }
  }

  const canImport = user && ['admin', 'faculty'].includes(user.role);
  const summary = stats?.summary;
  const timeline = stats?.surveyTimeline || [];

  const lossTrendData = {
    labels: timeline.map((t) => t.date),
    datasets: [
      {
        label: 'Newly Planted',
        data: timeline.map((t) => t.planted_count),
        borderColor: '#0D9488',
        backgroundColor: 'rgba(13, 148, 136, 0.15)',
        tension: 0.3,
      },
      {
        label: 'Lost / Dead / Felled',
        data: timeline.map((t) => t.lost_count),
        borderColor: '#DC2626',
        backgroundColor: 'rgba(220, 38, 38, 0.15)',
        tension: 0.3,
      },
    ],
  };

  const healthChangeData = {
    labels: ['Health Improved', 'Health Declined', 'Newly Planted', 'Trees Lost'],
    datasets: [
      {
        label: 'Count',
        data: [
          lossData?.metrics.healthImprovements ?? 0,
          lossData?.metrics.healthDeclines ?? 0,
          lossData?.metrics.newlyPlanted ?? 0,
          lossData?.metrics.totalLost ?? 0,
        ],
        backgroundColor: ['#16A34A', '#EA580C', '#0D9488', '#DC2626'],
        borderRadius: 6,
      },
    ],
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Action & Export Toolbar */}
      <div className="no-print flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5 sm:py-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Environmental Science Analytics &amp; Reports</h2>
          <p className="text-xs text-slate-500">
            Live database reports, CSV &amp; GeoJSON spatial exports, and printable audit summary
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleDownload('csv')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5 text-[#14532D]" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => handleDownload('geojson')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5 text-[#14532D]" />
            Export GeoJSON
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534]"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / Save PDF
          </button>
        </div>
      </div>

      {/* Bulk Field Survey Import (Admin / Faculty) */}
      {canImport && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-900">Import Verified Field Survey Data (CSV or GeoJSON)</div>
            <p className="break-words text-[11px] text-slate-500">
              CSV columns: <span className="font-mono">latitude, longitude, common_name, girth_cm, height_m, canopy_spread_m, health_score, status</span>
            </p>
            {importStatus && <p className="mt-1 text-xs font-medium text-[#14532D]">{importStatus}</p>}
          </div>
          <label className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100">
            <Upload className="h-3.5 w-3.5 text-[#14532D]" />
            Import CSV / GeoJSON
            <input type="file" accept=".csv,.geojson,.json" onChange={handleBulkImport} className="hidden" />
          </label>
        </div>
      )}

      {/* Printable Report Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="border-b border-slate-200 pb-4">
          <div className="text-xs font-medium text-slate-500">BMS Institute of Technology and Management · Yelahanka, Bengaluru</div>
          <h3 className="mt-0.5 text-lg font-semibold text-slate-900">Campus Arboricultural &amp; Tree Health Inventory Report</h3>
          <div className="mt-1 font-mono text-xs text-slate-500">
            Generated: {new Date().toISOString().slice(0, 10)} · Approved Dataset Only
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 min-[360px]:grid-cols-2 sm:grid-cols-4">
          <div>
            <div className="text-xs text-slate-500">Total Approved Trees</div>
            <div className="font-mono text-xl font-semibold text-[#14532D] tabular-nums sm:text-2xl">{summary?.total_trees ?? 0}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Species Diversity</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums sm:text-2xl">{summary?.active_species_count ?? 0}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Estimated Canopy Area</div>
            <div className="font-mono text-xl font-semibold text-emerald-700 tabular-nums sm:text-2xl">
              {Math.round(summary?.total_canopy_area_m2 ?? 0)} m²
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Canopy Change (Baseline → Latest)</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums sm:text-2xl">
              {lossData ? `${lossData.metrics.canopyAreaChangeM2 >= 0 ? '+' : ''}${lossData.metrics.canopyAreaChangeM2} m²` : '0 m²'}
            </div>
          </div>
        </div>

        {/* Zone-wise Inventory Table */}
        <div className="mt-6">
          <h4 className="mb-3 text-sm font-semibold text-slate-900">Zone-wise Tree Inventory</h4>
          <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[480px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">Zone Code</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">Zone Name</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap">Approved Trees</th>
                  <th className="py-2 pr-3 text-right font-medium whitespace-nowrap">Healthy (4–5)</th>
                  <th className="py-2 text-right font-medium whitespace-nowrap">Pending Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(stats?.zoneDistribution || []).map((z) => (
                  <tr key={z.id}>
                    <td className="py-2.5 pr-3 font-mono font-semibold text-[#14532D]">{z.code}</td>
                    <td className="py-2.5 pr-3 text-slate-800">{z.name}</td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{z.approved_count}</td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700">{z.healthy_count}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-amber-700">{z.pending_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Longitudinal Analytics Charts */}
      <div className="grid grid-cols-1 gap-4 sm:gap-5 xl:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <h4 className="mb-3 text-sm font-semibold text-slate-900">Tree Loss vs Newly Planted Over Time</h4>
          <div className="flex h-60 items-center justify-center sm:h-64">
            {timeline.length > 0 ? (
              <Line
                data={lossTrendData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
                }}
              />
            ) : (
              <p className="text-xs text-slate-400">Survey timeline data appears once surveys are approved.</p>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <h4 className="mb-3 text-sm font-semibold text-slate-900">Health Improvement &amp; Decline Summary</h4>
          <div className="h-60 sm:h-64">
            <Bar
              data={healthChangeData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

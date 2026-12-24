import React, { useEffect, useState } from 'react';
import '../lib/charts';
import { Bar, Doughnut, Line } from 'react-chartjs-2';
import { ArrowRight, MapPin, Plus, Trees } from 'lucide-react';
import { getHealthMeta, HEALTH_RUBRIC, type DashboardStats, type User } from '../types';

interface DashboardViewProps {
  stats: DashboardStats | null;
  loading: boolean;
  user: User | null;
  onNavigate: (tab: string) => void;
  onSelectTree: (treeId: number) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  stats,
  loading,
  user,
  onNavigate,
  onSelectTree,
}) => {
  const [isMobileChart, setIsMobileChart] = useState<boolean>(
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsMobileChart(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  if (loading || !stats) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white p-4" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="h-72 animate-pulse rounded-xl border border-slate-200 bg-white" />
          <div className="h-72 animate-pulse rounded-xl border border-slate-200 bg-white" />
        </div>
      </div>
    );
  }

  const { summary, healthDistribution, speciesDistribution, zoneDistribution, recentRegistrations, surveyTimeline } = stats;

  const summaryCards = [
    { label: 'Total Trees Recorded', value: summary.total_trees, sub: 'Approved campus inventory', accent: 'text-[#14532D]' },
    { label: 'Healthy Trees', value: summary.healthy_trees, sub: 'Health score 4–5', accent: 'text-emerald-700' },
    { label: 'Requiring Attention', value: summary.attention_trees, sub: 'Health score 1–3', accent: 'text-amber-700' },
    { label: 'Dead / Felled / Missing', value: summary.lost_trees, sub: 'Score 0 or removed', accent: 'text-red-700' },
    { label: 'Newly Planted Trees', value: summary.newly_planted_trees, sub: 'Baseline sapling cohort', accent: 'text-teal-700' },
    { label: 'Tree Species', value: summary.active_species_count, sub: `${summary.catalog_species_count} in catalog`, accent: 'text-slate-900' },
    { label: 'Campus Zones', value: summary.zones_count, sub: 'Survey sectors active', accent: 'text-slate-900' },
    { label: 'Pending Verification', value: summary.pending_verification, sub: 'Awaiting faculty review', accent: 'text-amber-800' },
  ];

  const healthCounts = HEALTH_RUBRIC.map((r) => {
    const found = healthDistribution.find((h) => h.score === r.score);
    return found ? found.count : 0;
  });

  const healthChartData = {
    labels: HEALTH_RUBRIC.map((r) => `${r.score} · ${r.label}`),
    datasets: [
      {
        data: healthCounts,
        backgroundColor: HEALTH_RUBRIC.map((r) => r.color),
        borderWidth: 0,
      },
    ],
  };

  const speciesChartData = {
    labels: speciesDistribution.map((s) => s.common_name),
    datasets: [
      {
        label: 'Approved Trees',
        data: speciesDistribution.map((s) => s.count),
        backgroundColor: '#166534',
        borderRadius: 6,
      },
    ],
  };

  const zoneChartData = {
    labels: zoneDistribution.map((z) => z.code),
    datasets: [
      {
        label: 'Approved',
        data: zoneDistribution.map((z) => z.approved_count),
        backgroundColor: '#14532D',
        borderRadius: 4,
      },
      {
        label: 'Pending',
        data: zoneDistribution.map((z) => z.pending_count),
        backgroundColor: '#F59E0B',
        borderRadius: 4,
      },
    ],
  };

  const progressChartData = {
    labels: surveyTimeline.map((d) => d.date),
    datasets: [
      {
        label: 'Surveys Logged',
        data: surveyTimeline.map((d) => d.survey_count),
        borderColor: '#14532D',
        backgroundColor: 'rgba(20, 83, 45, 0.14)',
        fill: true,
        tension: 0.3,
      },
    ],
  };

  const canRegister = user && ['admin', 'faculty', 'student'].includes(user.role);
  const isReviewer = user && ['admin', 'faculty'].includes(user.role);

  return (
    <div className="space-y-6">
      {/* Empty Inventory Callout when DB has 0 trees */}
      {summary.total_trees === 0 && summary.pending_verification === 0 && (
        <div className="flex flex-col justify-between gap-4 rounded-xl border border-emerald-200 bg-white p-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              BMSIT Campus Tree Database Ready
            </h2>
            <p className="max-w-2xl text-sm text-slate-600">
              All statistics are calculated dynamically from verified database records. Open the interactive BMSIT Campus Map to inspect verified buildings and zones, or log the first field tree survey.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <MapPin className="h-4 w-4 text-[#14532D]" />
              Open Campus Map
            </button>
            {canRegister && (
              <button
                type="button"
                onClick={() => onNavigate('register')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534] whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                Log First Tree
              </button>
            )}
          </div>
        </div>
      )}

      {/* 8 Summary Cards */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-4 xl:grid-cols-4">
        {summaryCards.map((card) => (
          <div key={card.label} className="rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4">
            <div className="text-xs font-medium text-slate-500">{card.label}</div>
            <div className={`mt-1 font-mono text-xl font-semibold tabular-nums sm:mt-1.5 sm:text-2xl ${card.accent}`}>
              {card.value}
            </div>
            <div className="mt-1 text-[11px] text-slate-400 sm:text-xs">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* Charts Row 1 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Tree Health Distribution</h3>
              <p className="text-xs text-slate-500">Approved inventory rated on the 0–5 botanical scale</p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
              {summary.total_trees} trees
            </span>
          </div>
          <div className="h-60 sm:h-64 flex items-center justify-center">
            {summary.total_trees > 0 ? (
              <Doughnut
                data={healthChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: {
                    legend: {
                      position: isMobileChart ? 'bottom' : 'right',
                      labels: { boxWidth: 10, font: { size: 11 } },
                    },
                  },
                }}
              />
            ) : (
              <div className="text-center text-xs text-slate-400">
                <Trees className="mx-auto mb-2 h-7 w-7 text-slate-300" />
                No approved trees yet to plot health distribution.
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Species Distribution</h3>
              <p className="text-xs text-slate-500">Top recorded species across campus</p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {summary.active_species_count} active
            </span>
          </div>
          <div className="h-64 flex items-center justify-center">
            {speciesDistribution.length > 0 ? (
              <Bar
                data={speciesChartData}
                options={{
                  indexAxis: 'y',
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: { legend: { display: false } },
                  scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
                }}
              />
            ) : (
              <div className="text-center text-xs text-slate-400">
                Species counts appear automatically once tree entries are approved.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Charts Row 2 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Trees by Campus Zone</h3>
              <p className="text-xs text-slate-500">Approved vs pending verification by sector</p>
            </div>
          </div>
          <div className="h-64">
            <Bar
              data={zoneChartData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
              }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Tree Survey Progress</h3>
              <p className="text-xs text-slate-500">Chronological count of approved field surveys</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('timeline')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#14532D] hover:underline"
            >
              Change Visualizer <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="h-64 flex items-center justify-center">
            {surveyTimeline.length > 0 ? (
              <Line
                data={progressChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
                }}
              />
            ) : (
              <div className="text-center text-xs text-slate-400">
                Survey timeline plots as field dates are recorded.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Recent Registrations & Pending Faculty Approvals */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Recent Tree Registrations</h3>
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="text-xs font-medium text-[#14532D] hover:underline"
            >
              View All on Map
            </button>
          </div>
          {recentRegistrations.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              No tree registrations recorded yet.
            </p>
          ) : (
            <>
              <div className="divide-y divide-slate-100 sm:hidden">
                {recentRegistrations.map((row) => {
                  const hm = getHealthMeta(row.current_health_score);
                  return (
                    <div
                      key={row.id}
                      onClick={() => {
                        if (row.verification_status === 'Approved' || isReviewer) {
                          onSelectTree(row.id);
                        }
                      }}
                      className="cursor-pointer py-2.5 space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#14532D]">{row.tree_code}</span>
                        <span
                          className={
                            row.verification_status === 'Approved'
                              ? 'text-emerald-700 font-medium'
                              : row.verification_status === 'Rejected'
                                ? 'text-red-700 font-medium'
                                : 'text-amber-700 font-medium'
                          }
                        >
                          {row.verification_status}
                        </span>
                      </div>
                      <div className="font-medium text-slate-900">{row.common_name}</div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span style={{ color: hm.color }} className="font-medium">
                          {row.current_health_score}/5 · {hm.label}
                        </span>
                        <span className="font-mono tabular-nums">{(row.last_survey_date || '').slice(0, 10)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">Tree ID</th>
                      <th className="py-2 pr-3 font-medium">Species</th>
                      <th className="py-2 pr-3 font-medium">Zone</th>
                      <th className="py-2 pr-3 font-medium">Health</th>
                      <th className="py-2 pr-3 font-medium">Review</th>
                      <th className="py-2 font-medium text-right">Survey Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentRegistrations.map((row) => {
                      const hm = getHealthMeta(row.current_health_score);
                      return (
                        <tr
                          key={row.id}
                          onClick={() => {
                            if (row.verification_status === 'Approved' || isReviewer) {
                              onSelectTree(row.id);
                            }
                          }}
                          className="cursor-pointer hover:bg-slate-50"
                        >
                          <td className="py-2.5 pr-3 font-mono font-semibold text-[#14532D]">
                            {row.tree_code}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-900">{row.common_name}</div>
                            <div className="text-[11px] italic text-slate-400">{row.scientific_name}</div>
                          </td>
                          <td className="py-2.5 pr-3 text-slate-600">{row.zone_name || '—'}</td>
                          <td className="py-2.5 pr-3 font-medium" style={{ color: hm.color }}>
                            {row.current_health_score}/5 · {hm.label}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={
                                row.verification_status === 'Approved'
                                  ? 'text-emerald-700 font-medium'
                                  : row.verification_status === 'Rejected'
                                    ? 'text-red-700 font-medium'
                                    : 'text-amber-700 font-medium'
                              }
                            >
                              {row.verification_status}
                            </span>
                          </td>
                          <td className="py-2.5 text-right font-mono text-slate-500 tabular-nums">
                            {(row.last_survey_date || '').slice(0, 10)}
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

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Faculty Verification Queue</h3>
            <span className="font-mono text-xs font-semibold text-amber-700 tabular-nums">
              {summary.pending_verification} pending
            </span>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            New student submissions start in Pending state until a Faculty Reviewer verifies tree photos, species ID, and GPS coordinates. Only Approved entries count toward public statistics.
          </p>
          <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
            {recentRegistrations
              .filter((r) => r.verification_status === 'Pending')
              .slice(0, 4)
              .map((r) => (
                <div key={r.id} className="flex items-center justify-between text-xs py-1">
                  <div>
                    <span className="font-mono font-medium text-slate-800">{r.tree_code}</span>
                    <span className="mx-1.5 text-slate-300">·</span>
                    <span className="text-slate-600">{r.common_name}</span>
                  </div>
                  <span className="text-slate-400">{r.creator_name || 'Student'}</span>
                </div>
              ))}
            {summary.pending_verification === 0 && (
              <p className="py-3 text-xs text-slate-400">No pending submissions right now.</p>
            )}
          </div>
          {isReviewer && (
            <button
              type="button"
              onClick={() => onNavigate('verification')}
              className="mt-4 w-full rounded-lg bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
            >
              Open Verification Queue
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

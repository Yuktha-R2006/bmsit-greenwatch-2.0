import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, MapPin, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { AuthenticatedImage } from './AuthenticatedImage';
import { getHealthMeta } from '../types';

interface VerificationViewProps {
  realtimeTick?: number;
  onSelectTree: (treeId: number) => void;
  onDataChanged: () => void;
}

export const VerificationView: React.FC<VerificationViewProps> = ({
  realtimeTick = 0,
  onSelectTree,
  onDataChanged,
}) => {
  const [pendingTrees, setPendingTrees] = useState<any[]>([]);
  const [pendingSurveys, setPendingSurveys] = useState<any[]>([]);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadPending(silent = false) {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ pendingTrees: any[]; pendingSurveys: any[] }>('/api/verification/pending');
      setPendingTrees(res.pendingTrees || []);
      setPendingSurveys(res.pendingSurveys || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load verification queue');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadPending(realtimeTick > 0);
  }, [realtimeTick]);

  async function handleVerifyTree(id: number, decision: 'Approved' | 'Rejected') {
    setError(null);
    try {
      const comment = comments[`tree-${id}`] || '';
      await apiFetch(`/api/trees/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment }),
      });
      await loadPending(true);
      onDataChanged();
    } catch (err: any) {
      setError(err?.message || 'Failed to verify tree');
    }
  }

  async function handleVerifySurvey(id: number, decision: 'Approved' | 'Rejected') {
    setError(null);
    try {
      const comment = comments[`survey-${id}`] || '';
      await apiFetch(`/api/surveys/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment }),
      });
      await loadPending(true);
      onDataChanged();
    } catch (err: any) {
      setError(err?.message || 'Failed to verify survey');
    }
  }

  if (loading) {
    return <div className="h-52 animate-pulse rounded-xl border border-slate-200 bg-white p-6" />;
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-4">
        <h2 className="text-base font-semibold text-slate-900">Faculty Verification Queue</h2>
        <p className="text-xs text-slate-500">
          Inspect field photos, GPS coordinates, and botanical measurements before approving records into public campus statistics.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">{error}</div>
      )}

      {/* Pending Tree Registrations */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-4 text-sm font-semibold text-slate-900">
          Pending Tree Registrations ({pendingTrees.length})
        </h3>
        {pendingTrees.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">All tree registrations have been reviewed.</p>
        ) : (
          <div className="space-y-4">
            {pendingTrees.map((t) => {
              const hm = getHealthMeta(t.current_health_score);
              return (
                <div key={t.id} className="flex flex-col gap-4 rounded-lg border border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex gap-4">
                    {t.primary_photo ? (
                      <AuthenticatedImage
                        src={t.primary_photo}
                        alt={t.common_name}
                        className="h-20 w-24 shrink-0 rounded-lg border border-slate-200 object-cover"
                      />
                    ) : (
                      <div className="flex h-20 w-24 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[11px] text-slate-400">
                        No photo
                      </div>
                    )}
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-[#14532D]">{t.tree_code}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-slate-900">{t.common_name}</span>
                        <span className="italic text-slate-500">({t.scientific_name})</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
                        <span>Zone: {t.zone_name || 'Unassigned'}</span>
                        <span>Girth: {t.current_girth_cm} cm</span>
                        <span>Height: {t.current_height_m} m</span>
                        <span style={{ color: hm.color }} className="font-medium">
                          Health: {t.current_health_score}/5 ({hm.label})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <MapPin className="h-3 w-3" /> {Number(t.latitude).toFixed(6)}, {Number(t.longitude).toFixed(6)}
                        </span>
                        <span>Submitted by: {t.creator_name || 'Student'} {t.usn_or_id ? `(${t.usn_or_id})` : ''}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center lg:w-[400px]">
                    <input
                      type="text"
                      value={comments[`tree-${t.id}`] || ''}
                      onChange={(e) => setComments((c) => ({ ...c, [`tree-${t.id}`]: e.target.value }))}
                      placeholder="Review comment..."
                      className="w-full min-w-[140px] flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSelectTree(t.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" /> Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVerifyTree(t.id, 'Approved')}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#14532D] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#166534]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVerifyTree(t.id, 'Rejected')}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pending Repeat Surveys */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-4 text-sm font-semibold text-slate-900">
          Pending Repeat Surveys ({pendingSurveys.length})
        </h3>
        {pendingSurveys.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">No pending repeat surveys.</p>
        ) : (
          <div className="space-y-3">
            {pendingSurveys.map((sv) => (
              <div key={sv.id} className="flex flex-col gap-3 rounded-lg border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1 text-xs">
                  <div className="font-semibold text-slate-900">
                    <span className="font-mono text-[#14532D]">{sv.tree_code}</span> · {sv.common_name}
                  </div>
                  <div className="text-slate-600 tabular-nums">
                    Girth: {sv.previous_girth_cm} → {sv.girth_cm} cm · Health: {sv.previous_health_score} → {sv.health_score}/5 · Status: {sv.status}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Surveyor: {sv.surveyor_name} · Date: {(sv.survey_date || '').slice(0, 10)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={comments[`survey-${sv.id}`] || ''}
                    onChange={(e) => setComments((c) => ({ ...c, [`survey-${sv.id}`]: e.target.value }))}
                    placeholder="Comment..."
                    className="w-full min-w-[140px] flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs sm:w-auto"
                  />
                  <button
                    type="button"
                    onClick={() => handleVerifySurvey(sv.id, 'Approved')}
                    className="min-h-[36px] rounded-lg bg-[#14532D] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#166534]"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => handleVerifySurvey(sv.id, 'Rejected')}
                    className="min-h-[36px] rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

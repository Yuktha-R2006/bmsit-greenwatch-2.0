import React, { useEffect, useState } from 'react';
import { Eye, PlusCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getHealthMeta, type OfflineDraft, type TreeRecord, type User } from '../types';

interface StudentTreesViewProps {
  user: User;
  offlineDrafts: OfflineDraft[];
  realtimeTick?: number;
  onSelectTree: (treeId: number) => void;
  onAddTree: () => void;
}

export const StudentTreesView: React.FC<StudentTreesViewProps> = ({
  user,
  offlineDrafts,
  realtimeTick = 0,
  onSelectTree,
  onAddTree,
}) => {
  const [trees, setTrees] = useState<TreeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'Pending' | 'Approved' | 'Rejected'>('all');

  useEffect(() => {
    if (realtimeTick === 0) setLoading(true);
    apiFetch<{ trees: TreeRecord[] }>('/api/trees?mine=1')
      .then((res) => {
        const own = (res.trees || []).filter((t) => t.created_by === user.id);
        setTrees(own);
      })
      .catch(() => {
        if (realtimeTick === 0) setTrees([]);
      })
      .finally(() => setLoading(false));
  }, [user.id, realtimeTick]);

  const filtered = filter === 'all' ? trees : trees.filter((t) => t.verification_status === filter);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">My Logged Trees ({trees.length})</h2>
          <p className="text-xs text-slate-500">
            Track verification status, edit your submissions, or add repeat surveys
          </p>
        </div>
        <button
          type="button"
          onClick={onAddTree}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534]"
        >
          <PlusCircle className="h-3.5 w-3.5" />
          Add / Log Tree
        </button>
      </div>

      {offlineDrafts.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          You have <strong>{offlineDrafts.length}</strong> offline draft(s) stored on this device awaiting upload.
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(['all', 'Pending', 'Approved', 'Rejected'] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setFilter(status)}
            className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs font-medium capitalize ${
              filter === status
                ? 'border-[#14532D] bg-[#14532D] text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {status === 'all' ? 'All Entries' : status}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        {loading ? (
          <div className="h-36 animate-pulse rounded-lg bg-slate-100" />
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No tree submissions found under this filter. Click &ldquo;Add / Log Tree&rdquo; to log a campus tree.
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100 sm:hidden">
              {filtered.map((t) => {
                const hm = getHealthMeta(t.current_health_score);
                return (
                  <div key={t.id} className="flex items-start justify-between gap-3 py-3 text-xs">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-[#14532D]">{t.tree_code}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-slate-900">{t.common_name}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {t.zone_name || 'Unassigned'} · <span style={{ color: hm.color }} className="font-medium">{t.current_health_score}/5 ({hm.label})</span>
                      </div>
                      <div
                        className={`text-[11px] font-medium ${
                          t.verification_status === 'Approved'
                            ? 'text-emerald-700'
                            : t.verification_status === 'Rejected'
                              ? 'text-red-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {t.verification_status}
                      </div>
                      {t.review_comment && <div className="text-[11px] text-slate-500">{t.review_comment}</div>}
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectTree(t.id)}
                      className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-[#14532D] hover:bg-emerald-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Open
                    </button>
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
                    <th className="py-2 pr-3 font-medium">Coordinates</th>
                    <th className="py-2 pr-3 font-medium">Health</th>
                    <th className="py-2 pr-3 font-medium">Review Status</th>
                    <th className="py-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((t) => {
                    const hm = getHealthMeta(t.current_health_score);
                    return (
                      <tr key={t.id} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-[#14532D]">{t.tree_code}</td>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-slate-900">{t.common_name}</div>
                          <div className="text-[11px] italic text-slate-400">{t.scientific_name}</div>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">{t.zone_name || '—'}</td>
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-500 tabular-nums">
                          {t.latitude.toFixed(5)}, {t.longitude.toFixed(5)}
                        </td>
                        <td className="py-2.5 pr-3 font-medium" style={{ color: hm.color }}>
                          {t.current_health_score}/5 · {hm.label}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`font-medium ${
                              t.verification_status === 'Approved'
                                ? 'text-emerald-700'
                                : t.verification_status === 'Rejected'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {t.verification_status}
                          </span>
                          {t.review_comment && (
                            <div className="text-[11px] text-slate-500">{t.review_comment}</div>
                          )}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => onSelectTree(t.id)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-[#14532D] hover:bg-emerald-50"
                          >
                            <Eye className="h-3 w-3" />
                            View / Edit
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
    </div>
  );
};

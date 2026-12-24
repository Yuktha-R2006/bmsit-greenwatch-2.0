import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Edit3,
  Minus,
  Plus,
  ScanSearch,
  Trash2,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { AIHealthAnalysisPanel } from './AIHealthAnalysisPanel';
import { AuthenticatedImage } from './AuthenticatedImage';
import { apiFetch } from '../lib/api';
import { saveOfflineDraft } from '../lib/offlineDb';
import {
  estimateCarbonStorageKg,
  getHealthMeta,
  HEALTH_RUBRIC,
  type PhotoRecord,
  type Species,
  type SurveyRecord,
  type TreeRecord,
  type User,
  type Zone,
} from '../types';

interface TreeDetailViewProps {
  treeId: number;
  user: User | null;
  speciesList?: Species[];
  zones?: Zone[];
  isOnline: boolean;
  realtimeTick?: number;
  initialOpenAI?: boolean;
  onBack: () => void;
  onDataChanged: () => void;
  onOfflineSaved: () => void;
}

export const TreeDetailView: React.FC<TreeDetailViewProps> = ({
  treeId,
  user,
  speciesList = [],
  zones = [],
  isOnline,
  realtimeTick = 0,
  initialOpenAI = false,
  onBack,
  onDataChanged,
  onOfflineSaved,
}) => {
  const [tree, setTree] = useState<TreeRecord | null>(null);
  const [surveys, setSurveys] = useState<SurveyRecord[]>([]);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Repeat survey form
  const [showSurveyForm, setShowSurveyForm] = useState(false);
  const [girthCm, setGirthCm] = useState('');
  const [heightM, setHeightM] = useState('');
  const [canopyM, setCanopyM] = useState('');
  const [healthScore, setHealthScore] = useState<number>(4);
  const [status, setStatus] = useState<'Alive' | 'Dead' | 'Felled' | 'Missing' | 'Newly Planted'>('Alive');
  const [notes, setNotes] = useState('');
  const [surveyDate, setSurveyDate] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [surveyPhotos, setSurveyPhotos] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Faculty review comment
  const [reviewComment, setReviewComment] = useState('');

  // AI Health Analysis panel toggle
  const [showAIPanel, setShowAIPanel] = useState(initialOpenAI);

  useEffect(() => {
    if (initialOpenAI) setShowAIPanel(true);
  }, [initialOpenAI, treeId]);

  // Edit record form
  const [showEditForm, setShowEditForm] = useState(false);
  const [editTagNo, setEditTagNo] = useState('');
  const [editSpeciesId, setEditSpeciesId] = useState<number>(1);
  const [editZoneId, setEditZoneId] = useState<string>('');
  const [editLat, setEditLat] = useState<string>('');
  const [editLng, setEditLng] = useState<string>('');
  const [editGirth, setEditGirth] = useState<string>('');
  const [editHeight, setEditHeight] = useState<string>('');
  const [editCanopy, setEditCanopy] = useState<string>('');
  const [editHealth, setEditHealth] = useState<number>(4);
  const [editStatus, setEditStatus] = useState<TreeRecord['status']>('Alive');

  async function loadDetail(silent = false) {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        tree: TreeRecord;
        surveys: SurveyRecord[];
        photos: PhotoRecord[];
      }>(`/api/trees/${treeId}`);
      setTree(res.tree);
      setSurveys(res.surveys || []);
      setPhotos(res.photos || []);
      setGirthCm(String(res.tree.current_girth_cm));
      setHeightM(String(res.tree.current_height_m));
      setCanopyM(String(res.tree.current_canopy_m));
      setHealthScore(res.tree.current_health_score);
      setStatus(res.tree.status);
      setEditTagNo(res.tree.physical_tag_no || '');
      setEditSpeciesId(res.tree.species_id);
      setEditZoneId(res.tree.zone_id ? String(res.tree.zone_id) : '');
      setEditLat(String(res.tree.latitude));
      setEditLng(String(res.tree.longitude));
      setEditGirth(String(res.tree.current_girth_cm));
      setEditHeight(String(res.tree.current_height_m));
      setEditCanopy(String(res.tree.current_canopy_m));
      setEditHealth(res.tree.current_health_score);
      setEditStatus(res.tree.status);
    } catch (err: any) {
      if (!silent) setError(err?.message || 'Failed to load tree details');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadDetail(false);
  }, [treeId]);

  useEffect(() => {
    if (realtimeTick > 0) {
      loadDetail(true);
    }
  }, [realtimeTick]);

  async function handleAddSurvey(e: React.FormEvent) {
    e.preventDefault();
    if (!tree) return;
    setSubmitting(true);
    setFeedback(null);
    const offlineClientId = `survey_${tree.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const payloadObj = {
      girth_cm: girthCm,
      height_m: heightM,
      canopy_spread_m: canopyM,
      health_score: healthScore,
      status,
      condition_notes: notes,
      survey_date: new Date(surveyDate).toISOString(),
      surveyor_name: user?.name || 'Surveyor',
      latitude: tree.latitude,
      longitude: tree.longitude,
      offline_client_id: offlineClientId,
    };

    const saveOffline = async () => {
      await saveOfflineDraft({
        id: offlineClientId,
        kind: 'repeat_survey',
        treeId: tree.id,
        treeCode: tree.tree_code,
        payload: payloadObj,
        photos: surveyPhotos,
        createdAt: new Date().toISOString(),
      });
      onOfflineSaved();
      setFeedback('Repeat survey saved offline to IndexedDB. It will sync automatically when connected.');
      setShowSurveyForm(false);
    };

    if (!isOnline) {
      await saveOffline();
      setSubmitting(false);
      return;
    }

    try {
      const formData = new FormData();
      Object.entries(payloadObj).forEach(([k, v]) => formData.append(k, String(v)));
      surveyPhotos.forEach((f) => formData.append('photos', f));
      await apiFetch(`/api/trees/${tree.id}/surveys`, { method: 'POST', body: formData });
      setFeedback(
        user?.role === 'student'
          ? 'Repeat survey submitted for Faculty Verification.'
          : 'Repeat survey recorded and tree record updated.'
      );
      setShowSurveyForm(false);
      setNotes('');
      setSurveyPhotos([]);
      await loadDetail();
      onDataChanged();
    } catch (err: any) {
      if (!navigator.onLine || err?.message === 'Failed to fetch') {
        await saveOffline();
      } else {
        setFeedback(`Error: ${err?.message || 'Could not submit survey'}`);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyTree(decision: 'Approved' | 'Rejected') {
    if (!tree) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/trees/${tree.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, comment: reviewComment }),
      });
      setReviewComment('');
      setFeedback(`Tree ${tree.tree_code} marked as ${decision}.`);
      await loadDetail(true);
      onDataChanged();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Verification failed'}`);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!tree) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/trees/${tree.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          physical_tag_no: editTagNo,
          species_id: editSpeciesId,
          zone_id: editZoneId ? Number(editZoneId) : null,
          latitude: Number(editLat),
          longitude: Number(editLng),
          current_girth_cm: Number(editGirth),
          current_height_m: Number(editHeight),
          current_canopy_m: Number(editCanopy || 0),
          current_health_score: editHealth,
          status: editStatus,
        }),
      });
      setFeedback('Tree record updated.');
      setShowEditForm(false);
      await loadDetail(true);
      onDataChanged();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Failed to update tree'}`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteTree() {
    if (!tree) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/trees/${tree.id}`, { method: 'DELETE' });
      onDataChanged();
      onBack();
    } catch (err: any) {
      setFeedback(`Error: ${err?.message || 'Failed to delete tree'}`);
    }
  }

  if (loading) {
    return <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white p-6" />;
  }

  if (error || !tree) {
    return (
      <div className="rounded-xl border border-red-200 bg-white p-6">
        <button type="button" onClick={onBack} className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#14532D]">
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
        <p className="text-sm text-red-700">{error || 'Tree record not found'}</p>
      </div>
    );
  }

  const hm = getHealthMeta(tree.current_health_score);
  const canSurvey = user && ['admin', 'faculty', 'student'].includes(user.role);
  const canEdit =
    user &&
    (user.role === 'admin' || user.role === 'faculty' || (user.role === 'student' && tree.created_by === user.id));
  const canVerify = user && ['admin', 'faculty'].includes(user.role);

  // Overall health trend across surveys
  const approvedSurveys = surveys.filter((s) => s.verification_status === 'Approved');
  const trendSource = approvedSurveys.length >= 2 ? approvedSurveys : surveys;
  let healthTrend: 'improving' | 'declining' | 'stable' = 'stable';
  if (trendSource.length >= 2) {
    const first = trendSource[0].health_score;
    const latest = trendSource[trendSource.length - 1].health_score;
    if (latest > first) healthTrend = 'improving';
    else if (latest < first) healthTrend = 'declining';
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                setShowEditForm((v) => !v);
                setShowSurveyForm(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Edit3 className="h-3.5 w-3.5 text-[#14532D]" />
              Edit Entry
            </button>
          )}
          {canSurvey && (
            <button
              type="button"
              onClick={() => {
                setShowAIPanel((v) => !v);
                setShowSurveyForm(false);
                setShowEditForm(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium ${
                showAIPanel
                  ? 'border-[#14532D] bg-emerald-50 text-[#14532D]'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <ScanSearch className="h-3.5 w-3.5 text-[#14532D]" />
              AI Health Analysis
            </button>
          )}
          {canSurvey && (
            <button
              type="button"
              onClick={() => {
                setShowSurveyForm((v) => !v);
                setShowEditForm(false);
                setShowAIPanel(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Repeat Survey
            </button>
          )}
          {user?.role === 'admin' && (
            <button
              type="button"
              onClick={handleDeleteTree}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Record
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
          {feedback}
        </div>
      )}

      {/* Permanent Tree Summary Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-5">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-[#14532D]">{tree.tree_code}</span>
              {tree.physical_tag_no && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-slate-700">Tag: {tree.physical_tag_no}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{tree.zone_name || 'Unassigned Zone'}</span>
              <span aria-hidden="true">·</span>
              <span>Verification: <strong className="text-slate-800">{tree.verification_status}</strong></span>
            </div>
            <h2 className="mt-1 text-2xl font-semibold text-slate-900">{tree.common_name}</h2>
            <p className="text-sm italic text-slate-500">{tree.scientific_name}</p>
          </div>

          <div className="flex items-center gap-5">
            <div className="text-right">
              <div className="text-xs text-slate-500">Current Health</div>
              <div className="text-base font-semibold" style={{ color: hm.color }}>
                {tree.current_health_score}/5 · {hm.label}
              </div>
              <div className="text-xs text-slate-500">{tree.status}</div>
            </div>
            <div className="border-l border-slate-200 pl-4 text-right">
              <div className="text-xs text-slate-500">Longitudinal Trend</div>
              <div className="mt-0.5 inline-flex items-center gap-1 text-xs font-semibold">
                {healthTrend === 'improving' && (
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <TrendingUp className="h-4 w-4" /> Improving
                  </span>
                )}
                {healthTrend === 'declining' && (
                  <span className="inline-flex items-center gap-1 text-red-700">
                    <TrendingDown className="h-4 w-4" /> Declining
                  </span>
                )}
                {healthTrend === 'stable' && (
                  <span className="inline-flex items-center gap-1 text-slate-600">
                    <Minus className="h-4 w-4" /> Stable
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7">
          <div>
            <div className="text-xs text-slate-500">Girth (1.37m)</div>
            <div className="font-mono text-base font-semibold text-slate-900 tabular-nums">{tree.current_girth_cm} cm</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Diameter (G/π)</div>
            <div className="font-mono text-base font-semibold text-slate-900 tabular-nums">{tree.current_diameter_cm} cm</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Height</div>
            <div className="font-mono text-base font-semibold text-slate-900 tabular-nums">{tree.current_height_m} m</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Canopy Spread</div>
            <div className="font-mono text-base font-semibold text-slate-900 tabular-nums">{tree.current_canopy_m} m</div>
          </div>
          <div>
            <div className="text-xs text-slate-500" title="Allometric estimate (Chave et al.) based on DBH & height">
              Est. CO₂e Stored
            </div>
            <div className="font-mono text-base font-semibold text-[#14532D] tabular-nums">
              {estimateCarbonStorageKg(tree.current_diameter_cm, tree.current_height_m)} kg
            </div>
            <div className="text-[10px] text-slate-400">Allometric estimate</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Latitude</div>
            <div className="font-mono text-sm font-medium text-slate-800 tabular-nums">{tree.latitude.toFixed(6)}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Longitude</div>
            <div className="font-mono text-sm font-medium text-slate-800 tabular-nums">{tree.longitude.toFixed(6)}</div>
          </div>
        </div>

        {canVerify && tree.verification_status === 'Pending' && (
          <div className="mt-5 flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex-1">
              <div className="text-xs font-semibold text-amber-900">Pending Faculty Verification</div>
              <input
                type="text"
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Optional faculty review comment..."
                className="mt-1.5 w-full rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleVerifyTree('Approved')}
                className="inline-flex items-center gap-1 rounded-lg bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534]"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
              </button>
              <button
                type="button"
                onClick={() => handleVerifyTree('Rejected')}
                className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
              >
                <XCircle className="h-3.5 w-3.5" /> Reject
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Edit Tree Record Form */}
      {showEditForm && canEdit && (
        <form onSubmit={handleSaveEdit} className="space-y-4 rounded-xl border border-slate-300 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Edit Tree Record ({tree.tree_code})</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {speciesList.length > 0 && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Species</label>
                <select
                  value={editSpeciesId}
                  onChange={(e) => setEditSpeciesId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  {speciesList.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.common_name} ({sp.scientific_name})
                    </option>
                  ))}
                </select>
              </div>
            )}
            {zones.length > 0 && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Campus Zone</label>
                <select
                  value={editZoneId}
                  onChange={(e) => setEditZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  <option value="">Unassigned</option>
                  {zones.map((z) => (
                    <option key={z.id} value={String(z.id)}>
                      {z.code} · {z.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Physical Tag</label>
              <input
                type="text"
                value={editTagNo}
                onChange={(e) => setEditTagNo(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Latitude</label>
              <input
                type="number"
                step="0.0000001"
                required
                value={editLat}
                onChange={(e) => setEditLat(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Longitude</label>
              <input
                type="number"
                step="0.0000001"
                required
                value={editLng}
                onChange={(e) => setEditLng(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Girth (cm)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                required
                value={editGirth}
                onChange={(e) => setEditGirth(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Height (m)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                required
                value={editHeight}
                onChange={(e) => setEditHeight(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Canopy (m)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={editCanopy}
                onChange={(e) => setEditCanopy(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Health / Status</label>
              <select
                value={editHealth}
                onChange={(e) => setEditHealth(Number(e.target.value))}
                className="mb-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
              >
                {HEALTH_RUBRIC.map((r) => (
                  <option key={r.score} value={r.score}>
                    {r.score} — {r.label}
                  </option>
                ))}
              </select>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as any)}
                className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
              >
                <option value="Alive">Alive</option>
                <option value="Newly Planted">Newly Planted</option>
                <option value="Dead">Dead</option>
                <option value="Felled">Felled</option>
                <option value="Missing">Missing</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowEditForm(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#14532D] px-5 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
            >
              {submitting ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}

      {/* Add Repeat Survey Form */}
      {showSurveyForm && canSurvey && (
        <form onSubmit={handleAddSurvey} className="space-y-4 rounded-xl border border-emerald-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Log Subsequent Tree Survey</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Current Girth (cm)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                required
                value={girthCm}
                onChange={(e) => setGirthCm(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Height (m)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                required
                value={heightM}
                onChange={(e) => setHeightM(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Canopy (m)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                required
                value={canopyM}
                onChange={(e) => setCanopyM(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Health Score</label>
              <select
                value={healthScore}
                onChange={(e) => {
                  const s = Number(e.target.value);
                  setHealthScore(s);
                  if (s === 0 && !['Dead', 'Felled', 'Missing'].includes(status)) setStatus('Dead');
                }}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
              >
                {HEALTH_RUBRIC.map((r) => (
                  <option key={r.score} value={r.score}>
                    {r.score} — {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Tree Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
              >
                <option value="Alive">Alive</option>
                <option value="Newly Planted">Newly Planted</option>
                <option value="Dead">Dead</option>
                <option value="Felled">Felled</option>
                <option value="Missing">Missing</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Survey Date &amp; Time</label>
              <input
                type="datetime-local"
                required
                value={surveyDate}
                onChange={(e) => setSurveyDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Updated Photos (optional, max 3)</label>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50">
                <Camera className="h-4 w-4 text-[#14532D]" />
                <span>{surveyPhotos.length > 0 ? `${surveyPhotos.length} selected` : 'Attach survey photos'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  onChange={(e) => setSurveyPhotos(Array.from(e.target.files || []).slice(0, 3))}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Changes in Condition / Observations</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Document new foliage growth, pest recovery, storm damage, or removal reason..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowSurveyForm(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#14532D] px-5 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
            >
              {submitting ? 'Saving...' : 'Save Survey'}
            </button>
          </div>
        </form>
      )}

      {/* AI-Based Tree Health Analysis (Gemini Vision + MongoDB GridFS) */}
      {showAIPanel && (
        <AIHealthAnalysisPanel
          tree={tree}
          user={user}
          onDataChanged={() => {
            loadDetail(true);
            onDataChanged();
          }}
        />
      )}

      {/* Photo Gallery */}
      {photos.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Tree Photographs</h3>
          <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4">
            {photos.map((p) => (
              <div key={p.id} className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                <AuthenticatedImage
                  src={p.file_path}
                  alt={`${tree.common_name} photo`}
                  authKey={user?.id ?? null}
                  className="h-36 w-full object-cover"
                />
                <div className="flex items-center justify-between gap-1 px-2.5 py-1.5 text-[11px] text-slate-500">
                  <span className="truncate font-mono">{(p.created_at || '').slice(0, 10)}</span>
                  {p.category && (
                    <span className="truncate rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                      {p.category.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Longitudinal Survey Timeline */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-4 text-sm font-semibold text-slate-900">
          Survey History Timeline ({surveys.length})
        </h3>
        <div className="space-y-4">
          {surveys.map((sv) => {
            const shm = getHealthMeta(sv.health_score);
            const girthDelta =
              sv.previous_girth_cm !== null ? Number((sv.girth_cm - sv.previous_girth_cm).toFixed(1)) : null;
            const healthDelta =
              sv.previous_health_score !== null ? sv.health_score - sv.previous_health_score : null;

            return (
              <div key={sv.id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-900">
                      {sv.survey_date.slice(0, 10)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-600">Surveyor: {sv.surveyor_name}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-600">Review: {sv.verification_status}</span>
                  </div>
                  <div className="text-xs font-semibold" style={{ color: shm.color }}>
                    Health {sv.health_score}/5 ({shm.label}) · {sv.status}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div>
                    <span className="text-slate-500">Girth: </span>
                    <span className="font-mono font-medium text-slate-900">
                      {sv.previous_girth_cm !== null ? `${sv.previous_girth_cm} → ` : ''}
                      {sv.girth_cm} cm
                    </span>
                    {girthDelta !== null && (
                      <span className="ml-1 font-mono text-[11px] text-emerald-700">
                        ({girthDelta >= 0 ? `+${girthDelta}` : girthDelta})
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500">Health: </span>
                    <span className="font-mono font-medium text-slate-900">
                      {sv.previous_health_score !== null ? `${sv.previous_health_score} → ` : ''}
                      {sv.health_score}
                    </span>
                    {healthDelta !== null && healthDelta !== 0 && (
                      <span className={`ml-1 text-[11px] font-medium ${healthDelta > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        ({healthDelta > 0 ? `+${healthDelta} Improved` : `${healthDelta} Declined`})
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500">Height: </span>
                    <span className="font-mono font-medium text-slate-900">{sv.height_m} m</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Canopy: </span>
                    <span className="font-mono font-medium text-slate-900">{sv.canopy_spread_m} m</span>
                  </div>
                </div>

                {sv.condition_notes && (
                  <p className="mt-2.5 text-xs text-slate-600">{sv.condition_notes}</p>
                )}
                {sv.review_comment && (
                  <p className="mt-1.5 text-xs text-slate-500">Faculty comment: {sv.review_comment}</p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

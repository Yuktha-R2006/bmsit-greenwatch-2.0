import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Upload, UserPlus } from 'lucide-react';
import { apiFetch, resolveApiUrl } from '../lib/api';
import type { Species, User, UserRole, Zone } from '../types';

interface ZonesSpeciesAdminViewProps {
  user: User;
  zones: Zone[];
  speciesList: Species[];
  realtimeTick?: number;
  onRefresh: () => void;
}

export const ZonesSpeciesAdminView: React.FC<ZonesSpeciesAdminViewProps> = ({
  user,
  zones,
  speciesList,
  realtimeTick = 0,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'zones' | 'species' | 'geojson' | 'users' | 'audit'>(
    user.role === 'admin' ? 'zones' : 'species'
  );

  // Zone state
  const [zoneCode, setZoneCode] = useState('');
  const [zoneName, setZoneName] = useState('');
  const [zoneDesc, setZoneDesc] = useState('');
  const [zoneColor, setZoneColor] = useState('#166534');
  const [zoneGeoJson, setZoneGeoJson] = useState('');
  const [zoneSurveyorId, setZoneSurveyorId] = useState('');

  // Species state
  const [spCommon, setSpCommon] = useState('');
  const [spScientific, setSpScientific] = useState('');
  const [spFamily, setSpFamily] = useState('');
  const [spNative, setSpNative] = useState('Native');
  const [spCanopy, setSpCanopy] = useState('');

  // Users state (admin)
  const [users, setUsers] = useState<User[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('student');
  const [newUserDept, setNewUserDept] = useState('Environmental Science');

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<any[]>([]);

  // GeoJSON Layer Manager
  const [geoMsg, setGeoMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (user.role === 'admin') {
      apiFetch<{ users: User[] }>('/api/users')
        .then((r) => setUsers(r.users || []))
        .catch(() => {});
    }
    if (user.role === 'admin' || user.role === 'faculty') {
      apiFetch<{ logs: any[] }>('/api/audit')
        .then((r) => setAuditLogs(r.logs || []))
        .catch(() => {});
    }
  }, [user.role, subTab, realtimeTick]);

  async function handleCreateZone(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/zones', {
        method: 'POST',
        body: JSON.stringify({
          code: zoneCode,
          name: zoneName,
          description: zoneDesc,
          color: zoneColor,
          boundary_geojson: zoneGeoJson.trim() || null,
          assigned_surveyor_id: zoneSurveyorId ? Number(zoneSurveyorId) : null,
        }),
      });
      setZoneCode('');
      setZoneName('');
      setZoneDesc('');
      setZoneGeoJson('');
      setStatusMsg('Campus zone created.');
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create zone');
    }
  }

  async function handleAssignZoneSurveyor(zoneId: number, surveyorId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/zones/${zoneId}`, {
        method: 'PATCH',
        body: JSON.stringify({ assigned_surveyor_id: surveyorId ? Number(surveyorId) : null }),
      });
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update zone surveyor');
    }
  }

  async function handleDeleteZone(id: number) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/zones/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Cannot delete zone');
    }
  }

  async function handleCreateSpecies(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/species', {
        method: 'POST',
        body: JSON.stringify({
          common_name: spCommon,
          scientific_name: spScientific,
          family: spFamily,
          native_status: spNative,
          avg_canopy_m: spCanopy ? Number(spCanopy) : null,
        }),
      });
      setSpCommon('');
      setSpScientific('');
      setSpFamily('');
      setSpCanopy('');
      setStatusMsg('Species added to catalog.');
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to add species');
    }
  }

  async function handleDeleteSpecies(id: number) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/species/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Cannot delete species in use');
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPass,
          role: newUserRole,
          department: newUserDept,
        }),
      });
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPass('');
      setStatusMsg('User account created.');
      const res = await apiFetch<{ users: User[] }>('/api/users');
      setUsers(res.users || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create user');
    }
  }

  async function handleUpdateUserRole(u: User, role: UserRole) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      const res = await apiFetch<{ users: User[] }>('/api/users');
      setUsers(res.users || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update user role');
    }
  }

  async function handleToggleUserActive(u: User) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: u.is_active === 1 ? false : true }),
      });
      const res = await apiFetch<{ users: User[] }>('/api/users');
      setUsers(res.users || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to toggle user status');
    }
  }

  async function handleGeoJsonUpload(layer: 'boundary' | 'buildings' | 'roads', file: File | undefined) {
    if (!file) return;
    setGeoMsg(null);
    try {
      const parsed = JSON.parse(await file.text());
      const res = await apiFetch<{ count: number }>(`/api/geojson/${layer}`, {
        method: 'PUT',
        body: JSON.stringify(parsed),
      });
      setGeoMsg(`Updated ${layer} layer with ${res.count} verified GeoJSON features.`);
    } catch (err: any) {
      setGeoMsg(`GeoJSON error: ${err?.message || 'Invalid FeatureCollection'}`);
    }
  }

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 sm:px-5 sm:py-4 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Campus Administration &amp; Reference Data</h2>
          <p className="text-xs text-slate-500">Manage zones, verified GeoJSON campus layers, species catalog, and user permissions</p>
        </div>

        <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => setSubTab('zones')}
              className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'zones' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Campus Zones
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('species')}
            className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'species' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Tree Species
          </button>
          <button
            type="button"
            onClick={() => setSubTab('geojson')}
            className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'geojson' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            GeoJSON Map Layers
          </button>
          {user.role === 'admin' && (
            <button
              type="button"
              onClick={() => setSubTab('users')}
              className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                subTab === 'users' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
              }`}
            >
              Users &amp; Roles
            </button>
          )}
          <button
            type="button"
            onClick={() => setSubTab('audit')}
            className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              subTab === 'audit' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Audit Log
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800">
          {errorMsg}
        </div>
      )}

      {/* ZONES */}
      {subTab === 'zones' && user.role === 'admin' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <form onSubmit={handleCreateZone} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-4">
            <h3 className="text-sm font-semibold text-slate-900">Create Campus Zone</h3>
            <div className="grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Zone Code</label>
                <input
                  type="text"
                  required
                  value={zoneCode}
                  onChange={(e) => setZoneCode(e.target.value)}
                  placeholder="Z-WEST"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Overlay Color</label>
                <input
                  type="color"
                  value={zoneColor}
                  onChange={(e) => setZoneColor(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-300 p-1"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Zone Name</label>
              <input
                type="text"
                required
                value={zoneName}
                onChange={(e) => setZoneName(e.target.value)}
                placeholder="e.g. BSN & Library Courtyard"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Description</label>
              <textarea
                rows={2}
                value={zoneDesc}
                onChange={(e) => setZoneDesc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Assign Lead Surveyor</label>
              <select
                value={zoneSurveyorId}
                onChange={(e) => setZoneSurveyorId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="">Unassigned</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Boundary GeoJSON Polygon (optional)</label>
              <textarea
                rows={3}
                value={zoneGeoJson}
                onChange={(e) => setZoneGeoJson(e.target.value)}
                placeholder='{"type":"Polygon","coordinates":[[[77.567,13.133],...]]}'
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[11px]"
              />
            </div>
            <button type="submit" className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]">
              <Plus className="h-3.5 w-3.5" /> Add Campus Zone
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-8">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Campus Survey Zones ({zones.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Code</th>
                    <th className="py-2 pr-3 font-medium">Zone</th>
                    <th className="py-2 pr-3 font-medium">Assigned Surveyor</th>
                    <th className="py-2 pr-3 text-right font-medium">Surveyed</th>
                    <th className="py-2 pr-3 text-right font-medium">Pending</th>
                    <th className="py-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {zones.map((z) => (
                    <tr key={z.id}>
                      <td className="py-2.5 pr-3 font-mono font-semibold" style={{ color: z.color }}>{z.code}</td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-900">{z.name}</div>
                        <div className="text-[11px] text-slate-500">{z.description}</div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <select
                          value={z.assigned_surveyor_id ?? ''}
                          onChange={(e) => handleAssignZoneSurveyor(z.id, e.target.value)}
                          className="rounded border border-slate-200 px-2 py-1 text-xs"
                        >
                          <option value="">Unassigned</option>
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>{u.name}</option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{z.approved_trees ?? 0}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-amber-700">{z.pending_trees ?? 0}</td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteZone(z.id)}
                          className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="Delete zone"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SPECIES */}
      {subTab === 'species' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <form onSubmit={handleCreateSpecies} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-4">
            <h3 className="text-sm font-semibold text-slate-900">Add Tree Species</h3>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Common Name</label>
              <input
                type="text"
                required
                value={spCommon}
                onChange={(e) => setSpCommon(e.target.value)}
                placeholder="e.g. Sandalwood"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Scientific Name</label>
              <input
                type="text"
                required
                value={spScientific}
                onChange={(e) => setSpScientific(e.target.value)}
                placeholder="e.g. Santalum album"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs italic"
              />
            </div>
            <div className="grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Family</label>
                <input
                  type="text"
                  value={spFamily}
                  onChange={(e) => setSpFamily(e.target.value)}
                  placeholder="Santalaceae"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Origin</label>
                <select
                  value={spNative}
                  onChange={(e) => setSpNative(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  <option value="Native">Native</option>
                  <option value="Naturalized">Naturalized</option>
                  <option value="Exotic">Exotic</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Typical Canopy (m)</label>
              <input
                type="number"
                step="0.5"
                value={spCanopy}
                onChange={(e) => setSpCanopy(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <button type="submit" className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]">
              <Plus className="h-3.5 w-3.5" /> Add Species
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-8">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Species Catalog ({speciesList.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Common Name</th>
                    <th className="py-2 pr-3 font-medium">Scientific Name</th>
                    <th className="py-2 pr-3 font-medium">Origin</th>
                    <th className="py-2 pr-3 text-right font-medium">Trees</th>
                    {user.role === 'admin' && <th className="py-2 text-right font-medium">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {speciesList.map((sp) => (
                    <tr key={sp.id}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{sp.common_name}</td>
                      <td className="py-2 pr-3 italic text-slate-600">{sp.scientific_name}</td>
                      <td className="py-2 pr-3 text-slate-600">{sp.native_status}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{sp.approved_tree_count ?? 0}</td>
                      {user.role === 'admin' && (
                        <td className="py-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteSpecies(sp.id)}
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* GEOJSON MAP LAYERS */}
      {subTab === 'geojson' && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Verified Campus GeoJSON Layers</h3>
            <p className="text-xs text-slate-500">
              Campus boundaries, OSM building footprints, and internal roads are stored outside the application code in <span className="font-mono">/public/geojson/</span>. Upload verified GeoJSON FeatureCollections to update them without rebuilding.
            </p>
          </div>
          {geoMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900">
              {geoMsg}
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {(['boundary', 'buildings', 'roads'] as const).map((layer) => (
              <div key={layer} className="space-y-3 rounded-lg border border-slate-200 p-4">
                <div className="text-xs font-semibold capitalize text-slate-900">
                  Campus {layer} GeoJSON
                </div>
                <p className="text-[11px] text-slate-500">
                  {layer === 'boundary'
                    ? 'Verified OpenStreetMap BMSIT perimeter polygon (way/133125316).'
                    : layer === 'buildings'
                      ? 'OSM footprints: BS Narayan Block, CV Raman Block, Silver Jubilee Block, Architecture, Canteen, Grounds & Gates.'
                      : 'OSM internal campus service roads and Doddaballapur Road frontage.'}
                </p>
                <div className="flex items-center justify-between gap-2">
                  <a
                    href={resolveApiUrl(`/api/geojson/${layer}`)}
                    download={`campus_${layer}.geojson`}
                    className="inline-flex min-h-[34px] items-center text-xs font-medium text-[#14532D] hover:underline"
                  >
                    Download Current
                  </a>
                  <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100">
                    <Upload className="h-3.5 w-3.5" />
                    Replace
                    <input
                      type="file"
                      accept=".geojson,.json"
                      onChange={(e) => handleGeoJsonUpload(layer, e.target.files?.[0])}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* USERS & ROLES */}
      {subTab === 'users' && user.role === 'admin' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <form onSubmit={handleCreateUser} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-4">
            <h3 className="text-sm font-semibold text-slate-900">Provision User Account</h3>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Full Name</label>
              <input
                type="text"
                required
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Email</label>
              <input
                type="email"
                required
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newUserPass}
                onChange={(e) => setNewUserPass(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Role</label>
                <select
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                >
                  <option value="student">Student Surveyor</option>
                  <option value="faculty">Faculty Reviewer</option>
                  <option value="admin">Administrator</option>
                  <option value="public">Public Viewer</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Department</label>
                <input
                  type="text"
                  value={newUserDept}
                  onChange={(e) => setNewUserDept(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <button type="submit" className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-medium text-white hover:bg-[#166534]">
              <UserPlus className="h-3.5 w-3.5" /> Create User
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 xl:col-span-8">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Registered Accounts ({users.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Email</th>
                    <th className="py-2 pr-3 font-medium">Role</th>
                    <th className="py-2 text-right font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="py-2.5 pr-3 font-medium text-slate-900">{u.name}</td>
                      <td className="py-2.5 pr-3 text-slate-600">{u.email}</td>
                      <td className="py-2.5 pr-3">
                        <select
                          value={u.role}
                          onChange={(e) => handleUpdateUserRole(u, e.target.value as UserRole)}
                          className="rounded border border-slate-200 px-2 py-1 text-xs"
                        >
                          <option value="student">Student</option>
                          <option value="faculty">Faculty</option>
                          <option value="admin">Admin</option>
                          <option value="public">Public</option>
                        </select>
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleToggleUserActive(u)}
                          className={`text-xs font-medium ${u.is_active === 1 ? 'text-emerald-700' : 'text-red-700'}`}
                        >
                          {u.is_active === 1 ? 'Active' : 'Disabled'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOG */}
      {subTab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">System Audit Trail</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Timestamp</th>
                  <th className="py-2 pr-3 font-medium">User</th>
                  <th className="py-2 pr-3 font-medium">Action</th>
                  <th className="py-2 pr-3 font-medium">Entity</th>
                  <th className="py-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 pr-3 font-mono text-slate-500 tabular-nums">{log.created_at}</td>
                    <td className="py-2 pr-3 text-slate-800">{log.user_name}</td>
                    <td className="py-2 pr-3 font-mono font-medium text-[#14532D]">{log.action}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">{log.entity_type} {log.entity_id ? `#${log.entity_id}` : ''}</td>
                    <td className="py-2 text-slate-600">{log.details || '—'}</td>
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

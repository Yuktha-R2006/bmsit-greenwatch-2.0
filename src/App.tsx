import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  CheckSquare,
  ClipboardList,
  CloudUpload,
  History,
  LayoutDashboard,
  LogIn,
  LogOut,
  Map as MapIcon,
  Menu,
  PlusCircle,
  QrCode,
  Settings,
  Trees,
  WifiOff,
  X,
} from 'lucide-react';
import { AnalyticsReportsView } from './components/AnalyticsReportsView';
import { AuthModal } from './components/AuthModal';
import { CampusMapView } from './components/CampusMapView';
import { DashboardView } from './components/DashboardView';
import { LandingLoginView } from './components/LandingLoginView';
import { MobileQRModal } from './components/MobileQRModal';
import { RegisterTreeView } from './components/RegisterTreeView';
import { StudentTreesView } from './components/StudentTreesView';
import { TemporalChangeView } from './components/TemporalChangeView';
import { TreeDetailView } from './components/TreeDetailView';
import { VerificationView } from './components/VerificationView';
import { ZonesSpeciesAdminView } from './components/ZonesSpeciesAdminView';
import { apiFetch, setAuthToken } from './lib/api';
import { deleteOfflineDraft, listOfflineDrafts } from './lib/offlineDb';
import { useRealtime, type RealtimeEvent } from './lib/realtime';
import type { DashboardStats, OfflineDraft, Species, User, Zone } from './types';

type ActiveTab =
  | 'map'
  | 'dashboard'
  | 'register'
  | 'my-trees'
  | 'timeline'
  | 'analytics'
  | 'verification'
  | 'admin'
  | 'detail';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('map');
  const [selectedTreeId, setSelectedTreeId] = useState<number | null>(null);
  const [returnTab, setReturnTab] = useState<ActiveTab>('map');
  const [quickCoords, setQuickCoords] = useState<{ lat: number; lng: number } | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [publicBrowseMode, setPublicBrowseMode] = useState(false);
  const [hasAdmin, setHasAdmin] = useState(true);
  const [envPasscodeConfigured, setEnvPasscodeConfigured] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [openTreeInAI, setOpenTreeInAI] = useState(false);
  const [phoneQrOpen, setPhoneQrOpen] = useState(false);
  const [qrLoginError, setQrLoginError] = useState<string | null>(null);

  const [speciesList, setSpeciesList] = useState<Species[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [offlineDrafts, setOfflineDrafts] = useState<OfflineDraft[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [realtimeTick, setRealtimeTick] = useState(0);
  const [geojsonTick, setGeojsonTick] = useState(0);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const liveNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshCatalogsAndStats = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setStatsLoading(true);
    try {
      const [spRes, zRes, stRes] = await Promise.all([
        apiFetch<{ species: Species[] }>('/api/species'),
        apiFetch<{ zones: Zone[] }>('/api/zones'),
        apiFetch<DashboardStats>('/api/stats/dashboard'),
      ]);
      setSpeciesList(spRes.species || []);
      setZones(zRes.zones || []);
      setStats(stRes);
    } catch {
      // ignore if offline
    } finally {
      if (!opts?.silent) setStatsLoading(false);
    }
  }, []);

  const handleRealtimeEvent = useCallback(
    (ev: RealtimeEvent) => {
      if (ev.type === 'geojson:updated') {
        setGeojsonTick((t) => t + 1);
      } else {
        setRealtimeTick((t) => t + 1);
        refreshCatalogsAndStats({ silent: true });
      }
      if (ev.summary) {
        setLiveNotice(ev.summary);
        if (liveNoticeTimerRef.current) clearTimeout(liveNoticeTimerRef.current);
        liveNoticeTimerRef.current = setTimeout(() => setLiveNotice(null), 4500);
      }
    },
    [refreshCatalogsAndStats]
  );

  useRealtime(handleRealtimeEvent);

  useEffect(() => {
    return () => {
      if (liveNoticeTimerRef.current) clearTimeout(liveNoticeTimerRef.current);
    };
  }, []);

  const refreshDraftCount = useCallback(async () => {
    try {
      const drafts = await listOfflineDrafts();
      setOfflineDrafts(drafts);
    } catch {
      setOfflineDrafts([]);
    }
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    if (!navigator.onLine || !user || syncing) return;
    const drafts = await listOfflineDrafts();
    if (drafts.length === 0) return;
    setSyncing(true);
    let syncedCount = 0;

    for (const draft of drafts) {
      try {
        const fd = new FormData();
        Object.entries(draft.payload).forEach(([k, v]) => fd.append(k, String(v)));
        (draft.photos || []).forEach((file) => fd.append('photos', file));
        if (draft.kind === 'new_tree') {
          await apiFetch('/api/trees', { method: 'POST', body: fd });
        } else if (draft.kind === 'repeat_survey' && draft.treeId) {
          await apiFetch(`/api/trees/${draft.treeId}/surveys`, { method: 'POST', body: fd });
        }
        await deleteOfflineDraft(draft.id);
        syncedCount++;
      } catch {
        break;
      }
    }

    await refreshDraftCount();
    if (syncedCount > 0) {
      setSyncNotice(`Synced ${syncedCount} offline survey draft(s) to BMSIT database.`);
      refreshCatalogsAndStats();
      setTimeout(() => setSyncNotice(null), 5000);
    }
    setSyncing(false);
  }, [user, syncing, refreshDraftCount, refreshCatalogsAndStats]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mobileLoginToken = params.get('mobileLogin');
    const targetTreeParam = params.get('tree');
    const targetModeParam = params.get('mode');

    const initAuth = async () => {
      try {
        const statusRes = await apiFetch<{ hasAdmin: boolean; envPasscodeConfigured: boolean; user: User | null }>('/api/auth/status');
        setHasAdmin(statusRes.hasAdmin);
        setEnvPasscodeConfigured(statusRes.envPasscodeConfigured);

        const targetTabParam = params.get('tab');
        if (mobileLoginToken) {
          // Immediately scrub the one-time pairing token from URL bar / history
          window.history.replaceState({}, '', window.location.pathname);
          try {
            const exchanged = await apiFetch<{
              token: string;
              user: User;
              treeId: number | null;
              targetTab?: 'map' | 'register' | 'dashboard' | null;
            }>('/api/auth/mobile-qr/exchange', {
              method: 'POST',
              body: JSON.stringify({ token: mobileLoginToken }),
            });
            setAuthToken(exchanged.token);
            setUser(exchanged.user);
            setPublicBrowseMode(false);
            setQrLoginError(null);
            const targetId =
              exchanged.treeId ??
              (targetTreeParam && Number.isFinite(Number(targetTreeParam)) ? Number(targetTreeParam) : null);
            const requestedTab = exchanged.targetTab || targetTabParam;
            if (targetId !== null) {
              setSelectedTreeId(targetId);
              setOpenTreeInAI(targetModeParam === 'ai' || exchanged.treeId !== null);
              setActiveTab('detail');
            } else if (requestedTab === 'register' && exchanged.user.role === 'student') {
              setActiveTab('register');
            } else if (
              requestedTab === 'dashboard' &&
              (exchanged.user.role === 'admin' || exchanged.user.role === 'faculty')
            ) {
              setActiveTab('dashboard');
            } else if (requestedTab === 'map') {
              setActiveTab('map');
            } else {
              setActiveTab(exchanged.user.role === 'admin' || exchanged.user.role === 'faculty' ? 'dashboard' : 'map');
            }
            return;
          } catch (err: any) {
            setQrLoginError(err?.message || 'This QR sign-in link has expired or was already used.');
          }
        }

        if (statusRes.user) {
          setUser(statusRes.user);
          setActiveTab(statusRes.user.role === 'admin' || statusRes.user.role === 'faculty' ? 'dashboard' : 'map');
        }
      } catch {
        // ignore if offline
      } finally {
        setAuthReady(true);
      }
    };

    initAuth();
    refreshCatalogsAndStats();
    refreshDraftCount();
  }, [refreshCatalogsAndStats, refreshDraftCount]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      syncOfflineQueue();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [syncOfflineQueue]);

  useEffect(() => {
    if (isOnline && user && offlineDrafts.length > 0) {
      syncOfflineQueue();
    }
  }, [isOnline, user, offlineDrafts.length, syncOfflineQueue]);

  function handleSelectTree(id: number) {
    if (activeTab !== 'detail') setReturnTab(activeTab);
    setSelectedTreeId(id);
    setOpenTreeInAI(false);
    setActiveTab('detail');
    setMobileNavOpen(false);
  }

  function handleStudentQuickRegister(lat: number, lng: number) {
    setQuickCoords({ lat, lng });
    setActiveTab('register');
    setMobileNavOpen(false);
  }

  function handleAuthenticated(u: User) {
    setUser(u);
    setHasAdmin(true);
    setPublicBrowseMode(false);
    refreshCatalogsAndStats();
    if (u.role === 'admin' || u.role === 'faculty') {
      setActiveTab('dashboard');
    } else {
      setActiveTab('map');
    }
  }

  function handleLogout() {
    setAuthToken(null);
    setUser(null);
    setPublicBrowseMode(false);
    setActiveTab('map');
    setSelectedTreeId(null);
  }

  if (!authReady) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#F6F8F6] px-4">
        <div className="flex items-center gap-3 text-sm font-medium text-[#14532D]">
          <Trees className="h-5 w-5 animate-pulse" />
          Loading BMSIT Tree Inventory...
        </div>
      </div>
    );
  }

  if (!user && !publicBrowseMode) {
    return (
      <>
        {qrLoginError && (
          <div className="fixed inset-x-4 top-4 z-[1500] mx-auto max-w-md rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-950 shadow-lg flex items-start justify-between gap-3">
            <span>{qrLoginError}</span>
            <button
              type="button"
              onClick={() => setQrLoginError(null)}
              className="rounded p-0.5 text-amber-700 hover:bg-amber-100"
              aria-label="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <LandingLoginView
          hasAdmin={hasAdmin}
          envPasscodeConfigured={envPasscodeConfigured}
          onAuthenticated={(u) => {
            setQrLoginError(null);
            handleAuthenticated(u);
          }}
          onBrowsePublicMap={() => {
            setPublicBrowseMode(true);
            setActiveTab('map');
          }}
        />
      </>
    );
  }

  const isPublicOnly = !user || user.role === 'public';
  const isStudent = user?.role === 'student';
  const isAdminOrFaculty = user?.role === 'admin' || user?.role === 'faculty';

  // PUBLIC VIEWER SHELL: Campus map with trees marked (and read-only tree detail when clicking a marker)
  if (isPublicOnly) {
    return (
      <div className="flex min-h-dvh flex-col bg-[#F6F8F6] text-slate-900">
        <header className="sticky top-0 z-[500] flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-3.5 py-2.5 sm:px-6 sm:py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#14532D] text-white">
              <Trees className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-base">
                BMSIT Campus Tree Map
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#14532D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#166534] whitespace-nowrap"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign In
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-2.5 sm:p-4 lg:p-6">
          {liveNotice && (
            <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-900">
              {liveNotice}
            </div>
          )}
          {activeTab === 'detail' && selectedTreeId !== null ? (
            <TreeDetailView
              treeId={selectedTreeId}
              user={null}
              speciesList={speciesList}
              zones={zones}
              isOnline={isOnline}
              realtimeTick={realtimeTick}
              onBack={() => setActiveTab('map')}
              onDataChanged={() => refreshCatalogsAndStats({ silent: true })}
              onOfflineSaved={refreshDraftCount}
            />
          ) : (
            <CampusMapView
              user={null}
              speciesList={speciesList}
              zones={zones}
              realtimeTick={realtimeTick}
              geojsonTick={geojsonTick}
              onSelectTree={handleSelectTree}
            />
          )}
        </main>

        <AuthModal
          isOpen={authModalOpen}
          hasAdmin={hasAdmin}
          envPasscodeConfigured={envPasscodeConfigured}
          onClose={() => setAuthModalOpen(false)}
          onAuthenticated={handleAuthenticated}
        />
      </div>
    );
  }

  // STRICT ROLE-SPECIFIC NAVIGATION:
  // Student sees ONLY student features (Campus Map, Add / Log Tree, My Logged Trees)
  // Admin / Faculty sees ONLY admin features (Dashboard, Campus Map, Verification Queue, Change Timeline, Analytics & Reports, Zones & Admin)
  const navItems: { id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }[] = isStudent
    ? [
        { id: 'map', label: 'Campus Map', icon: <MapIcon className="h-4 w-4" /> },
        { id: 'register', label: 'Add / Log Tree', icon: <PlusCircle className="h-4 w-4" /> },
        { id: 'my-trees', label: 'My Logged Trees', icon: <ClipboardList className="h-4 w-4" /> },
      ]
    : [
        { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
        { id: 'map', label: 'Campus Map', icon: <MapIcon className="h-4 w-4" /> },
        {
          id: 'verification',
          label: 'Verification Queue',
          icon: <CheckSquare className="h-4 w-4" />,
          badge: stats?.summary.pending_verification || 0,
        },
        { id: 'timeline', label: 'Change Timeline', icon: <History className="h-4 w-4" /> },
        { id: 'analytics', label: 'Analytics & Reports', icon: <BarChart3 className="h-4 w-4" /> },
        { id: 'admin', label: 'Zones & Admin', icon: <Settings className="h-4 w-4" /> },
      ];

  const pageTitleMap: Record<ActiveTab, string> = {
    map: 'BMSIT Campus Tree Map',
    dashboard: 'Environmental Monitoring Dashboard',
    register: 'Add / Log Field Tree',
    'my-trees': 'My Logged Trees',
    timeline: 'Green Cover Change Timeline',
    analytics: 'Analytics, Reports & Exports',
    verification: 'Faculty Verification Queue',
    admin: 'Zones, Species & Administration',
    detail: 'Tree Record & Survey History',
  };

  return (
    <div className="flex min-h-dvh bg-[#F6F8F6] text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-[1000] bg-slate-950/50 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Dark Green Navigation Sidebar */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-[1100] flex h-dvh w-64 shrink-0 flex-col overflow-y-auto bg-[#0C2918] text-emerald-50 transition-transform duration-200 lg:sticky lg:top-0 lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#166534] text-white">
              <Trees className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="font-display text-sm font-semibold tracking-tight text-white truncate">
                BMSIT Tree GIS
              </div>
              <div className="text-[11px] capitalize text-emerald-200/75 truncate">
                {user.role} Portal
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded p-1 text-emerald-200 hover:bg-white/10 lg:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex min-h-[42px] w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#166534] text-white'
                    : 'text-emerald-100/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-4 text-xs">
          <div className="space-y-2.5">
            <div>
              <div className="font-medium text-white truncate">{user.name}</div>
              <div className="text-[11px] capitalize text-emerald-200/75 truncate">
                {user.role} {user.usn_or_id ? `· ${user.usn_or_id}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setPhoneQrOpen(true);
                setMobileNavOpen(false);
              }}
              className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-400/30 bg-[#166534]/50 px-3 py-1.5 text-xs font-medium text-emerald-50 hover:bg-[#166534]"
            >
              <QrCode className="h-3.5 w-3.5" />
              Open on Phone (QR)
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-white/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-[500] flex items-center justify-between gap-2.5 border-b border-slate-200 bg-white px-3 py-2.5 sm:gap-4 sm:px-6 sm:py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-lg">
              {pageTitleMap[activeTab]}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-800 whitespace-nowrap sm:px-2.5 sm:text-xs">
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}

            {isStudent && offlineDrafts.length > 0 && (
              <button
                type="button"
                onClick={syncOfflineQueue}
                disabled={!isOnline || syncing}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60 whitespace-nowrap sm:px-3 sm:text-xs"
              >
                <CloudUpload className="h-3.5 w-3.5" />
                <span>{syncing ? 'Syncing...' : `Sync (${offlineDrafts.length})`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setPhoneQrOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap sm:px-3"
              title="Open signed in on your phone via QR code"
            >
              <QrCode className="h-3.5 w-3.5 text-[#14532D]" />
              <span className="hidden sm:inline">Phone QR</span>
            </button>

            {isStudent && activeTab !== 'register' && (
              <button
                type="button"
                onClick={() => setActiveTab('register')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#14532D] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#166534] whitespace-nowrap sm:px-3.5 sm:py-2"
              >
                <PlusCircle className="h-3.5 w-3.5" />
                <span className="sm:hidden">Log Tree</span>
                <span className="hidden sm:inline">Add / Log Tree</span>
              </button>
            )}
          </div>
        </header>

        {(syncNotice || liveNotice) && (
          <div className="no-print border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-900 sm:px-6">
            {syncNotice || liveNotice}
          </div>
        )}

        <main className={`flex-1 p-3 sm:p-5 lg:p-6 ${isStudent ? 'pb-20 sm:pb-5 lg:pb-6' : ''}`}>
          {activeTab === 'map' && (
            <CampusMapView
              user={user}
              speciesList={speciesList}
              zones={zones}
              realtimeTick={realtimeTick}
              geojsonTick={geojsonTick}
              onSelectTree={handleSelectTree}
              onQuickRegisterAt={isStudent ? handleStudentQuickRegister : undefined}
            />
          )}

          {activeTab === 'register' && isStudent && (
            <RegisterTreeView
              user={user}
              speciesList={speciesList}
              zones={zones}
              initialCoords={quickCoords}
              isOnline={isOnline}
              realtimeTick={realtimeTick}
              onSuccess={() => {
                refreshCatalogsAndStats({ silent: true });
                setQuickCoords(null);
              }}
              onOfflineSaved={refreshDraftCount}
            />
          )}

          {activeTab === 'my-trees' && isStudent && (
            <StudentTreesView
              user={user}
              offlineDrafts={offlineDrafts}
              realtimeTick={realtimeTick}
              onSelectTree={handleSelectTree}
              onAddTree={() => setActiveTab('register')}
            />
          )}

          {activeTab === 'dashboard' && isAdminOrFaculty && (
            <DashboardView
              stats={stats}
              loading={statsLoading}
              user={user}
              onNavigate={(t) => setActiveTab(t as ActiveTab)}
              onSelectTree={handleSelectTree}
            />
          )}

          {activeTab === 'timeline' && isAdminOrFaculty && (
            <TemporalChangeView
              realtimeTick={realtimeTick}
              onSelectTree={handleSelectTree}
            />
          )}

          {activeTab === 'analytics' && isAdminOrFaculty && (
            <AnalyticsReportsView
              stats={stats}
              user={user}
              realtimeTick={realtimeTick}
              onDataChanged={() => refreshCatalogsAndStats({ silent: true })}
            />
          )}

          {activeTab === 'verification' && isAdminOrFaculty && (
            <VerificationView
              realtimeTick={realtimeTick}
              onSelectTree={handleSelectTree}
              onDataChanged={() => refreshCatalogsAndStats({ silent: true })}
            />
          )}

          {activeTab === 'admin' && isAdminOrFaculty && (
            <ZonesSpeciesAdminView
              user={user}
              zones={zones}
              speciesList={speciesList}
              realtimeTick={realtimeTick}
              onRefresh={() => refreshCatalogsAndStats({ silent: true })}
            />
          )}

          {activeTab === 'detail' && selectedTreeId !== null && (
            <TreeDetailView
              treeId={selectedTreeId}
              user={user}
              speciesList={speciesList}
              zones={zones}
              isOnline={isOnline}
              realtimeTick={realtimeTick}
              initialOpenAI={openTreeInAI}
              onBack={() => {
                setOpenTreeInAI(false);
                setActiveTab(returnTab === 'detail' ? 'map' : returnTab);
              }}
              onDataChanged={() => refreshCatalogsAndStats({ silent: true })}
              onOfflineSaved={refreshDraftCount}
            />
          )}
        </main>

        {/* Thumb-friendly Bottom Navigation Bar for Student Field Surveyors on Small Screens */}
        {isStudent && (
          <nav
            aria-label="Mobile navigation"
            className="no-print fixed inset-x-0 bottom-0 z-[500] grid h-14 grid-cols-3 border-t border-slate-200 bg-white/95 backdrop-blur-md sm:hidden"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                    active ? 'text-[#14532D] font-semibold' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.id === 'register' ? 'Log Tree' : item.id === 'my-trees' ? 'My Trees' : 'Map'}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      <MobileQRModal
        isOpen={phoneQrOpen}
        treeId={activeTab === 'detail' ? selectedTreeId : null}
        defaultTargetTab={
          activeTab === 'register'
            ? 'register'
            : activeTab === 'dashboard'
              ? 'dashboard'
              : 'map'
        }
        userRole={user.role}
        onClose={() => setPhoneQrOpen(false)}
      />
    </div>
  );
}

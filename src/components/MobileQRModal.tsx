import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  Globe,
  LayoutDashboard,
  Loader2,
  Map as MapIcon,
  PlusCircle,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

type QRTargetTab = 'map' | 'register' | 'dashboard';
type QRDestination = 'tree' | QRTargetTab;

interface MobileQRModalProps {
  isOpen: boolean;
  treeId?: number | null;
  treeCode?: string | null;
  defaultTargetTab?: QRTargetTab;
  userRole?: string;
  onClose: () => void;
}

interface QRResponse {
  token: string;
  url: string;
  expiresAt: string;
  treeId: number | null;
  targetTab: QRTargetTab | null;
}

const TOTAL_QR_SECONDS = 300; // 5 minutes

function detectSharedOrigin(): { currentOrigin: string; sharedOrigin: string; isDevPreview: boolean } {
  if (typeof window === 'undefined') {
    return { currentOrigin: '', sharedOrigin: '', isDevPreview: false };
  }
  const currentOrigin = window.location.origin;
  const hostname = window.location.hostname;
  if (hostname.startsWith('ais-dev-') && hostname.endsWith('.run.app')) {
    const sharedHost = hostname.replace(/^ais-dev-/, 'ais-pre-');
    return {
      currentOrigin,
      sharedOrigin: `${window.location.protocol}//${sharedHost}`,
      isDevPreview: true,
    };
  }
  return { currentOrigin, sharedOrigin: currentOrigin, isDevPreview: false };
}

export const MobileQRModal: React.FC<MobileQRModalProps> = ({
  isOpen,
  treeId = null,
  treeCode = null,
  defaultTargetTab,
  userRole,
  onClose,
}) => {
  const { currentOrigin, sharedOrigin, isDevPreview } = useMemo(() => detectSharedOrigin(), []);
  const isStudent = userRole === 'student';
  const isAdminOrFaculty = userRole === 'admin' || userRole === 'faculty';

  const destinationOptions = useMemo(() => {
    const opts: { id: QRDestination; label: string; hint: string; icon: React.ReactNode }[] = [];
    if (treeId !== null) {
      opts.push({
        id: 'tree',
        label: treeCode ? `Tree ${treeCode}` : 'This Tree',
        hint: 'Open AI Health Analysis',
        icon: <Sparkles className="h-3.5 w-3.5" />,
      });
    }
    if (isStudent || !userRole) {
      if (isStudent) {
        opts.push({
          id: 'register',
          label: 'Log Field Tree',
          hint: 'Camera + AI Analysis',
          icon: <PlusCircle className="h-3.5 w-3.5" />,
        });
      }
    }
    if (isAdminOrFaculty) {
      opts.push({
        id: 'dashboard',
        label: 'Dashboard',
        hint: 'Summary & Stats',
        icon: <LayoutDashboard className="h-3.5 w-3.5" />,
      });
    }
    opts.push({
      id: 'map',
      label: 'Campus Map',
      hint: 'Browse & Tap Trees',
      icon: <MapIcon className="h-3.5 w-3.5" />,
    });
    return opts;
  }, [treeId, treeCode, isStudent, isAdminOrFaculty, userRole]);

  const computeInitialDestination = useCallback((): QRDestination => {
    if (treeId !== null) return 'tree';
    if (defaultTargetTab === 'register' && isStudent) return 'register';
    if (defaultTargetTab === 'dashboard' && isAdminOrFaculty) return 'dashboard';
    if (defaultTargetTab === 'map') return 'map';
    if (isStudent) return 'register';
    if (isAdminOrFaculty) return 'dashboard';
    return 'map';
  }, [treeId, defaultTargetTab, isStudent, isAdminOrFaculty]);

  const [destination, setDestination] = useState<QRDestination>(computeInitialDestination);
  const [urlMode, setUrlMode] = useState<'shared' | 'current'>(isDevPreview ? 'shared' : 'current');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [loginUrl, setLoginUrl] = useState<string>('');
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [remainingSec, setRemainingSec] = useState<number>(0);
  const [copied, setCopied] = useState(false);

  // Sync default destination whenever the modal opens
  useEffect(() => {
    if (isOpen) {
      setDestination(computeInitialDestination());
      setUrlMode(isDevPreview ? 'shared' : 'current');
    }
  }, [isOpen, computeInitialDestination, isDevPreview]);

  // Allow Escape key to close modal
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const activeOrigin = urlMode === 'shared' && isDevPreview ? sharedOrigin : currentOrigin;

  const generateQr = useCallback(
    async (dest: QRDestination, origin: string) => {
      setLoading(true);
      setError(null);
      setCopied(false);
      try {
        const body =
          dest === 'tree' && treeId !== null
            ? { tree_id: treeId, origin }
            : { tree_id: null, target_tab: dest === 'tree' ? 'map' : dest, origin };

        const res = await apiFetch<QRResponse>('/api/auth/mobile-qr', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        const dataUrl = await QRCode.toDataURL(res.url, {
          width: 320,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0C2918',
            light: '#FFFFFF',
          },
        });
        setQrDataUrl(dataUrl);
        setLoginUrl(res.url);
        const exp = new Date(res.expiresAt).getTime();
        setExpiresAtMs(exp);
        setRemainingSec(Math.max(0, Math.round((exp - Date.now()) / 1000)));
      } catch (err: any) {
        setError(err?.message || 'Could not generate mobile sign-in QR code.');
        setQrDataUrl(null);
        setLoginUrl('');
        setExpiresAtMs(null);
      } finally {
        setLoading(false);
      }
    },
    [treeId]
  );

  useEffect(() => {
    if (isOpen) {
      generateQr(destination, activeOrigin);
    } else {
      setQrDataUrl(null);
      setLoginUrl('');
      setExpiresAtMs(null);
      setError(null);
      setCopied(false);
    }
  }, [isOpen, destination, activeOrigin, generateQr]);

  useEffect(() => {
    if (!isOpen || !expiresAtMs) return;
    const timer = setInterval(() => {
      const sec = Math.max(0, Math.round((expiresAtMs - Date.now()) / 1000));
      setRemainingSec(sec);
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, expiresAtMs]);

  if (!isOpen) return null;

  const isExpired = expiresAtMs !== null && remainingSec <= 0;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  const formattedCountdown = `${mins}:${String(secs).padStart(2, '0')}`;
  const progressPct = Math.max(0, Math.min(100, (remainingSec / TOTAL_QR_SECONDS) * 100));
  const barColor =
    progressPct > 40 ? 'bg-emerald-600' : progressPct > 15 ? 'bg-amber-500' : 'bg-red-500';

  let displayHost = '';
  try {
    displayHost = loginUrl ? new URL(loginUrl).hostname : new URL(activeOrigin).hostname;
  } catch {
    displayHost = activeOrigin;
  }

  const destinationSentence =
    destination === 'tree'
      ? `directly on ${treeCode ? `tree ${treeCode}` : 'this tree'}'s AI Health Analysis`
      : destination === 'register'
        ? 'directly on Add / Log Field Tree'
        : destination === 'dashboard'
          ? 'directly on the monitoring Dashboard'
          : 'on the BMSIT Campus Map';

  async function handleCopy() {
    if (!loginUrl) return;
    try {
      await navigator.clipboard.writeText(loginUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  }

  return (
    <div
      className="fixed inset-0 z-[1400] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-[2px] sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-qr-title"
    >
      <div
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-[#0C2918] to-[#14532D] px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white ring-1 ring-white/25">
              <QrCode className="h-5 w-5" />
            </div>
            <div>
              <h3 id="mobile-qr-title" className="text-sm font-semibold sm:text-[15px]">
                Open Signed In on Phone
              </h3>
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-emerald-100/85">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                One-time secure login · auto-expires in 5 min
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-emerald-100 hover:bg-white/15 hover:text-white"
            aria-label="Close QR modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Destination picker */}
          {destinationOptions.length > 1 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Open Directly To
              </div>
              <div
                className={`grid gap-1.5 ${
                  destinationOptions.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
                }`}
              >
                {destinationOptions.map((opt) => {
                  const selected = destination === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDestination(opt.id)}
                      className={`flex flex-col items-start gap-0.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                        selected
                          ? 'border-[#14532D] bg-emerald-50 text-[#14532D] ring-1 ring-[#14532D]/20'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-semibold leading-tight">
                        {opt.icon}
                        <span className="truncate">{opt.label}</span>
                      </span>
                      <span className={`text-[10px] leading-tight ${selected ? 'text-emerald-800/80' : 'text-slate-500'}`}>
                        {opt.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* QR Code Card */}
          <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-slate-50/80 p-4">
            {loading ? (
              <div className="flex h-[248px] w-[248px] flex-col items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-500">
                <Loader2 className="h-7 w-7 animate-spin text-[#14532D]" />
                Generating secure QR code...
              </div>
            ) : qrDataUrl ? (
              <div className="relative rounded-2xl border border-emerald-900/10 bg-white p-3 shadow-sm">
                <img
                  src={qrDataUrl}
                  alt="Mobile sign-in QR code"
                  className={`h-[224px] w-[224px] rounded-lg transition-opacity sm:h-[244px] sm:w-[244px] ${
                    isExpired ? 'opacity-20 grayscale' : ''
                  }`}
                />
                {isExpired && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 rounded-2xl bg-white/75 backdrop-blur-[1px]">
                    <span className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">
                      QR Code Expired
                    </span>
                    <button
                      type="button"
                      onClick={() => generateQr(destination, activeOrigin)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#14532D] px-3.5 py-2 text-xs font-semibold text-white shadow hover:bg-[#166534]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Generate New QR
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex h-[248px] w-[248px] items-center justify-center rounded-xl border border-slate-200 bg-white text-xs text-slate-400">
                QR code unavailable
              </div>
            )}

            {/* Live countdown + progress bar */}
            {expiresAtMs && !isExpired && !loading && (
              <div className="mt-3.5 w-full max-w-[268px] space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500">Expires in</span>
                  <span className="font-mono font-semibold text-[#14532D] tabular-nums">
                    {formattedCountdown}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full rounded-full transition-all duration-700 ${barColor}`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* URL mode toggle (only shown when on ais-dev- preview host) */}
            {isDevPreview ? (
              <div className="mt-3.5 w-full max-w-[290px] space-y-1.5">
                <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-white p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setUrlMode('shared')}
                    className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                      urlMode === 'shared'
                        ? 'bg-[#14532D] text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Globe className="h-3 w-3" />
                    Shared URL
                  </button>
                  <button
                    type="button"
                    onClick={() => setUrlMode('current')}
                    className={`rounded-md px-2 py-1 font-medium transition-colors ${
                      urlMode === 'current'
                        ? 'bg-[#14532D] text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Preview URL
                  </button>
                </div>
                <p className="truncate text-center text-[10px] text-slate-500">
                  {urlMode === 'shared'
                    ? 'Recommended for phones — opens without AI Studio login.'
                    : 'Only works on devices already signed into AI Studio.'}
                </p>
              </div>
            ) : (
              displayHost && (
                <p className="mt-2.5 truncate max-w-full text-[10px] font-mono text-slate-400">
                  {displayHost}
                </p>
              )
            )}
          </div>

          {/* 3-step instructions */}
          <div className="space-y-1.5 rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3.5 text-xs text-emerald-950">
            <div className="flex items-center gap-1.5 font-semibold text-[#14532D]">
              <Smartphone className="h-3.5 w-3.5" /> Quick Phone Setup
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-relaxed">
              <li>Point your phone&apos;s camera app at the QR code above.</li>
              <li>Tap the prompt to sign in automatically {destinationSentence}.</li>
              <li>
                Tap{' '}
                <strong className="inline-flex items-center gap-0.5">
                  <Camera className="h-3 w-3" /> Take Photo
                </strong>{' '}
                to snap photos with your phone camera and run AI tree health analysis.
              </li>
            </ol>
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => generateQr(destination, activeOrigin)}
              disabled={loading}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh QR
            </button>

            <button
              type="button"
              onClick={handleCopy}
              disabled={!loginUrl || isExpired || loading}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#14532D] px-4 py-2 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-50"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Link Copied' : 'Copy Sign-In Link'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

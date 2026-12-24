import React, { useState } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  GraduationCap,
  Hash,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Trees,
  User as UserIcon,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { User } from '../types';

interface AuthModalProps {
  isOpen: boolean;
  hasAdmin: boolean;
  envPasscodeConfigured: boolean;
  intentMessage?: string | null;
  onClose: () => void;
  onAuthenticated: (user: User) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  envPasscodeConfigured,
  intentMessage,
  onClose,
  onAuthenticated,
}) => {
  const [roleTab, setRoleTab] = useState<'student' | 'admin'>('student');
  const [actionTab, setActionTab] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [usn, setUsn] = useState('');
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      let resp: { token: string; user: User };
      if (actionTab === 'login') {
        resp = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password, portal: roleTab }),
        });
      } else if (roleTab === 'admin') {
        resp = await apiFetch('/api/auth/register-admin', {
          method: 'POST',
          body: JSON.stringify({ name, email, password, passcode }),
        });
      } else {
        resp = await apiFetch('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password, usn_or_id: usn }),
        });
      }
      setAuthToken(resp.token);
      onAuthenticated(resp.user);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#061A0E]/65 p-4 backdrop-blur-sm">
      <div className="w-full max-w-[400px] overflow-hidden rounded-2xl bg-[#FCFDFC] shadow-[0_24px_64px_-16px_rgba(4,24,12,0.55)] ring-1 ring-emerald-950/15">
        {/* Deep Botanical Canopy Header */}
        <div className="relative overflow-hidden bg-gradient-to-br from-[#0E3A21] via-[#14532D] to-[#1A6838] px-6 py-4 text-white">
          <svg
            aria-hidden="true"
            viewBox="0 0 240 120"
            className="pointer-events-none absolute -right-4 -top-4 h-28 w-48 text-emerald-200/12"
            fill="currentColor"
          >
            <path d="M196 12c-28 6-52 24-66 49 26-2 52-18 66-49Zm-48 18c-22 14-36 37-38 62 24-10 38-34 38-62Zm72 24c-26 3-49 18-62 41 25 0 49-15 62-41Z" />
          </svg>
          <div className="relative flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/25">
                <Trees className="h-5 w-5 text-emerald-100" />
              </div>
              <div>
                <h2 className="font-display text-base font-semibold text-white">BMSIT Tree Inventory</h2>
                <p className="text-[11px] text-emerald-100/80">Yelahanka Campus · Green Audit GIS</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-emerald-100/80 transition-colors hover:bg-white/15 hover:text-white"
              aria-label="Close modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-6">
          {intentMessage && (
            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {intentMessage}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#EDF3EE] p-1">
            <button
              type="button"
              onClick={() => {
                setRoleTab('student');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all duration-150 whitespace-nowrap ${
                roleTab === 'student'
                  ? 'bg-[#14532D] text-white shadow-xs'
                  : 'text-slate-600 hover:text-[#14532D]'
              }`}
            >
              <GraduationCap className="h-3.5 w-3.5 shrink-0" />
              <span>Student</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRoleTab('admin');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all duration-150 whitespace-nowrap ${
                roleTab === 'admin'
                  ? 'bg-[#14532D] text-white shadow-xs'
                  : 'text-slate-600 hover:text-[#14532D]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>Admin</span>
            </button>
          </div>

          <div className="mt-4 flex border-b border-emerald-950/10">
            <button
              type="button"
              onClick={() => {
                setActionTab('login');
                setError(null);
              }}
              className={`flex-1 border-b-2 pb-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                actionTab === 'login'
                  ? 'border-[#14532D] text-[#14532D]'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setActionTab('signup');
                setError(null);
              }}
              className={`flex-1 border-b-2 pb-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                actionTab === 'signup'
                  ? 'border-[#14532D] text-[#14532D]'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                {error}
              </div>
            )}

            {actionTab === 'signup' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
                <div className="relative">
                  <UserIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-800/45" />
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter your name"
                    className="w-full rounded-lg border border-emerald-950/15 bg-[#F6F9F6] py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#14532D] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/15"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Campus Email</label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-800/45" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@bmsit.in"
                  className="w-full rounded-lg border border-emerald-950/15 bg-[#F6F9F6] py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#14532D] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/15"
                />
              </div>
            </div>

            {actionTab === 'signup' && roleTab === 'student' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">USN (optional)</label>
                <div className="relative">
                  <Hash className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-800/45" />
                  <input
                    type="text"
                    value={usn}
                    onChange={(e) => setUsn(e.target.value)}
                    placeholder="1BY..."
                    className="w-full rounded-lg border border-emerald-950/15 bg-[#F6F9F6] py-2.5 pl-9 pr-3 font-mono text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#14532D] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/15"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-800/45" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 6 characters"
                  className="w-full rounded-lg border border-emerald-950/15 bg-[#F6F9F6] py-2.5 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#14532D] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/15"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-[#14532D]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {actionTab === 'signup' && roleTab === 'admin' && envPasscodeConfigured && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Admin Passcode</label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-800/45" />
                  <input
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder="Enter admin passcode"
                    className="w-full rounded-lg border border-emerald-950/15 bg-[#F6F9F6] py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#14532D] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/15"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#14532D] to-[#166534] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-all duration-150 hover:from-[#166534] hover:to-[#15803D] disabled:opacity-60 whitespace-nowrap"
            >
              <span>
                {submitting
                  ? 'Please wait...'
                  : `${roleTab === 'admin' ? 'Admin' : 'Student'} ${actionTab === 'login' ? 'Sign In' : 'Sign Up'}`}
              </span>
              {!submitting && <ArrowRight className="h-4 w-4" />}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

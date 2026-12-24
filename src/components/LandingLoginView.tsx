import React, { useState } from 'react';
import { MapPin, Trees } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import type { User } from '../types';

interface LandingLoginViewProps {
  hasAdmin: boolean;
  envPasscodeConfigured: boolean;
  intentMessage?: string | null;
  onAuthenticated: (user: User) => void;
  onBrowsePublicMap: () => void;
}

export const LandingLoginView: React.FC<LandingLoginViewProps> = ({
  envPasscodeConfigured,
  intentMessage,
  onAuthenticated,
  onBrowsePublicMap,
}) => {
  const [roleTab, setRoleTab] = useState<'student' | 'admin'>('student');
  const [actionTab, setActionTab] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [usn, setUsn] = useState('');
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
    } catch (err: any) {
      setError(err?.message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-x-hidden overflow-y-auto bg-[#0C2918] px-3.5 py-6 sm:px-6 sm:py-8">
      <img
        src="/assets/aistudio/Green2_357142c5.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-gradient-to-br from-[#0C2918]/55 via-[#0C2918]/35 to-[#14532D]/55"
      />

      <div className="relative z-10 w-full max-w-sm rounded-2xl border border-white/25 bg-white/95 p-5 shadow-2xl backdrop-blur-md sm:p-7">
        <div className="mb-5 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[#14532D] text-white">
            <Trees className="h-6 w-6" />
          </div>
          <h1 className="font-display text-lg font-semibold text-slate-900">
            BMSIT Tree Inventory
          </h1>
          <p className="text-xs text-slate-500">Yelahanka Campus</p>
        </div>

        {intentMessage && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {intentMessage}
          </div>
        )}

        {/* Role Selector: Student vs Admin */}
        <div className="mb-2.5 flex gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setRoleTab('student');
              setError(null);
            }}
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              roleTab === 'student' ? 'bg-[#14532D] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Student
          </button>
          <button
            type="button"
            onClick={() => {
              setRoleTab('admin');
              setError(null);
            }}
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              roleTab === 'admin' ? 'bg-[#14532D] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Admin
          </button>
        </div>

        {/* Action Selector: Sign In vs Sign Up */}
        <div className="mb-4 flex gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
          <button
            type="button"
            onClick={() => {
              setActionTab('login');
              setError(null);
            }}
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium ${
              actionTab === 'login' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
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
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium ${
              actionTab === 'signup' ? 'bg-white text-[#14532D] shadow-xs' : 'text-slate-600'
            }`}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {error}
            </div>
          )}

          {actionTab === 'signup' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Full name"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#14532D] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@bmsit.in"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#14532D] focus:outline-none"
            />
          </div>

          {actionTab === 'signup' && roleTab === 'student' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">USN (optional)</label>
              <input
                type="text"
                value={usn}
                onChange={(e) => setUsn(e.target.value)}
                placeholder="1BY..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[#14532D] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#14532D] focus:outline-none"
            />
          </div>

          {actionTab === 'signup' && roleTab === 'admin' && envPasscodeConfigured && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Admin Passcode</label>
              <input
                type="password"
                required
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#14532D] focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] w-full rounded-lg bg-[#14532D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#166534] disabled:opacity-60"
          >
            {submitting
              ? 'Please wait...'
              : `${roleTab === 'admin' ? 'Admin' : 'Student'} ${actionTab === 'login' ? 'Sign In' : 'Sign Up'}`}
          </button>
        </form>

        <div className="mt-4 border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={onBrowsePublicMap}
            className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <MapPin className="h-3.5 w-3.5 text-[#14532D]" />
            View Public Campus Map
          </button>
        </div>
      </div>
    </div>
  );
};

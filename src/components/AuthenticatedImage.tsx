import React, { useEffect, useState } from 'react';
import { ImageOff, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { fetchAuthenticatedImageBlob, getAuthToken, MediaFetchError, resolveApiUrl } from '../lib/api';

interface AuthenticatedImageProps {
  src: string;
  alt: string;
  className?: string;
  /** Optional key (e.g., user id) that triggers re-fetching when auth context changes */
  authKey?: string | number | null;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; objectUrl: string }
  | { status: 'error'; code: number; message: string };

function isProtectedMediaUrl(url: string): boolean {
  return typeof url === 'string' && url.startsWith('/api/media/');
}

function resolveDisplaySrc(url: string): string {
  if (typeof url === 'string' && (url.startsWith('/uploads/') || url.startsWith('/api/'))) {
    return resolveApiUrl(url);
  }
  return url;
}

function getFriendlyErrorMessage(code: number, fallback: string, hasToken: boolean): string {
  if (code === 401) {
    return hasToken ? 'Session expired — sign in again' : 'Sign in required to view photo';
  }
  if (code === 403) {
    return hasToken ? 'Not authorized to view photo' : 'Sign in required to view photo';
  }
  if (code === 404) {
    return 'Photo not found';
  }
  return fallback || 'Could not load photo';
}

export const AuthenticatedImage: React.FC<AuthenticatedImageProps> = ({
  src,
  alt,
  className = '',
  authKey = null,
}) => {
  const needsAuthFetch = isProtectedMediaUrl(src);
  const currentToken = needsAuthFetch ? getAuthToken() : null;
  const [retryTick, setRetryTick] = useState(0);
  const [state, setState] = useState<LoadState>(() =>
    needsAuthFetch ? { status: 'loading' } : { status: 'ready', objectUrl: resolveDisplaySrc(src) }
  );

  useEffect(() => {
    if (!needsAuthFetch) {
      setState({ status: 'ready', objectUrl: resolveDisplaySrc(src) });
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;
    let active = true;

    setState({ status: 'loading' });

    fetchAuthenticatedImageBlob(src, controller.signal)
      .then((blob) => {
        if (!active) return;
        const url = URL.createObjectURL(blob);
        createdUrl = url;
        setState({ status: 'ready', objectUrl: url });
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        const code = err instanceof MediaFetchError ? err.status : 0;
        const rawMessage = err instanceof Error ? err.message : 'Could not load photo';
        setState({
          status: 'error',
          code,
          message: getFriendlyErrorMessage(code, rawMessage, Boolean(currentToken)),
        });
      });

    return () => {
      active = false;
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = null;
      }
    };
  }, [src, needsAuthFetch, currentToken, authKey, retryTick]);

  if (state.status === 'loading') {
    return (
      <div
        className={`flex items-center justify-center bg-slate-100 text-slate-400 animate-pulse ${className}`}
        aria-label={`Loading ${alt}`}
      >
        <span className="text-[11px] font-medium">Loading...</span>
      </div>
    );
  }

  if (state.status === 'error') {
    const Icon = state.code === 401 ? Lock : state.code === 403 ? ShieldAlert : ImageOff;
    const canRetry = state.code === 0 || state.code >= 500;
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1 bg-slate-100 px-2 text-center text-slate-500 ${className}`}
        role="img"
        aria-label={`${alt} unavailable: ${state.message}`}
        title={state.message}
      >
        <Icon className="h-4 w-4 shrink-0 text-slate-400" />
        <span className="text-[10px] leading-tight font-medium">{state.message}</span>
        {canRetry && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRetryTick((n) => n + 1);
            }}
            className="mt-0.5 inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-2.5 w-2.5" /> Retry
          </button>
        )}
      </div>
    );
  }

  return (
    <img
      src={state.objectUrl}
      alt={alt}
      className={className}
      onError={() => {
        if (needsAuthFetch) {
          setState({ status: 'error', code: 0, message: 'Failed to display photo' });
        }
      }}
    />
  );
};

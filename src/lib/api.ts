// In-memory auth token only (never stored in localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export async function apiFetch<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const message = typeof data === 'object' && data?.error ? data.error : `Request failed (${res.status})`;
    throw new Error(message);
  }
  if (url.startsWith('/api/') && !contentType.includes('application/json')) {
    throw new Error('Server returned an unexpected response format. Please refresh and try again.');
  }
  return data as T;
}

export class MediaFetchError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'MediaFetchError';
    this.status = status;
  }
}

export async function fetchAuthenticatedImageBlob(
  url: string,
  signal?: AbortSignal
): Promise<Blob> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal,
    cache: 'no-store',
  });

  if (!res.ok) {
    let message = `Image request failed (${res.status})`;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      try {
        const body = await res.json();
        if (body?.error) message = String(body.error);
      } catch {
        // fallback message
      }
    }
    throw new MediaFetchError(res.status, message);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    throw new MediaFetchError(502, 'Server returned an invalid image response');
  }

  const blob = await res.blob();
  if (!blob || blob.size === 0) {
    throw new MediaFetchError(404, 'Image content is empty');
  }
  return blob;
}


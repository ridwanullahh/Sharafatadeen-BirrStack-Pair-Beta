// BismiLLAH — client-side API layer (Sharafatadeen CF Pages static frontend).
// The browser talks ONLY to the BirrStack Server pair backend (API_BASE from
// app-config.js, injected at build from the CF Pages settings env contract).
// Auth: fleet JWT persisted client-side (cross-origin Set-Cookie never lands
// first-party on pages.dev). ONE global re-auth path: onUnauthorized().

declare global {
  interface Window {
    __APP_CONFIG__?: { API_BASE?: string; SITE_BASE?: string };
  }
}

const cfg = typeof window !== 'undefined' ? window.__APP_CONFIG__ ?? {} : {};
export const API_BASE = (cfg.API_BASE ?? (import.meta.env?.API_BASE as string) ?? '').replace(/\/+$/, '');
export const SITE_BASE = (cfg.SITE_BASE ?? '').replace(/\/+$/, '');
const TOKEN_KEY = 'sharaf_admin_token';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* private mode */ }
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(fn: () => void) { unauthorizedHandler = fn; }

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = 'ERROR') { super(message); }
}

async function handle(res: Response) {
  let body: any = null;
  try { body = await res.json(); } catch { body = null; }
  if (res.status === 401 && unauthorizedHandler) {
    setToken(null);
    unauthorizedHandler();
  }
  if (!res.ok) {
    // Fleet error envelope is {"error":{"code","message","requestId"}} — extract
    // the nested message (never stringify the object itself, which yields
    // "[object Object]"). Plain {"error":"..."} or {"message":"..."} still supported.
    const msg = typeof body?.error === 'string' ? body.error : (body?.error?.message ?? body?.message) ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, String(msg), body?.error?.code ?? body?.code ?? 'ERROR');
  }
  // A 2xx response whose body is not parseable JSON is almost always an edge or
  // gateway error page (e.g. the Render fleet waking up) — fail HONESTLY here
  // with a human message instead of returning null and letting pages throw a
  // bare TypeError (which rendered as the dead-end generic error text).
  if (body === null || typeof body !== 'object') {
    throw new ApiError(502, 'Service returned an unreadable response — please try again shortly.', 'BAD_ENVELOPE');
  }
  return body;
}

function delay(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }

export async function apiGet<T = any>(path: string): Promise<T> {
  // GET reads are idempotent; the fleet runs on a hosting tier that cold-starts
  // and its edge occasionally answers with transient 502/503/504s. Retry
  // briefly instead of failing the page on the first hiccup — genuine errors
  // (401/404/etc.) still surface immediately.
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await delay(attempt === 1 ? 700 : 2000);
    try {
      const headers: Record<string, string> = {};
      const token = getToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}${path}`, { headers });
      if (attempt < 2 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        lastErr = new ApiError(res.status, `Request failed (${res.status})`);
        continue;
      }
      return handle(res) as T;
    } catch (err) {
      lastErr = err;
      // Retry only transient failures: network-level rejections (TypeError) and
      // 5xx ApiErrors. Auth/validation errors (401/403/404/4xx) throw at once.
      const transient = !(err instanceof ApiError) || err.status >= 500;
      if (!transient || attempt >= 2) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Request failed');
}

export async function apiPost<T = any>(path: string, body?: unknown, opts: { auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.auth !== false) {
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }
  return handle(await fetch(`${API_BASE}${path}`, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }));
}

export async function apiPatch<T = any>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return handle(await fetch(`${API_BASE}${path}`, { method: 'PATCH', headers, body: body === undefined ? undefined : JSON.stringify(body) }));
}

export async function apiDelete<T = any>(path: string): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return handle(await fetch(`${API_BASE}${path}`, { method: 'DELETE', headers }));
}

export async function apiUpload<T = any>(path: string, formData: FormData): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return handle(await fetch(`${API_BASE}${path}`, { method: 'POST', headers, body: formData }));
}

// ── envelope + field unwrapping (shared by hydrated pages) ──
// The fleet backend returns envelopes like {data:[...], total, hasMore} for
// lists and {data:{...}} (or a raw row with fields at top level, engine fields
// id/_created_at/_revision/_deleted/_checksum) for single docs; some fleet
// versions answered single-item reads with {document:{...}} or double-wrapped
// {data:{document:{...}}}. Every hydrated page unwraps through these helpers so
// a raw envelope/fields-object is NEVER stringified into a visible slot (which
// rendered as literal "[object Object]").

export function unwrapList<T = any>(payload: any): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (!payload || typeof payload !== 'object') return [];
  const d = payload.data ?? payload.documents ?? payload.items;
  if (Array.isArray(d)) return d as T[];
  if (d && typeof d === 'object') return [d as T]; // single doc wrapped in data
  if (payload.document && typeof payload.document === 'object') return [payload.document as T];
  return [];
}

export function unwrapItem<T = any>(payload: any): T | null {
  if (!payload || typeof payload !== 'object') return null;
  const d = payload.data ?? payload.document;
  if (Array.isArray(d)) return d[0] && typeof d[0] === 'object' ? (d[0] as T) : null;
  if (d && typeof d === 'object') {
    // Peel one extra {document:{...}} layer if it carries only engine keys.
    const inner = (d as any).document;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const others = Object.keys(d).filter((k) => k !== 'document' && !/^_/.test(k) && k !== 'id' && k !== 'uid');
      if (!others.length) return inner as T;
    }
    return d as T;
  }
  // Raw row: real fields at top level — but never the bare success envelope.
  const envelopeKeys = ['success', 'error', 'total', 'hasMore', 'requestId', 'message'];
  const fieldKeys = Object.keys(payload).filter((k) => !envelopeKeys.includes(k));
  return fieldKeys.length ? (payload as T) : null;
}

// Coerce any API field to a HUMAN primitive string — never "[object Object]".
// Objects are reduced to their readable content (preferred human keys, then
// lightbase text blocks); anything unreadable falls back to the given text.
export function asText(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    const parts = v.map((x) => asText(x, '')).filter(Boolean);
    return parts.length ? parts.join(', ') : fallback;
  }
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    const preferred = ['text', 'body', 'html', 'markdown', 'name', 'title', 'description', 'label', 'value', 'en', 'excerpt', 'message'];
    for (const key of preferred) {
      const field = obj[key];
      if (typeof field === 'string' && field.trim()) return field;
      if (typeof field === 'number' || typeof field === 'boolean') return String(field);
    }
    if (Array.isArray(obj.blocks)) {
      const blocks = (obj.blocks as unknown[]).map((b) => {
        if (b && typeof b === 'object') {
          const block = b as Record<string, unknown>;
          return asText(block.text ?? block.body ?? block.html ?? '', '');
        }
        return asText(b, '');
      }).filter(Boolean);
      if (blocks.length) return blocks.join('\n\n');
    }
    return fallback;
  }
  return fallback;
}

// ── render helpers (shared by hydrated pages) ──
export function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
export function skeletonCards(n = 6, cls = ''): string {
  let out = '';
  for (let i = 0; i < n; i++) out += `<div class="card animate-pulse ${cls}" style="min-height:180px"><div class="h-4 bg-gray-200 rounded w-3/4 mb-3"></div><div class="h-3 bg-gray-200 rounded w-full mb-2"></div><div class="h-3 bg-gray-200 rounded w-5/6"></div></div>`;
  return out;
}
export function emptyState(msg: string): string {
  return `<div class="card p-12 text-center"><p style="color: var(--color-muted);">${esc(msg)}</p></div>`;
}
export function errorState(err: unknown): string {
  const retryBtn = `<button type="button" class="btn btn-outline mt-4" onclick="window.location.reload()">Try Again</button>`;
  if (err instanceof ApiError) {
    const msg = err.status >= 500 ? 'Service temporarily unavailable — please try again shortly.' : err.message;
    return `<div class="card p-8 text-center" role="alert"><p style="color:#b91c1c;font-weight:600">${esc(msg)}</p>${retryBtn}</div>`;
  }
  // Non-ApiError failures are network-level (fetch TypeError from a cold
  // fleet/service unreachable/CORS-blocked edge page) — show an honest,
  // actionable message with a retry path instead of a dead-end.
  return `<div class="card p-8 text-center" role="alert"><p style="color:#b91c1c;font-weight:600">Could not reach the content service. Please check your connection and try again.</p>${retryBtn}</div>`;
}

// Render markdown via the fleet API (/api/render-markdown). Falls back to
// escaped plain-text paragraphs when the service is unreachable — honest,
// still-readable degradation (no raw HTML injection client-side).
export async function renderMd(markdown: string): Promise<string> {
  // asText guarantees a human primitive (content fields stored as objects —
  // e.g. page text blocks — must never render as "[object Object]").
  const text = asText(markdown);
  if (!text.trim()) return '';
  try {
    const res = await apiPost<{ success: boolean; html: string }>('/api/render-markdown', { markdown: text }, { auth: false });
    if (res && typeof res.html === 'string') return res.html;
  } catch { /* fall through */ }
  return '<p>' + text.split(/\n{2,}/).map((p) => esc(p).replace(/\n/g, '<br/>')).join('</p><p>') + '</p>';
}

// Read a slug from the current static URL path: /school/news/<slug> → <slug>
export function slugFromPath(prefixRegex: RegExp): string {
  const m = window.location.pathname.match(prefixRegex);
  return m && m[1] ? decodeURIComponent(m[1]) : '';
}

// Standard currency formatting for hydrated pages
export function fmtMoney(amount: number | string | undefined | null): string {
  const n = Number(amount ?? 0);
  if (!isFinite(n) || n === 0) return '₦0';
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' }).format(n);
}

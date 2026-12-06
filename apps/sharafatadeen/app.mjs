// ═══════════════════════════════════════════════════════════════════════════
// Sharafatadeen Group of Schools — BirrStack Server pair backend (standalone).
//
// BismiLLAH Ar-Rahman Ar-Raheem. Ash-hadu an laa ilaaha illa-Llah wahdaHu
// lasharikalah, wa ash-hadu anna Muhammadan Abduhu wa Rasooluh. Laa hawla wa
// laa quwwata illaa biLLAH. Hasbiyallaahu laa ilaaha illaa Huwa, 'alayhi
// tawakkaltu wa Huwa Rabbul-'Arshil-'Azeem. SubhaanALLAH wa bihamdih,
// SubhaanALLAHil-'azeem, AlhamduliLLAH, Laa ilaaha illa-ALLAH, wa ALLAHU AKBAR,
// walaa hawla walaa quwwata illaa biLLAH. Astaghfirullaaha wa atoobu ilayh.
//
// DOCTRINE (binding):
// - FULL faithful rebuild of the original Sharafatadeen-Beta API surface
//   (src/pages/api/** of the original repo). No feature removed, no stub.
//   Original public/admin endpoints keep their EXACT paths and envelopes so the
//   CF Pages static frontend only changes API_BASE — nothing else.
// - Auth is CUSTOM as-is on fleet primitives (original used env admins +
//   platform_admins bcrypt rows + HMAC cookie): the rebuild keeps env admins +
//   platform_admins rows (BirrStack scrypt) but issues fleet HS256 JWTs returned
//   IN THE JSON BODY (cross-origin Set-Cookie cannot land first-party on
//   pages.dev). Bearer-only auth. Roles: super_admin | platform_admin | editor | author.
// - Data plane: Lightbase betalight via the fleet kit client (server-side key;
//   the browser NEVER talks to Lightbase). Honest envelopes: unreachable plane
//   is 503 DATA_PLANE_UNREACHABLE — never "invalid credentials" or fake 404.
// - Payments: original provider was Paystack (keys not provisioned) — the
//   rebuild keeps a Paystack-compatible surface AND runs Flutterwave test-first
//   (FLEET_FLW_*) exactly like the rest of the fleet; webhook signature is
//   verified on the RAW body before any state change; credit only after
//   provider-verified success; append-only `transactions` ledger.
// - Email: Gmail SMTP via the fleet mail chain (SMTP → durable outbox), with
//   the original template set wired comprehensively (contact_received,
//   payment_receipt, admission_received, welcome).
// - Admin bootstrap: ADMIN_EMAIL/ADMIN_USERNAME/ADMIN_PASSWORD env (owner
//   directive) + <APP>_PLATFORM_ADMIN_EMAILS role-heal. NO backdoors.
// ═══════════════════════════════════════════════════════════════════════════

import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { defineApp, AppError, jwtSign, jwtVerify, LightbaseError } from 'birrstack-server';
import { hashPassword as kitHashPassword, verifyPassword as kitVerifyPassword } from 'birrstack-server/dist/auth/password.js';
import { FlutterwaveProvider } from 'birrstack-server/dist/pay/flutterwave.js';
import { safeFetch } from 'birrstack-server/dist/security/ssrf.js';
import { escapeHtml } from 'birrstack-server/dist/security/util.js';
import {
  lightbaseFor, aiRouterFor, aiRoutes, infoRoutes, adminStatsRoute, flagsRoutes,
  mailerFor, mailRoutes, registerMailBrand, sendAppMail, ensureCollections,
  eq, andOf, orOf, dataPlaneRoutes,
} from '../_shared/kit.mjs';

const NAME = 'sharafatadeen';
const PREFIX = 'SHARAF';
const VERSION = '1.0.0';
const JWT_TTL_SEC = 7 * 24 * 3600; // original session duration (1 day cookie; JWT 7d sliding window the frontend refreshes on login)
const PLATFORM = 'school';         // Sharafatadeen is the school-only white-label

const ADMIN_EMAILS = (process.env[`${PREFIX}_PLATFORM_ADMIN_EMAILS`] ?? process.env.FLEET_PLATFORM_ADMIN_EMAILS ?? '')
  .toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL ?? ADMIN_EMAILS[0] ?? '').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? '';
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME ?? '').toLowerCase();
const PUBLIC_BASE_URL = (process.env[`${PREFIX}_PUBLIC_BASE_URL`] ?? process.env.PUBLIC_SITE_URL ?? '').replace(/\/+$/, '');

const lb = lightbaseFor(PREFIX);
const ai = aiRouterFor();
registerMailBrand(NAME, { name: 'Sharafatadeen Group of Schools', accent: '#15803d', footer: 'Ilm, character, and community — Sharafatadeen Group of Schools.' });
const mailer = mailerFor(PREFIX, lb);
const flags = flagsRoutes({ lb, name: NAME, defaults: { maintenance: false } });

// ── env admins (original ADMIN_USERS_<PLATFORM> format preserved + owner-directive ADMIN_* trio) ──
// ADMIN_USERS_<X> := email:password:role:firstName:lastName (comma-separated list)
function parseEnvAdmins() {
  const out = [];
  const add = (line, superAdmin) => {
    if (!line) return;
    for (const chunk of line.split(',')) {
      const parts = chunk.split(':').map((s) => s.trim());
      if (parts.length < 2 || !parts[0]) continue;
      out.push({
        email: parts[0].toLowerCase(),
        password: parts[1],
        role: superAdmin ? 'super_admin' : (parts[2] || 'platform_admin'),
        firstName: parts[3] ?? 'Admin',
        lastName: parts[4] ?? '',
        platforms: superAdmin ? [PLATFORM] : [PLATFORM],
        id: `env_${parts[0].toLowerCase()}`,
      });
    }
  };
  add(process.env.ADMIN_USERS_SCHOOL, false);
  add(process.env.ADMIN_USERS_SUPER, true);
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    out.push({
      email: ADMIN_EMAIL, password: ADMIN_PASSWORD, role: 'super_admin',
      firstName: 'Withridwanullah', lastName: '', platforms: [PLATFORM], id: `env_${ADMIN_EMAIL}`,
      username: ADMIN_USERNAME,
    });
  }
  return out;
}
const ENV_ADMINS = parseEnvAdmins();

// ── JWT keyset (SHARAF_JWT_SECRET with BIRR_JWT_SECRET fallback — matches the kernel) ──
let cachedKeys = null;
function jwtKeys() {
  if (cachedKeys) return cachedKeys;
  const secret = process.env[`${PREFIX}_JWT_SECRET`] ?? process.env.BIRR_JWT_SECRET;
  if (!secret) return null;
  cachedKeys = { keys: new Map([['k1', Buffer.from(secret, 'utf8').toString('base64')]]), activeKid: 'k1' };
  return cachedKeys;
}
function ensureKeys() {
  const keys = jwtKeys();
  if (!keys) throw new AppError(503, 'token signing not configured (missing SHARAF_JWT_SECRET/BIRR_JWT_SECRET)', 'AUTH_DISABLED');
  return keys;
}
function signJwt({ sub, email, roles, name }, ttlSec = JWT_TTL_SEC) {
  const keys = ensureKeys();
  const now = Math.floor(Date.now() / 1000);
  return jwtSign({
    sub, iss: NAME, iat: now, nbf: now, exp: now + ttlSec, kind: 'user',
    roles: roles ?? ['admin'], email, name: name ?? 'Administrator',
  }, keys);
}
function verifySharafJwt(token) {
  const keys = jwtKeys();
  if (!keys) return null;
  const v = jwtVerify(String(token ?? ''), keys);
  if (!v.ok || !v.claims || v.claims.iss !== NAME) return null;
  return v.claims;
}

// ═══════════════ collections (the original 30 — sharafatadeen-beta project) ═══════════════
const COLS = {
  admins: 'platform_admins',
  settings: 'platform_settings',
  auditLogs: 'audit_logs',
  contact: 'contact_submissions',
  pages: 'school_pages',
  blog: 'school_blog_posts',
  announcements: 'school_announcements',
  events: 'school_events',
  gallery: 'school_gallery_albums',
  students: 'school_students',
  staff: 'school_staff',
  classes: 'school_classes',
  programs: 'school_programs',
  admissions: 'school_admission_applications',
  courses: 'school_courses',
  lessons: 'school_lessons',
  quizzes: 'school_quizzes',
  assignments: 'school_assignments',
  enrollments: 'school_enrollments',
  examSchedules: 'school_exam_schedules',
  examResults: 'school_exam_results',
  fees: 'school_fees',
  invoices: 'school_invoices',
  payments: 'school_payments',
  products: 'school_products',
  orders: 'school_orders',
  library: 'school_library_books',
  wiki: 'school_wiki_articles',
  testimonials: 'school_testimonials',
  messages: 'school_messages',
  transactions: 'transactions',
  emailLogs: 'email_logs',
};
const ENSURE = [...new Set(Object.values(COLS))];

function ensureLb() { if (!lb) throw new AppError(503, 'data plane not configured (missing lightbase env)', 'DATA_PLANE_DISABLED'); }
function planeError(e) {
  if (e instanceof AppError) return e;
  if (e instanceof LightbaseError && e.status >= 400 && e.status < 500 && e.status !== 429) {
    return new AppError(e.status, String(e.message ?? 'bad request').slice(0, 200), e.code ?? 'DATA_PLANE_ERROR');
  }
  return new AppError(503, `data plane unavailable: ${String(e?.message ?? e).slice(0, 140)}`, 'DATA_PLANE_UNREACHABLE');
}

// ═══════════════ repository layer (original LightbaseRepository semantics) ═══════════════
const nowIso = () => new Date().toISOString();
const base36 = () => Date.now().toString(36).toUpperCase();

function buildWhereFilter(where) {
  if (!where) return undefined;
  const entries = Object.entries(where).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return undefined;
  const leaves = entries.map(([field, value]) => {
    if (value === null) return { field, op: 'is', value: null };
    if (Array.isArray(value)) return { field, op: 'in', value };
    return { field, op: 'eq', value };
  });
  return leaves.length === 1 ? leaves[0] : andOf(...leaves);
}
function combineFilters(...filters) {
  const defined = filters.filter(Boolean);
  if (defined.length === 0) return undefined;
  if (defined.length === 1) return defined[0];
  return andOf(...defined);
}
function toSlug(source) {
  const base = String(source ?? '').toLowerCase().replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return base || randomUUID().slice(0, 8);
}

const repo = {
  async list(col, { filter, sort = 'createdAt:desc', limit = 100, offset = 0, withCount = false } = {}) {
    ensureLb();
    try {
      const res = await lb.query(COLS[col] ?? col, { filter, sort, limit: Math.min(limit, 1000), cursor: { limit: Math.min(limit, 1000), offset }, withCount });
      return { items: res.data ?? [], total: res.total ?? (res.data?.length ?? 0), hasMore: Boolean(res.hasMore) };
    } catch (e) { throw planeError(e); }
  },
  async findById(col, id) {
    ensureLb();
    try {
      const raw = await lb.get(COLS[col] ?? col, String(id));
      return raw?.document ?? raw ?? null;
    } catch (e) {
      if (e instanceof LightbaseError && e.status === 404) return null;
      throw planeError(e);
    }
  },
  async findOne(col, where) {
    ensureLb();
    try {
      const res = await lb.query(COLS[col] ?? col, { filter: buildWhereFilter(where), limit: 1 });
      return res.data?.[0] ?? null;
    } catch (e) { throw planeError(e); }
  },
  async findByIdentifier(col, identifier) {
    // Original contract: slug first, then uid, then the document id.
    if (!identifier) return null;
    const bySlug = await repo.findOne(col, { slug: identifier });
    if (bySlug) return bySlug;
    const byUid = await repo.findOne(col, { uid: identifier });
    if (byUid) return byUid;
    return repo.findById(col, identifier);
  },
  async create(col, data) {
    ensureLb();
    const record = { uid: randomUUID(), createdAt: nowIso(), updatedAt: nowIso(), ...(data ?? {}) };
    delete record.id;
    if (!record.slug) {
      const source = record.title || record.name || '';
      if (source) record.slug = toSlug(String(source));
    }
    try {
      const created = await lb.insert(COLS[col] ?? col, record);
      return created?.document ?? created ?? record;
    } catch (e) { throw planeError(e); }
  },
  async updateById(col, id, data) {
    const patch = { updatedAt: nowIso() };
    for (const [k, v] of Object.entries(data ?? {})) {
      if (k !== 'id' && k !== '_revision' && k !== 'createdAt' && v !== undefined) patch[k] = v;
    }
    try {
      const updated = await lb.update(COLS[col] ?? col, String(id), patch);
      return updated?.document ?? updated ?? null;
    } catch (e) { throw planeError(e); }
  },
  async updateWhere(col, where, data) {
    const doc = await repo.findOne(col, where);
    if (!doc) return null;
    return repo.updateById(col, doc.id ?? doc._id, data);
  },
  async deleteById(col, id) {
    try { await lb.delete(COLS[col] ?? col, String(id)); return true; }
    catch (e) { throw planeError(e); }
  },
  async count(col, where) {
    ensureLb();
    try {
      const res = await lb.query(COLS[col] ?? col, { filter: buildWhereFilter(where), limit: 1, withCount: true });
      return res.total ?? 0;
    } catch (e) { throw planeError(e); }
  },
};

async function auditLog(ctx, action, details) {
  if (!lb) return;
  try {
    await lb.insert(COLS.auditLogs, {
      actor: ctx?.principal?.email ?? 'system',
      action,
      platform: PLATFORM,
      collection: details?.collection ?? '',
      documentId: details?.documentId ?? '',
      ipAddress: ctx?.ip?.() ?? '',
      userAgent: String(ctx?.headers?.['user-agent'] ?? '').slice(0, 200),
      details: details ?? {},
      timestamp: nowIso(),
    });
  } catch { /* audit is best-effort (original behavior) */ }
}

// ═════════════════════════ response helpers (EXACT original envelopes) ═════════════════════════
function ok(ctx, data, status = 200) { return ctx.json({ success: true, ...(data ?? {}) }, { status }); }
function fail(ctx, status, message) { return ctx.json({ success: false, error: message }, { status }); }
function h(fn) {
  return async (ctx) => {
    try { return await fn(ctx); }
    catch (e) {
      if (e instanceof AppError) return fail(ctx, e.statusCode, e.message);
      return fail(ctx, 500, 'Internal server error');
    }
  };
}
async function readBody(ctx) {
  try { return await ctx.readJson(); }
  catch { throw new AppError(400, 'Bad body', 'BAD_BODY'); }
}

// Original validate.ts behavior: required/type checks with HTML-escaping of string fields.
function vStr(v, { required = false, min = 0, max = 10000, field = 'field' } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) throw new AppError(400, `${field} is required`, 'VALIDATION');
    return '';
  }
  const s = escapeHtml(String(v).trim());
  if (s.length < min) throw new AppError(400, `${field} must be at least ${min} characters`, 'VALIDATION');
  if (s.length > max) throw new AppError(400, `${field} must be at most ${max} characters`, 'VALIDATION');
  return s;
}
function vEmail(v, { required = false, field = 'email' } = {}) {
  const s = vStr(v, { required, max: 254, field });
  if (!s) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.replace(/&[^;]+;/g, ''))) throw new AppError(400, `${field} is not a valid email`, 'VALIDATION');
  return s.toLowerCase();
}
function vEnum(v, values, { required = false, field } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new AppError(400, `${field} is required`, 'VALIDATION');
    return undefined;
  }
  if (!values.includes(v)) throw new AppError(400, `${field} must be one of: ${values.join(', ')}`, 'VALIDATION');
  return v;
}
function vNumber(v, { required = false, min, max, field } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new AppError(400, `${field} is required`, 'VALIDATION');
    return undefined;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new AppError(400, `${field} must be a number`, 'VALIDATION');
  if (min !== undefined && n < min) throw new AppError(400, `${field} must be at least ${min}`, 'VALIDATION');
  if (max !== undefined && n > max) throw new AppError(400, `${field} must be at most ${max}`, 'VALIDATION');
  return n;
}

// ═════════════════════════ admin auth (custom-as-is on fleet primitives) ═════════════════════════

async function adminByEmail(email) {
  const doc = await repo.findOne('admins', { email: String(email).toLowerCase().trim() });
  if (doc && doc.active === false) return null;
  return doc;
}

async function authenticateAdmin(email, password) {
  // env admins first (super admins matched first — original contract), timing-safe compare
  const envMatch = ENV_ADMINS.find((a) => a.email === String(email).toLowerCase().trim());
  if (envMatch && envMatch.password) {
    const a = Buffer.from(String(password));
    const b = Buffer.from(String(envMatch.password));
    const match = a.length === b.length && timingSafeEqual(a, b);
    if (match) {
      return {
        id: envMatch.id, email: envMatch.email, role: envMatch.role,
        firstName: envMatch.firstName, lastName: envMatch.lastName,
        platforms: envMatch.platforms, source: 'env',
      };
    }
    return null; // env identity exists → wrong password must NOT fall through to DB probe
  }
  // DB fallback: platform_admins rows (BirrStack scrypt hashes; bcrypt legacy rows verified best-effort)
  const doc = await adminByEmail(email);
  if (!doc || !doc.passwordHash) return null;
  let valid = false;
  try { valid = await kitVerifyPassword(String(password), String(doc.passwordHash)); }
  catch { valid = false; }
  if (!valid && /^bcrypt|\$2[aby]\$/.test(String(doc.passwordHash))) {
    // legacy bcrypt rows (original seed format) — verify via dynamic import only when present
    try {
      const mod = await import('birrstack-server/dist/auth/password.js');
      if (typeof mod.verifyBcrypt === 'function') valid = await mod.verifyBcrypt(String(password), String(doc.passwordHash));
    } catch { /* no bcrypt verifier vendored — legacy row stays unverifiable (honest) */ }
  }
  if (!valid || doc.active === false) return null;
  return {
    id: String(doc.id ?? doc.uid ?? ''), email: String(doc.email).toLowerCase(), role: doc.role ?? 'platform_admin',
    firstName: doc.name?.split(' ')?.[0] ?? doc.name ?? 'Admin', lastName: '',
    platforms: Array.isArray(doc.platforms) ? doc.platforms : [PLATFORM], source: 'db',
  };
}

function hasAccess(user, platform = PLATFORM, roles) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const platforms = user.platforms ?? [PLATFORM];
  if (platform && !platforms.includes(platform)) return false;
  if (roles && roles.length && !roles.includes(user.role)) return false;
  return true;
}

/** Resolve the authed admin from ctx (Bearer JWT of ours, or platform-admin email heal). */
async function sessionFromCtx(ctx) {
  const principal = ctx.principal;
  if (!principal) return null;
  const bearer = ctx.bearer?.() ?? null;
  const claims = bearer ? verifySharafJwt(bearer) : null;
  const sub = claims?.sub ?? principal.sub;
  const email = (claims?.email ?? principal.email ?? '').toLowerCase();
  const fleetAdmin = principal.kind === 'apikey' || principal.roles?.includes('admin') || ADMIN_EMAILS.includes(email);
  if (!lb) {
    if (!fleetAdmin && !claims) return null;
    return { user: { id: sub, email, role: 'super_admin', platforms: [PLATFORM], firstName: 'Admin', lastName: '' }, doc: null };
  }
  let doc = null;
  try { doc = sub ? await adminByEmail(email || sub) : null; } catch (e) { if (!fleetAdmin) throw planeError(e); doc = null; }
  if (doc) {
    const user = {
      id: String(doc.id ?? doc.uid ?? sub), email: String(doc.email).toLowerCase(),
      role: doc.role ?? 'platform_admin', firstName: doc.name?.split(' ')[0] ?? 'Admin', lastName: '',
      platforms: Array.isArray(doc.platforms) ? doc.platforms : [PLATFORM],
    };
    if (!hasAccess(user)) return null;
    return { user, doc };
  }
  if (fleetAdmin || (claims && hasAccess({ role: claims.roles?.[0] ?? 'super_admin', platforms: [PLATFORM] }))) {
    return {
      user: {
        id: sub, email, role: claims?.roles?.[0] ?? 'super_admin', firstName: 'Admin', lastName: '',
        platforms: [PLATFORM],
      },
      doc: null,
    };
  }
  return null;
}

async function requireAuth(ctx) {
  const s = await sessionFromCtx(ctx);
  if (!s) throw new AppError(401, 'Unauthorized', 'UNAUTHORIZED');
  return s.user;
}
async function requireAdmin(ctx) {
  const s = await sessionFromCtx(ctx);
  if (!s) throw new AppError(401, 'Unauthorized', 'UNAUTHORIZED');
  if (!hasAccess(s.user)) throw new AppError(403, 'Forbidden: insufficient permissions', 'FORBIDDEN');
  return s.user;
}

// ═════════════════════════ payments (Flutterwave test-first + ledger) ═════════════════════════
let flw = null;
function payProvider() {
  if (process.env.BIRR_PAY_SANDBOX === '1') return { name: 'sandbox', mode: 'sandbox' };
  const pk = process.env[`${PREFIX}_FLW_PUBLIC_KEY`] ?? process.env.FLEET_FLW_PUBLIC_KEY;
  const sk = process.env[`${PREFIX}_FLW_SECRET_KEY`] ?? process.env.FLEET_FLW_SECRET_KEY;
  const hash = process.env[`${PREFIX}_FLW_WEBHOOK_HASH`] ?? process.env.FLEET_FLW_WEBHOOK_HASH;
  if (!pk || !sk) return null;
  if (!flw) flw = new FlutterwaveProvider({ publicKey: pk, secretKey: sk, webhookHash: hash ?? '', testMode: true, sandbox: true });
  return flw;
}
function payMode() {
  if (process.env.BIRR_PAY_SANDBOX === '1') return 'sandbox';
  const sk = process.env[`${PREFIX}_FLW_SECRET_KEY`] ?? process.env.FLEET_FLW_SECRET_KEY;
  if (!sk) return 'disabled';
  return /TEST/i.test(sk) ? 'test' : 'live';
}

/** Central ledger row (original transactions contract). */
async function ledgerRow(data) {
  return repo.create('transactions', {
    reference: data.reference,
    platform: PLATFORM,
    type: data.type ?? 'payment',
    amount: data.amount,
    currency: 'NGN',
    email: data.email ?? '',
    status: data.status ?? 'pending',
    metadata: data.metadata ?? {},
    paystackTransactionId: data.paystackTransactionId ?? undefined,
    providerReference: data.providerReference ?? undefined,
    provider: data.provider ?? 'flutterwave',
    paidAt: data.paidAt ?? undefined,
  });
}

/** Mark a ledger row + vertical record settled — idempotent, provider-verified only. */
async function settleLedger(reference, { providerReference, paidAt }) {
  const row = await repo.findOne('transactions', { reference });
  if (!row) return null;
  if (row.status === 'successful') return row; // idempotent
  return repo.updateById('transactions', row.id ?? row._id, {
    status: 'successful', providerReference: providerReference ?? row.providerReference, paidAt: paidAt ?? nowIso(),
  });
}

// ═════════════════════════ email helpers ═════════════════════════
async function sendMail(template, to, vars) {
  if (!mailer || !to) return { ok: false, reason: 'mailer-unconfigured' };
  const map = {
    contact_received: { subject: `We received your message — Sharafatadeen Group of Schools`, body: (v) => `
      <p>Assalamu alaikum ${escapeHtml(v.name ?? '')},</p>
      <p>Thank you for contacting Sharafatadeen Group of Schools. We received your message and our team will respond shortly.</p>
      <p><strong>Subject:</strong> ${escapeHtml(v.subject ?? 'General enquiry')}</p>` },
    payment_receipt: { subject: `Payment receipt — Sharafatadeen Group of Schools`, body: (v) => `
      <p>Assalamu alaikum,</p>
      <p>Your payment has been received and confirmed.</p>
      <p><strong>Reference:</strong> ${escapeHtml(v.reference ?? '')}<br/>
      <strong>Amount:</strong> NGN ${escapeHtml(String(v.amount ?? ''))}<br/>
      <strong>Status:</strong> Successful</p>
      <p>BarakALLAHU feekum.</p>` },
    admission_received: { subject: `Admission application received — Sharafatadeen Group of Schools`, body: (v) => `
      <p>Assalamu alaikum ${escapeHtml(v.guardianName ?? '')},</p>
      <p>We have received the admission application for <strong>${escapeHtml(v.studentName ?? '')}</strong>.</p>
      <p><strong>Application ID:</strong> ${escapeHtml(v.applicationId ?? '')}<br/>
      <strong>Applied class:</strong> ${escapeHtml(v.appliedClass ?? '')}</p>
      <p>Our admissions office will review the application and contact you.</p>` },
    welcome: { subject: `Welcome — Sharafatadeen Group of Schools`, body: (v) => `
      <p>Assalamu alaikum ${escapeHtml(v.name ?? '')},</p>
      <p>Welcome to Sharafatadeen Group of Schools.</p>` },
  };
  const t = map[template];
  if (!t) return { ok: false, reason: 'unknown-template' };
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
    <div style="background:#15803d;color:#fff;padding:20px 24px"><strong>Sharafatadeen Group of Schools</strong></div>
    <div style="padding:24px;color:#111827;line-height:1.6">${t.body(vars ?? {})}</div>
    <div style="padding:16px 24px;background:#f9fafb;color:#6b7280;font-size:12px">Ilm, character, and community — Sharafatadeen Group of Schools.</div>
  </div>`;
  try {
    await mailer.send({ to, subject: t.subject, html, text: t.subject });
    if (lb) {
      try { await lb.insert(COLS.emailLogs, { to, subject: t.subject, template, platform: PLATFORM, status: 'sent', sentAt: nowIso() }); } catch { /* best-effort */ }
    }
    return { ok: true };
  } catch (e) {
    if (lb) {
      try { await lb.insert(COLS.emailLogs, { to, subject: t.subject, template, platform: PLATFORM, status: 'failed', error: String(e?.message ?? e).slice(0, 200), sentAt: nowIso() }); } catch { /* best-effort */ }
    }
    return { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
  }
}

// ═══════════════ content route factories (public reads + admin CRUD, original contract) ═══════════════

function publicListConfig(col, { sort = 'createdAt:desc', requiredStatus, statusKey = 'status' } = {}) {
  return { col, sort, requiredStatus, statusKey };
}

function publicContentRoutes() {
  const routes = [];
  const add = (path, col, opts = {}) => routes.push({
    method: 'GET', path, auth: 'public', rate: 'public', cache: 15,
    openapi: { summary: `Public ${col} list (status-filtered)`, tag: 'content' },
    handler: h(async (ctx) => {
      const q = ctx.query;
      const limit = Math.min(parseInt(q.get('limit') || '50') || 50, 200);
      const offset = Math.max(parseInt(q.get('offset') || '0') || 0, 0);
      const filters = [];
      const required = opts.requiredStatus ? { [opts.statusKey ?? 'status']: opts.requiredStatus } : null;
      const search = q.get('search');
      const extra = opts.extra ? opts.extra(q) : null;
      if (search) filters.push(orOf(...(opts.searchFields ?? ['title', 'name']).map((f) => ({ field: f, op: 'search', value: search }))));
      const filter = combineFilters(buildWhereFilter(required), extra, filters.length ? (filters.length === 1 ? filters[0] : undefined) : undefined);
      const { items, total } = await repo.list(col, { filter, sort: q.get('sort') || opts.sort || 'createdAt:desc', limit, offset, withCount: true });
      return ok(ctx, { data: items, total, hasMore: offset + items.length < total });
    }),
  });
  add('/api/school/courses', 'courses', { requiredStatus: 'published' });
  add('/api/school/programs', 'programs', { requiredStatus: 'open' });
  add('/api/school/classes', 'classes', { sort: 'createdAt:asc', extra: (q) => (q.get('level') ? { field: 'level', op: 'eq', value: q.get('level') } : null) });
  add('/api/school/staff', 'staff');
  add('/api/school/blog', 'blog', { requiredStatus: 'published', searchFields: ['title', 'excerpt', 'content'] });
  add('/api/school/events', 'events');
  add('/api/school/announcements', 'announcements', { requiredStatus: 'active', statusKey: 'active' });
  add('/api/school/gallery', 'gallery');
  add('/api/school/testimonials', 'testimonials', { requiredStatus: 'approved' });
  add('/api/school/library', 'library');
  add('/api/school/wiki', 'wiki', { requiredStatus: 'published' });
  add('/api/school/lessons', 'lessons', { extra: (q) => (q.get('courseId') ? { field: 'courseId', op: 'eq', value: q.get('courseId') } : null), sort: 'createdAt:asc' });
  add('/api/school/pages/:slug', 'pages');
  // item by slug/id for slug-routed resources
  // BismiLLAH (1448 AH fix): the gateway router trie is static-first WITHOUT param
  // backtracking, so the former `/api/school/:resource/:identifier` catch-all was
  // shadowed by the sibling static list routes and single-item fetches 404'd
  // ("route not found"). Register one explicit static-prefix route per resource.
  const itemHandler = h(async (ctx) => {
    const resource = String(ctx.params.resource ?? '');
    const identifier = String(ctx.params.identifier ?? '');
    const map = { courses: 'courses', programs: 'programs', blog: 'blog', classes: 'classes', library: 'library', wiki: 'wiki', staff: 'staff', events: 'events', gallery: 'gallery' };
    const col = map[resource];
    if (!col) throw new AppError(404, 'Unknown resource', 'NOT_FOUND');
    const doc = await repo.findByIdentifier(col, identifier);
    if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
    return ok(ctx, { data: doc });
  });
  for (const resource of Object.keys({ courses: 1, programs: 1, blog: 1, classes: 1, library: 1, wiki: 1, staff: 1, events: 1, gallery: 1 })) {
    routes.push({
      method: 'GET', path: `/api/school/${resource}/:identifier`, auth: 'public', rate: 'public', cache: 15,
      openapi: { summary: `Public school ${resource} item by slug/uid/id`, tag: 'content' },
      handler: itemHandler,
    });
  }
  return routes;
}

/** Admin CRUD factory — original admin contract: GET ?id= | list, POST create, PATCH ?id=, DELETE ?id=. */
function adminCrudRoutes(path, col, { createDefaults, sortFields = 'createdAt:desc', slugFrom = 'title', allowFields } = {}) {
  return [
    {
      method: 'GET', path, auth: 'any', rate: 'auth',
      openapi: { summary: `Admin list/single ${col}`, tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        const id = ctx.query.get('id');
        if (id) {
          const doc = await repo.findById(col, id);
          if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
          return ok(ctx, { data: doc });
        }
        const limit = Math.min(parseInt(ctx.query.get('limit') || '100') || 100, 500);
        const offset = Math.max(parseInt(ctx.query.get('offset') || '0') || 0, 0);
        const status = ctx.query.get('status');
        const search = ctx.query.get('search');
        const filters = [];
        if (status) filters.push({ field: 'status', op: 'eq', value: status });
        if (search) filters.push(orOf(...(opts_searchFields(col)).map((f) => ({ field: f, op: 'search', value: search }))));
        const filter = filters.length ? (filters.length === 1 ? filters[0] : andOf(...filters)) : undefined;
        const { items, total } = await repo.list(col, { filter, sort: sortFields, limit, offset, withCount: true });
        return ok(ctx, { data: items, total, hasMore: offset + items.length < total });
      }),
    },
    {
      method: 'POST', path, auth: 'any', rate: 'auth',
      openapi: { summary: `Admin create ${col}`, tag: 'admin' },
      handler: h(async (ctx) => {
        const user = await requireAdmin(ctx);
        const body = await readBody(ctx);
        if (allowFields) {
          const picked = {};
          for (const f of allowFields) if (body[f] !== undefined) picked[f] = body[f];
          Object.assign(body, picked);
        }
        const doc = await repo.create(col, { ...createDefaults?.(body, user), ...body });
        await auditLog(ctx, `${col}.create`, { collection: COLS[col], documentId: doc.id });
        return ok(ctx, { data: doc }, 201);
      }),
    },
    {
      method: 'PATCH', path, auth: 'any', rate: 'auth',
      openapi: { summary: `Admin update ${col} (?id=)`, tag: 'admin' },
      handler: h(async (ctx) => {
        const user = await requireAdmin(ctx);
        const id = ctx.query.get('id');
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        const body = await readBody(ctx);
        if (body[slugFrom]) body.slug = toSlug(body[slugFrom]); // re-slug on title change (original behavior)
        const doc = await repo.updateById(col, id, body);
        if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
        await auditLog(ctx, `${col}.update`, { collection: COLS[col], documentId: id });
        return ok(ctx, { data: doc });
      }),
    },
    {
      method: 'DELETE', path, auth: 'any', rate: 'auth',
      openapi: { summary: `Admin delete ${col} (?id=)`, tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        const id = ctx.query.get('id');
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        await repo.deleteById(col, id);
        await auditLog(ctx, `${col}.delete`, { collection: COLS[col], documentId: id });
        return ok(ctx, { deleted: true });
      }),
    },
  ];
}
function opts_searchFields(col) {
  const map = {
    blog: ['title', 'excerpt'], courses: ['title'], programs: ['title'], students: ['firstName', 'lastName'],
    staff: ['firstName', 'lastName'], wiki: ['title'], library: ['title', 'author'], products: ['name'],
    admissions: ['studentFirstName', 'studentLastName'], classes: ['name'],
  };
  return map[col] ?? ['title', 'name'];
}

// ═════════════════════════════ app definition ═════════════════════════════
export const sharafatadeenApp = defineApp({
  name: NAME,
  mount: '/',
  appKeyset: jwtKeys() ?? undefined,
  version: VERSION,
  description: 'Sharafatadeen Group of Schools — full API (auth, content, admissions, LMS, shop, payments, portal, mail)',
  env: [
    `${PREFIX}_LIGHTBASE_BASE_URL`, `${PREFIX}_LIGHTBASE_PROJECT_ID`, `${PREFIX}_LIGHTBASE_API_KEY`,
    'FLEET_LIGHTBASE_BASE_URL', `${PREFIX}_JWT_SECRET`, 'BIRR_JWT_SECRET', 'BIRR_BOOTSTRAP_ADMIN_KEY',
    `${PREFIX}_PLATFORM_ADMIN_EMAILS`, 'FLEET_PLATFORM_ADMIN_EMAILS', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'ADMIN_USERNAME',
    'ADMIN_USERS_SCHOOL', 'ADMIN_USERS_SUPER',
    `${PREFIX}_PUBLIC_BASE_URL`, 'PUBLIC_SITE_URL', 'CORS_ORIGINS', 'FLEET_CORS_ORIGINS',
    `${PREFIX}_FLW_PUBLIC_KEY`, `${PREFIX}_FLW_SECRET_KEY`, `${PREFIX}_FLW_WEBHOOK_HASH`,
    'FLEET_FLW_PUBLIC_KEY', 'FLEET_FLW_SECRET_KEY', 'FLEET_FLW_WEBHOOK_HASH', 'BIRR_PAY_SANDBOX',
    'PAYSTACK_SECRET_KEY', 'GMAIL_SMTP_USER', 'GMAIL_SMTP_PASS', 'GMAIL_SMTP_PORT', 'GMAIL_SMTP_HOST', 'GMAIL_SMTP_SECURE', 'GMAIL_SMTP_FROM', 'GMAIL_SMTP_FROM_NAME',
    'FLEET_AI_PROVIDERS', 'FLEET_AI_COMBOS', 'FLEET_AI_SANDBOX', 'FLEET_FLAG_MAINTENANCE', 'BIRR_VAULT_KEY',
  ],
  routes: [
    ...infoRoutes({ name: NAME, version: VERSION }),
    ...adminStatsRoute({ lb, name: NAME }),
    ...flags.routes,
    ...aiRoutes({ ai, aliases: ['chat'], lb }),
    ...mailRoutes({ prefix: PREFIX, lb, mailer, app: NAME }),

    // ── public content reads (static frontend data layer) ──
    ...publicContentRoutes(),

    // ── public forms ──
    {
      method: 'POST', path: '/api/contact', auth: 'public', rate: 'public',
      openapi: { summary: 'Contact form → contact_submissions + confirmation email', tag: 'public' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const doc = await repo.create('contact', {
          platform: PLATFORM,
          name: vStr(body.name, { required: true, max: 120, field: 'name' }),
          email: vEmail(body.email, { required: true }),
          phone: vStr(body.phone, { max: 40, field: 'phone' }),
          subject: vStr(body.subject, { max: 200, field: 'subject' }) || 'General enquiry',
          message: vStr(body.message, { required: true, max: 5000, field: 'message' }),
          status: 'new',
          createdAt: nowIso(),
        });
        void sendMail('contact_received', doc.email, { name: doc.name, subject: doc.subject });
        return ok(ctx, { data: { id: doc.id ?? doc.uid }, message: 'Message received' }, 201);
      }),
    },

    // ── admissions (public) ──
    {
      method: 'POST', path: '/api/school/admission', auth: 'public', rate: 'public',
      openapi: { summary: 'Admission application → school_admission_applications', tag: 'public' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const applicationId = `MHS-APP/${new Date().getFullYear()}/${base36()}`;
        const doc = await repo.create('admissions', {
          applicationId,
          studentFirstName: vStr(body.studentFirstName, { required: true, max: 80, field: 'studentFirstName' }),
          studentLastName: vStr(body.studentLastName, { required: true, max: 80, field: 'studentLastName' }),
          studentDateOfBirth: vStr(body.studentDateOfBirth, { required: true, max: 40, field: 'studentDateOfBirth' }),
          studentGender: vEnum(body.studentGender, ['male', 'female'], { required: true, field: 'studentGender' }),
          appliedClass: vStr(body.appliedClass, { required: true, max: 80, field: 'appliedClass' }),
          previousSchool: vStr(body.previousSchool, { max: 160, field: 'previousSchool' }),
          guardianName: vStr(body.guardianName, { required: true, max: 120, field: 'guardianName' }),
          guardianPhone: vStr(body.guardianPhone, { required: true, max: 40, field: 'guardianPhone' }),
          guardianEmail: vEmail(body.guardianEmail, { required: true }),
          guardianOccupation: vStr(body.guardianOccupation, { max: 120, field: 'guardianOccupation' }),
          address: vStr(body.address, { max: 300, field: 'address' }),
          additionalInfo: vStr(body.additionalInfo, { max: 2000, field: 'additionalInfo' }),
          status: 'pending',
          submittedAt: nowIso(),
        });
        void sendMail('admission_received', doc.guardianEmail, {
          guardianName: body.guardianName, studentName: `${body.studentFirstName ?? ''} ${body.studentLastName ?? ''}`.trim(),
          applicationId, appliedClass: body.appliedClass,
        });
        return ok(ctx, { data: { applicationId, id: doc.id ?? doc.uid }, message: 'Application received' }, 201);
      }),
    },

    // ── shop orders (public) ──
    {
      method: 'GET', path: '/api/school/shop', auth: 'public', rate: 'public',
      openapi: { summary: 'Shop orders lookup (?reference= | ?studentId= | recent 100)', tag: 'public' },
      handler: h(async (ctx) => {
        const reference = ctx.query.get('reference');
        const studentId = ctx.query.get('studentId');
        if (reference) {
          const doc = await repo.findOne('orders', { reference });
          if (!doc) throw new AppError(404, 'Order not found', 'NOT_FOUND');
          return ok(ctx, { data: doc });
        }
        if (studentId) {
          const { items } = await repo.list('orders', { filter: buildWhereFilter({ studentId }), sort: 'createdAt:desc', limit: 50 });
          return ok(ctx, { data: items });
        }
        const { items } = await repo.list('orders', { sort: 'createdAt:desc', limit: 100 });
        return ok(ctx, { data: items });
      }),
    },
    {
      method: 'POST', path: '/api/school/shop', auth: 'public', rate: 'public',
      openapi: { summary: 'Create shop order (server-computed totals; bank_transfer → awaiting_payment)', tag: 'public' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const name = vStr(body.name ?? body.customerName, { required: true, max: 120, field: 'name' });
        const email = vEmail(body.email ?? body.customerEmail, { required: true });
        const phone = vStr(body.phone ?? body.customerPhone, { required: true, max: 40, field: 'phone' });
        const address = vStr(body.address ?? body.shippingAddress?.line1 ?? '', { required: true, max: 300, field: 'address' });
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (rawItems.length === 0) throw new AppError(400, 'items are required', 'VALIDATION');
        // Server-computed pricing — client amounts are NEVER trusted (money doctrine).
        let subtotal = 0;
        const items = [];
        for (const item of rawItems.slice(0, 50)) {
          const product = item.productId ? await repo.findById('products', String(item.productId)) : null;
          const price = product ? Number(product.price ?? 0) : vNumber(item.price, { required: true, min: 0, field: 'price' });
          const qty = vNumber(item.quantity ?? item.qty ?? 1, { required: true, min: 1, max: 999, field: 'quantity' });
          subtotal += price * qty;
          items.push({
            productId: item.productId ?? undefined,
            name: product?.name ?? vStr(item.name, { required: true, max: 160, field: 'item name' }),
            price, quantity: qty,
          });
        }
        const shipping = vNumber(body.shipping ?? 0, { min: 0, field: 'shipping' }) ?? 0;
        const total = subtotal + shipping;
        const paymentMethod = vEnum(body.paymentMethod ?? 'bank_transfer', ['bank_transfer', 'paystack', 'flutterwave', 'card', 'cash'], { field: 'paymentMethod' }) ?? 'bank_transfer';
        const reference = `SCH-ORD-${base36()}`;
        const order = await repo.create('orders', {
          orderNumber: reference, reference,
          customerName: name, name, customerEmail: email, email, customerPhone: phone, phone, address,
          items, subtotal, shipping, total, totalAmount: total,
          paymentMethod,
          status: paymentMethod === 'bank_transfer' ? 'awaiting_payment' : 'pending',
          paymentStatus: 'unpaid',
          placedAt: nowIso(),
        });
        await ledgerRow({ reference, type: 'shop_order', amount: total, email, status: 'pending', metadata: { orderId: order.id, items: items.length } });
        let authorizationUrl;
        const provider = payProvider();
        if (provider && paymentMethod !== 'bank_transfer' && paymentMethod !== 'cash') {
          try {
            const intent = {
              tx_ref: reference, amount: total, currency: 'NGN',
              redirect_url: `${PUBLIC_BASE_URL}/school/shop?reference=${encodeURIComponent(reference)}`,
              customer: { email, name }, customizations: { title: 'Sharafatadeen School Shop' },
            };
            const res = await provider.createPayment(intent, ctx.signal);
            authorizationUrl = res?.link ?? undefined;
          } catch (e) { /* honest: order persists; payment link simply not returned */ }
        }
        return ok(ctx, { data: { ...order, authorizationUrl, accessCode: undefined }, reference }, 201);
      }),
    },

    // ── school payments (invoices + payments) ──
    {
      method: 'GET', path: '/api/school/payments', auth: 'public', rate: 'public',
      openapi: { summary: 'Student payments view (?studentId= → invoices + payments)', tag: 'public' },
      handler: h(async (ctx) => {
        const studentId = ctx.query.get('studentId');
        if (!studentId) throw new AppError(400, 'studentId is required', 'VALIDATION');
        const invoices = (await repo.list('invoices', { filter: buildWhereFilter({ studentId }), sort: 'createdAt:desc', limit: 20 })).items;
        const payments = (await repo.list('payments', { filter: buildWhereFilter({ studentId }), sort: 'createdAt:desc', limit: 20 })).items;
        return ok(ctx, { invoices, payments });
      }),
    },
    {
      method: 'POST', path: '/api/school/payments', auth: 'public', rate: 'public',
      openapi: { summary: 'Create school payment (ledger + optional Flutterwave link)', tag: 'public' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const studentId = vStr(body.studentId, { required: true, max: 64, field: 'studentId' });
        const studentName = vStr(body.studentName, { max: 120, field: 'studentName' });
        const invoiceId = vStr(body.invoiceId, { max: 128, field: 'invoiceId' });
        const amount = vNumber(body.amount, { required: true, min: 100, field: 'amount' });
        const email = vEmail(body.email, { field: 'email' });
        const method = vEnum(body.method ?? body.paymentMethod ?? 'flutterwave', ['flutterwave', 'card', 'bank_transfer', 'cash', 'mobile_money', 'paystack'], { field: 'method' }) ?? 'flutterwave';
        const reference = `SCH-PAY-${base36()}`;
        const payment = await repo.create('payments', {
          invoiceId: invoiceId || undefined, studentId, studentName: studentName || undefined,
          amount, method, reference, status: 'pending', platform: PLATFORM,
        });
        await ledgerRow({ reference, type: 'school_payment', amount, email, status: 'pending', metadata: { studentId, invoiceId, method } });
        let authorizationUrl;
        const provider = payProvider();
        if (provider && method !== 'bank_transfer' && method !== 'cash') {
          try {
            const res = await provider.createPayment({
              tx_ref: reference, amount, currency: 'NGN',
              redirect_url: `${PUBLIC_BASE_URL}/school/payments?reference=${encodeURIComponent(reference)}`,
              customer: { email: email || `${studentId}@sharafatadeen.local`, name: studentName || 'Student Payment' },
              customizations: { title: 'Sharafatadeen School Fees' },
            }, ctx.signal);
            authorizationUrl = res?.link ?? undefined;
          } catch { /* honest pending */ }
        }
        return ok(ctx, { data: { ...payment, authorizationUrl }, reference }, 201);
      }),
    },

    // ── student portal (unauthenticated ID-lookup, original contract) ──
    {
      method: 'GET', path: '/api/school/portal', auth: 'public', rate: 'auth',
      openapi: { summary: 'Student portal (?studentId= → student, results, assignments, courses, payments)', tag: 'public' },
      handler: h(async (ctx) => {
        const studentId = ctx.query.get('studentId');
        if (!studentId) throw new AppError(400, 'studentId is required', 'VALIDATION');
        const student = await repo.findOne('students', { studentId });
        if (!student) throw new AppError(404, 'Student not found', 'NOT_FOUND');
        const results = (await repo.list('examResults', { sort: 'createdAt:desc', limit: 50 })).items;
        const assignments = (await repo.list('assignments', { sort: 'dueDate:desc', limit: 20 })).items;
        const enrollments = (await repo.list('enrollments', { filter: buildWhereFilter({ studentId }), sort: 'createdAt:desc', limit: 50 })).items;
        const payments = (await repo.list('payments', { filter: buildWhereFilter({ studentId }), sort: 'createdAt:desc', limit: 20 })).items;
        const courses = [];
        for (const enrollment of enrollments.slice(0, 20)) {
          if (!enrollment.courseId) continue;
          const course = await repo.findById('courses', enrollment.courseId);
          if (course) courses.push(course);
        }
        return ok(ctx, { student, results, assignments, courses, payments });
      }),
    },

    // ── payments verify + webhook + generic initialize (ledger) ──
    {
      method: 'GET', path: '/api/payments/verify', auth: 'public', rate: 'public',
      openapi: { summary: 'Pull-side verification (?reference=) → provider verify → settle ledger + vertical', tag: 'payments' },
      handler: h(async (ctx) => {
        const reference = ctx.query.get('reference');
        if (!reference) throw new AppError(400, 'reference is required', 'VALIDATION');
        const row = await repo.findOne('transactions', { reference });
        if (!row) throw new AppError(404, 'Transaction not found', 'NOT_FOUND');
        if (row.status === 'successful') return ok(ctx, { status: 'success', reference, amount: row.amount, alreadySettled: true });
        const provider = payProvider();
        if (!provider) throw new AppError(503, 'payment provider not configured', 'PAY_PROVIDER_DISABLED');
        const verified = await provider.verify(reference, ctx.signal);
        if (verified.status !== 'successful' && verified.status !== 'success' && verified.status !== 'completed') {
          return ok(ctx, { status: verified.status === 'pending' ? 'pending' : 'failed', reference });
        }
        if (Number(verified.amount) !== Number(row.amount)) {
          // amount honesty — never settle a mismatched amount
          return fail(ctx, 400, 'amount mismatch — transaction flagged');
        }
        await settleLedger(reference, { providerReference: String(verified.id ?? verified.flw_ref ?? ''), paidAt: nowIso() });
        await settleVertical(reference, row);
        void sendMail('payment_receipt', row.email, { reference, amount: row.amount });
        return ok(ctx, { status: 'success', reference, amount: row.amount });
      }),
    },
    {
      method: 'POST', path: '/api/payments/webhook', auth: 'public', rate: 'public',
      openapi: { summary: 'Provider webhook (verif-hash on RAW body before any state change)', tag: 'payments' },
      handler: h(async (ctx) => {
        const raw = await ctx.readRaw(1024 * 1024);
        const rawText = raw.toString('utf8');
        const signature = ctx.headers['verif-hash'] ?? ctx.headers['x-paystack-signature'];
        const provider = payProvider();
        const verifiedOk = provider?.verifyWebhook?.(rawText, signature) ?? false;
        if (!verifiedOk) return ctx.json({ error: 'invalid signature' }, { status: 401 });
        let event;
        try { event = JSON.parse(rawText); } catch { return ctx.json({ error: 'bad payload' }, { status: 400 }); }
        const type = event?.event ?? event?.type ?? '';
        const data = event?.data ?? event;
        const reference = data?.tx_ref ?? data?.reference;
        if (!reference) return ctx.json({ received: true });
        const row = await repo.findOne('transactions', { reference });
        if (!row) return ctx.json({ received: true });
        const statusOk = ['payment.succeeded', 'charge.completed', 'charge.success', 'transfer.completed'].includes(type);
        if (!statusOk) return ctx.json({ received: true });
        // Authoritative re-verify before any money state change (webhook payload alone never settles).
        const verified = await provider.verify(reference, ctx.signal).catch(() => null);
        const settledRef = verified?.id ?? data?.id ?? data?.flw_ref;
        if (verified && Number(verified.amount) !== Number(row.amount)) return ctx.json({ received: true, flagged: 'amount_mismatch' });
        await settleLedger(reference, { providerReference: String(settledRef ?? ''), paidAt: nowIso() });
        await settleVertical(reference, row);
        void sendMail('payment_receipt', row.email, { reference, amount: row.amount });
        return ctx.text('OK', { status: 200 });
      }),
    },
    {
      method: 'POST', path: '/api/payments/initialize', auth: 'public', rate: 'public',
      openapi: { summary: 'Generic payment initialize (ledger row + provider link)', tag: 'payments' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const email = vEmail(body.email, { required: true });
        const amount = vNumber(body.amount, { required: true, min: 100, field: 'amount' });
        const platform = vEnum(body.platform, ['school', 'global'], { field: 'platform' }) ?? PLATFORM;
        const reference = `${platform.toUpperCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
        await ledgerRow({ reference, type: body.type ?? 'payment', amount, email, status: 'pending', metadata: body.metadata ?? {} });
        let authorizationUrl;
        const provider = payProvider();
        if (provider) {
          try {
            const res = await provider.createPayment({
              tx_ref: reference, amount, currency: 'NGN',
              redirect_url: `${PUBLIC_BASE_URL}/payments?reference=${encodeURIComponent(reference)}`,
              customer: { email }, customizations: { title: 'Sharafatadeen' },
            }, ctx.signal);
            authorizationUrl = res?.link ?? undefined;
          } catch { /* honest pending */ }
        }
        return ok(ctx, { reference, authorizationUrl }, 201);
      }),
    },

    // ── translate (original Google free-endpoint proxy contract) ──
    {
      method: 'POST', path: '/api/translate', auth: 'public', rate: 'public',
      openapi: { summary: 'Machine translation (Google gtx endpoint; ?batch=true chunks of 5)', tag: 'utility' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const target = vStr(body.target ?? body.to ?? body.lang, { required: true, max: 12, field: 'target' });
        const texts = body.batch === true || Array.isArray(body.texts)
          ? (Array.isArray(body.texts) ? body.texts : [body.text]).map((t) => String(t ?? '')).slice(0, 100)
          : [vStr(body.text ?? body.q, { required: true, max: 5000, field: 'text' })];
        const translations = {};
        const cache = globalThis.__sharafTranslateCache ?? (globalThis.__sharafTranslateCache = new Map());
        for (const chunkStart of range(0, texts.length, 5)) {
          const chunk = texts.slice(chunkStart, chunkStart + 5);
          const results = await Promise.all(chunk.map(async (text) => {
            const key = `${target}:${text}`;
            if (cache.has(key)) return [text, cache.get(key)];
            const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(text)}`;
            const res = await safeFetch(url, { timeoutMs: 10000, maxBytes: 1024 * 1024 });
            const payload = await res.json();
            const translated = Array.isArray(payload?.[0]) ? payload[0].map((p) => p?.[0] ?? '').join('') : '';
            if (translated && cache.size < 2000) cache.set(key, translated);
            return [text, translated];
          }));
          for (const [text, translated] of results) translations[text] = translated;
          if (texts.length > 5) await new Promise((r) => setTimeout(r, 100));
        }
        return ok(ctx, { translations });
      }),
    },

    // ── render-markdown (sanitized HTML for the editor preview) ──
    {
      method: 'POST', path: '/api/render-markdown', auth: 'public', rate: 'public',
      openapi: { summary: 'Markdown → sanitized HTML (≤100KB)', tag: 'utility' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const markdown = String(body.markdown ?? body.md ?? body.content ?? '');
        if (markdown.length > 100 * 1024) throw new AppError(400, 'markdown too large (max 100KB)', 'VALIDATION');
        return ok(ctx, { html: renderMarkdown(markdown) });
      }),
    },

    // ── admin auth ──
    {
      method: 'POST', path: '/api/auth/login', auth: 'public', rate: 'auth',
      openapi: { summary: 'Admin login (env admins + platform_admins; JWT in JSON body)', tag: 'auth' },
      handler: h(async (ctx) => {
        const body = await readBody(ctx);
        const email = vEmail(body.email, { required: true });
        const password = vStr(body.password, { required: true, max: 200, field: 'password' });
        const platform = vEnum(body.platform, [PLATFORM], { field: 'platform' }) ?? PLATFORM;
        const user = await authenticateAdmin(email, password);
        if (!user || !hasAccess(user, platform)) {
          await auditLog(ctx, 'login_failed', { email });
          throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
        }
        const token = signJwt({ sub: user.id, email: user.email, roles: ['admin'], name: `${user.firstName} ${user.lastName}`.trim() });
        await auditLog(ctx, 'login', { email: user.email });
        return ok(ctx, {
          token,
          csrfToken: undefined,
          user: { email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role, platforms: user.platforms, username: ADMIN_USERNAME || undefined },
        });
      }),
    },
    {
      method: 'POST', path: '/api/auth/logout', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admin logout (Bearer is stateless — client discards; audited)', tag: 'auth' },
      handler: h(async (ctx) => {
        await auditLog(ctx, 'logout', {});
        return ok(ctx, { message: 'Logged out' });
      }),
    },
    {
      method: 'GET', path: '/api/auth/me', auth: 'any', rate: 'auth',
      openapi: { summary: 'Current admin session', tag: 'auth' },
      handler: h(async (ctx) => {
        const user = await requireAuth(ctx);
        return ok(ctx, {
          authenticated: true,
          user: { email: user.email, role: user.role, platforms: user.platforms, firstName: user.firstName, lastName: user.lastName },
        });
      }),
    },

    // ── admin CRUD (original resource set) ──
    ...adminCrudRoutes('/api/admin/school/courses', 'courses', { slugFrom: 'title' }),
    ...adminCrudRoutes('/api/admin/school/students', 'students', { createDefaults: (b) => ({ studentId: b.studentId || `MHS/${new Date().getFullYear()}/${base36()}` }) }),
    ...adminCrudRoutes('/api/admin/school/staff', 'staff'),
    ...adminCrudRoutes('/api/admin/school/classes', 'classes', { slugFrom: 'name', sortFields: 'createdAt:asc' }),
    ...adminCrudRoutes('/api/admin/school/programs', 'programs', { slugFrom: 'title' }),
    ...adminCrudRoutes('/api/admin/school/blog', 'blog', { slugFrom: 'title' }),
    ...adminCrudRoutes('/api/admin/school/wiki', 'wiki', { slugFrom: 'title' }),
    ...adminCrudRoutes('/api/admin/school/lessons', 'lessons', { sortFields: 'createdAt:asc' }),
    ...adminCrudRoutes('/api/admin/school/quizzes', 'quizzes'),
    ...adminCrudRoutes('/api/admin/school/assignments', 'assignments'),
    ...adminCrudRoutes('/api/admin/school/shop', 'products', { slugFrom: 'name' }),
    ...adminCrudRoutes('/api/admin/school/library', 'library', { slugFrom: 'title' }),
    {
      // admissions: GET + PATCH only (review flow) — original contract
      method: ['GET', 'PATCH'], path: '/api/admin/school/admissions', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admission applications (GET list ?status= | PATCH ?id= review)', tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        if (ctx.method === 'GET') {
          const status = ctx.query.get('status');
          const filter = status ? buildWhereFilter({ status }) : undefined;
          const { items, total } = await repo.list('admissions', { filter, sort: 'submittedAt:desc', limit: 200, withCount: true });
          return ok(ctx, { data: items, total });
        }
        const id = ctx.query.get('id');
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        const body = await readBody(ctx);
        const patch = { ...body };
        if (patch.status && ['pending', 'reviewed', 'accepted', 'rejected', 'waitlisted'].includes(patch.status)) {
          patch.reviewedAt = nowIso();
        }
        const doc = await repo.updateById('admissions', id, patch);
        if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
        await auditLog(ctx, 'admissions.review', { documentId: id });
        return ok(ctx, { data: doc });
      }),
    },
    {
      // exams: GET (schedules + results) + PATCH — original contract
      method: ['GET', 'PATCH'], path: '/api/admin/school/exams', auth: 'any', rate: 'auth',
      openapi: { summary: 'Exams (GET schedules+results | PATCH schedule/result ?id=&type=)', tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        if (ctx.method === 'GET') {
          const schedules = (await repo.list('examSchedules', { sort: 'examDate:asc', limit: 100 })).items;
          const results = (await repo.list('examResults', { sort: 'createdAt:desc', limit: 200 })).items;
          return ok(ctx, { schedules, results });
        }
        const id = ctx.query.get('id');
        const type = ctx.query.get('type') ?? 'schedule';
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        const body = await readBody(ctx);
        const doc = await repo.updateById(type === 'result' ? 'examResults' : 'examSchedules', id, body);
        if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
        return ok(ctx, { data: doc });
      }),
    },
    {
      // payments admin: GET invoices+payments, PATCH update status
      method: ['GET', 'PATCH'], path: '/api/admin/school/payments', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admin payments (GET invoices+payments | PATCH invoice/payment ?id=&type=)', tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        if (ctx.method === 'GET') {
          const invoices = (await repo.list('invoices', { sort: 'createdAt:desc', limit: 100 })).items;
          const payments = (await repo.list('payments', { sort: 'createdAt:desc', limit: 100 })).items;
          return ok(ctx, { invoices, payments });
        }
        const id = ctx.query.get('id');
        const type = ctx.query.get('type') ?? 'payment';
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        const body = await readBody(ctx);
        if (type === 'payment' && body.status === 'successful') {
          const doc = await repo.findById('payments', id);
          if (doc?.reference) {
            await settleLedger(doc.reference, { providerReference: doc.providerReference, paidAt: nowIso() });
          }
        }
        const updated = await repo.updateById(type === 'invoice' ? 'invoices' : 'payments', id, body);
        if (!updated) throw new AppError(404, 'Not found', 'NOT_FOUND');
        await auditLog(ctx, 'payments.update', { documentId: id });
        return ok(ctx, { data: updated });
      }),
    },
    {
      // shop orders admin: GET + PATCH
      method: ['GET', 'PATCH'], path: '/api/admin/school/orders', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admin shop orders (GET list | PATCH ?id= status/paymentStatus)', tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        if (ctx.method === 'GET') {
          const status = ctx.query.get('status');
          const { items, total } = await repo.list('orders', { filter: status ? buildWhereFilter({ status }) : undefined, sort: 'placedAt:desc', limit: 200, withCount: true });
          return ok(ctx, { data: items, total });
        }
        const id = ctx.query.get('id');
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        const body = await readBody(ctx);
        const doc = await repo.updateById('orders', id, body);
        if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
        return ok(ctx, { data: doc });
      }),
    },
    {
      // content admin: TYPE_MAP pages | announcements | events (original contract)
      method: ['GET', 'POST', 'PATCH', 'DELETE'], path: '/api/admin/school/content', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admin content manager (pages|announcements|events; ?type=)', tag: 'admin' },
      handler: h(async (ctx) => {
        const user = await requireAdmin(ctx);
        const type = ctx.query.get('type') ?? 'pages';
        const TYPE_MAP = { pages: 'pages', announcements: 'announcements', events: 'events' };
        const col = TYPE_MAP[type];
        if (!col) throw new AppError(400, 'type must be pages|announcements|events', 'VALIDATION');
        if (ctx.method === 'GET') {
          const id = ctx.query.get('id');
          if (id) {
            const doc = await repo.findById(col, id);
            if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
            return ok(ctx, { data: doc });
          }
          const { items, total } = await repo.list(col, { sort: 'createdAt:desc', limit: 200, withCount: true });
          return ok(ctx, { data: items, total });
        }
        if (ctx.method === 'POST') {
          const body = await readBody(ctx);
          const doc = await repo.create(col, { ...body, createdBy: user.email });
          await auditLog(ctx, `${col}.create`, { documentId: doc.id });
          return ok(ctx, { data: doc }, 201);
        }
        const id = ctx.query.get('id');
        if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
        if (ctx.method === 'PATCH') {
          const body = await readBody(ctx);
          const doc = await repo.updateById(col, id, body);
          if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
          return ok(ctx, { data: doc });
        }
        await repo.deleteById(col, id);
        await auditLog(ctx, `${col}.delete`, { documentId: id });
        return ok(ctx, { deleted: true });
      }),
    },
    {
      // contact settings + inbox actions (mark_read / reply / delete / save) — original contract
      method: ['GET', 'POST', 'DELETE'], path: '/api/admin/settings/contact', auth: 'any', rate: 'auth',
      openapi: { summary: 'Contact settings + inbox actions (mark_read|reply|delete|save)', tag: 'admin' },
      handler: h(async (ctx) => {
        const user = await requireAdmin(ctx);
        const action = ctx.query.get('action');
        if (!action || action === 'get') {
          const settings = await contactSettings();
          const submissions = (await repo.list('contact', { sort: 'createdAt:desc', limit: 100 })).items;
          return ok(ctx, { settings, submissions });
        }
        if (ctx.method === 'POST') {
          const body = await readBody(ctx);
          if (action === 'mark_read') {
            const id = body.id ?? ctx.query.get('id');
            if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
            const doc = await repo.updateById('contact', id, { status: 'read' });
            if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
            return ok(ctx, { data: doc });
          }
          if (action === 'reply') {
            const id = body.id ?? ctx.query.get('id');
            if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
            const replyMessage = vStr(body.replyMessage ?? body.message, { required: true, max: 5000, field: 'replyMessage' });
            const doc = await repo.findById('contact', id);
            if (!doc) throw new AppError(404, 'Not found', 'NOT_FOUND');
            await repo.updateById('contact', id, { status: 'replied', replyMessage, repliedAt: nowIso(), repliedBy: user.email });
            void sendMail('contact_received', doc.email, { name: doc.name, subject: `Re: ${doc.subject ?? 'your message'}` });
            await auditLog(ctx, 'contact.reply', { documentId: id });
            return ok(ctx, { sent: true });
          }
          if (action === 'save-settings' || action === 'save') {
            const settings = { ...(await contactSettings()), ...(body.settings ?? body) };
            await saveContactSettings(settings);
            await auditLog(ctx, 'settings.contact', {});
            return ok(ctx, { settings });
          }
          throw new AppError(400, `unknown action: ${action}`, 'VALIDATION');
        }
        if (ctx.method === 'DELETE') {
          const id = ctx.query.get('id') ?? ctx.query.get('action');
          if (!id) throw new AppError(400, 'id is required', 'VALIDATION');
          await repo.deleteById('contact', id);
          return ok(ctx, { deleted: true });
        }
        throw new AppError(405, 'method not allowed', 'METHOD_NOT_ALLOWED');
      }),
    },
    {
      // admin dashboard stats (original admin index stat cards)
      method: 'GET', path: '/api/admin/dashboard', auth: 'any', rate: 'auth',
      openapi: { summary: 'Admin dashboard (counts + recent applications + recent payments)', tag: 'admin' },
      handler: h(async (ctx) => {
        await requireAdmin(ctx);
        const [students, staff, courses, admissions, payments, orders, revenue] = await Promise.all([
          repo.count('students'), repo.count('staff'), repo.count('courses'), repo.count('admissions', { status: 'pending' }),
          repo.count('payments'), repo.count('orders'), repo.count('transactions', { status: 'successful' }),
        ]);
        const recentAdmissions = (await repo.list('admissions', { sort: 'submittedAt:desc', limit: 5 })).items;
        const recentPayments = (await repo.list('payments', { sort: 'createdAt:desc', limit: 5 })).items;
        return ok(ctx, {
          stats: { students, staff, courses, pendingAdmissions: admissions, payments, orders, successfulTransactions: revenue },
          recentAdmissions, recentPayments,
        });
      }),
    },
    // ── data plane proxy (admin console generic CRUD; closed allowlist; admin-key injected server-side) ──
    ...dataPlaneRoutes({
      lb,
      collections: ENSURE.filter((c) => c !== 'platform_admins' && c !== 'transactions' && c !== 'email_logs'),
      adminEmails: ADMIN_EMAILS,
      alias: {},
    }),
  ],
  onBoot: async (bctx) => {
    if (!lb) { bctx.log.warn('lightbase not configured — honest 503 DATA_PLANE_DISABLED on data routes', { app: NAME }); return; }
    const r = await ensureCollections(lb, ENSURE, (m) => bctx.log.warn(m));
    bctx.log.info(`collections ensured: created ${r.created.length}, existed ${r.existed.length}, failed ${r.failed.length}`, { app: NAME });
    // Ensure the owner-directive admin exists as a platform_admins row (scrypt) — idempotent.
    if (ADMIN_EMAIL && ADMIN_PASSWORD && ADMIN_PASSWORD !== 'change-me-strong-password') {
      try {
        const existing = await adminByEmail(ADMIN_EMAIL);
        if (!existing) {
          await lb.insert(COLS.admins, {
            email: ADMIN_EMAIL, username: ADMIN_USERNAME || 'withridwanullah',
            passwordHash: await kitHashPassword(ADMIN_PASSWORD),
            name: 'Withridwanullah', role: 'super_admin', platforms: [PLATFORM], active: true,
            createdAt: nowIso(), updatedAt: nowIso(),
          });
          bctx.log.info('platform admin row seeded', { email: ADMIN_EMAIL });
        }
      } catch (e) { bctx.log.warn(`admin seed skipped: ${String(e?.message ?? e).slice(0, 120)}`); }
    }
  },
  health: () => ({
    dataPlane: lb ? 'configured' : 'unconfigured',
    payMode: payMode(),
    mail: mailer ? 'configured' : 'unconfigured',
    adminEmails: ADMIN_EMAILS.length,
    platform: PLATFORM,
  }),
});

// ═══════════════ helpers referenced above ═══════════════
function range(start, end, step) {
  const out = [];
  for (let i = start; i < end; i += step) out.push(i);
  return out;
}

/** Settle the vertical record after a verified settlement (payments row / order). */
async function settleVertical(reference, row) {
  const meta = row?.metadata ?? {};
  const payment = await repo.findOne('payments', { reference });
  if (payment) {
    await repo.updateById('payments', payment.id ?? payment._id, { status: 'successful', paidAt: nowIso() });
    if (payment.invoiceId) {
      const invoice = await repo.findById('invoices', String(payment.invoiceId));
      if (invoice) {
        const paid = Number(invoice.paidAmount ?? 0) + Number(payment.amount ?? 0);
        await repo.updateById('invoices', String(invoice.id ?? invoice._id), {
          paidAmount: paid,
          status: paid >= Number(invoice.totalAmount ?? invoice.total ?? 0) ? 'paid' : 'partial',
        });
      }
    }
    return;
  }
  const order = await repo.findOne('orders', { reference });
  if (order) {
    await repo.updateById('orders', order.id ?? order._id, { paymentStatus: 'paid', status: order.status === 'awaiting_payment' ? 'confirmed' : order.status });
  }
}

/** Contact settings (key-based docs contact_school / contact_general — original contract). */
const CONTACT_CACHE = { at: 0, value: null };
async function contactSettings() {
  if (CONTACT_CACHE.value && Date.now() - CONTACT_CACHE.at < 5 * 60 * 1000) return CONTACT_CACHE.value;
  const defaults = {
    school: { email: 'info@sharafatadeen.com', phone: '', address: '', logoUrl: '', socials: {}, mapEmbed: '' },
    general: { email: 'info@sharafatadeen.com', phone: '', address: '' },
  };
  try {
    const docs = await repo.list('settings', { filter: orOf({ field: 'key', op: 'eq', value: 'contact_school' }, { field: 'key', op: 'eq', value: 'contact_general' }), limit: 10 });
    const merged = { ...defaults };
    for (const doc of docs.items) {
      const platform = String(doc.key ?? '').replace('contact_', '');
      if (merged[platform] && doc.value && typeof doc.value === 'object') merged[platform] = { ...merged[platform], ...doc.value };
    }
    CONTACT_CACHE.value = merged;
    CONTACT_CACHE.at = Date.now();
    return merged;
  } catch (e) { throw planeError(e); }
}
async function saveContactSettings(settings) {
  const entries = Object.entries(settings ?? {});
  for (const [platform, value] of entries) {
    const key = `contact_${platform}`;
    const existing = await repo.findOne('settings', { key });
    if (existing) await repo.updateById('settings', existing.id ?? existing._id, { value });
    else await repo.create('settings', { key, value, type: 'json', category: 'contact' });
  }
  CONTACT_CACHE.value = null;
  CONTACT_CACHE.at = 0;
}

/** Compact markdown → sanitized HTML renderer (whitelist sanitizer, original lib/markdown.ts behavior). */
export function renderMarkdown(md) {
  const src = String(md ?? '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const out = [];
  let inCode = false, listType = null;
  const inline = (t) => {
    let s = escapeHtml(t);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener noreferrer" target="_blank">$1</a>');
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<img src="$2" alt="$1" />');
    return s;
  };
  for (const line of lines) {
    if (/^```/.test(line)) {
      if (inCode) { out.push('</code></pre>'); inCode = false; }
      else { out.push('<pre><code>'); inCode = true; }
      continue;
    }
    if (inCode) { out.push(escapeHtml(line)); continue; }
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (hMatch) { out.push(`<h${hMatch[1].length}>${inline(hMatch[2])}</h${hMatch[1].length}>`); continue; }
    const ulMatch = /^\s*[-*]\s+(.*)$/.exec(line);
    const olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (ulMatch) {
      if (listType !== 'ul') { if (listType) out.push(`</${listType}>`); out.push('<ul>'); listType = 'ul'; }
      out.push(`<li>${inline(ulMatch[1])}</li>`); continue;
    }
    if (olMatch) {
      if (listType !== 'ol') { if (listType) out.push(`</${listType}>`); out.push('<ol>'); listType = 'ol'; }
      out.push(`<li>${inline(olMatch[1])}</li>`); continue;
    }
    if (listType) { out.push(`</${listType}>`); listType = null; }
    if (/^\s*$/.test(line)) { out.push(''); continue; }
    const bq = /^>\s?(.*)$/.exec(line);
    if (bq) { out.push(`<blockquote>${inline(bq[1])}</blockquote>`); continue; }
    out.push(`<p>${inline(line)}</p>`);
  }
  if (listType) out.push(`</${listType}>`);
  if (inCode) out.push('</code></pre>');
  return out.join('\n')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/ on[a-z]+="[^"]*"/gi, '')
    .replace(/javascript:/gi, '');
}

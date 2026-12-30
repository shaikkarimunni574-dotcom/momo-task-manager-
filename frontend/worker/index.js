/**
 * MOMO Task & Follow-up Manager — Cloudflare Worker API + D1 (SQLite)
 * Zero external dependencies. Serves /api/* and delegates everything else to static ASSETS.
 */

const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata UTC+05:30 (no DST)
const PBKDF2_ITERATIONS = 100000;
const JWT_EXP_SECONDS = 60 * 60 * 24 * 7; // 7 days

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS user (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'employee',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS client (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_name TEXT NOT NULL,
    contact_name TEXT,
    phone TEXT,
    whatsapp_number TEXT,
    email TEXT,
    category TEXT,
    city TEXT,
    service TEXT,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    notes TEXT,
    assigned_to INTEGER REFERENCES user(id),
    created_by INTEGER REFERENCES user(id),
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS call_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES client(id),
    user_id INTEGER NOT NULL REFERENCES user(id),
    call_time TEXT NOT NULL,
    outcome TEXT,
    notes TEXT,
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    next_action TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS task (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    user_id INTEGER NOT NULL REFERENCES user(id),
    created_by INTEGER NOT NULL REFERENCES user(id),
    client_id INTEGER REFERENCES client(id),
    due_at TEXT,
    priority TEXT NOT NULL DEFAULT 'medium',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS followup (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES client(id),
    assigned_to INTEGER NOT NULL REFERENCES user(id),
    title TEXT NOT NULL DEFAULT 'Client follow-up',
    scheduled_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    notes TEXT,
    reminded_15 INTEGER NOT NULL DEFAULT 0,
    reminded_now INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS notification (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES user(id),
    followup_id INTEGER,
    channel TEXT,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    sent_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS push_subscription (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES user(id),
    endpoint TEXT NOT NULL UNIQUE,
    subscription_json TEXT NOT NULL
  )`,
];

let schemaReady = false;

// =========================================================
// HTTP & JSON HELPERS
// =========================================================

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowedRaw = (env.CORS_ORIGINS || '').trim();

  if (!allowedRaw) {
    return {
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };
  }

  const allowed = allowedRaw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const allowOrigin = allowed.includes('*')
    ? '*'
    : allowed.includes(origin)
      ? origin
      : '';

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

function jsonResponse(data, status = 200, request = null, env = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...(request ? corsHeaders(request, env) : {}),
  };
  return new Response(JSON.stringify(data), { status, headers });
}

async function readJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON payload');
  }
}

// =========================================================
// DATE / TIME & VALIDATION HELPERS
// =========================================================

function nowIso() {
  return new Date().toISOString();
}

function parseDt(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;

  // Has explicit timezone (Z or +/-HH:MM)
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(s)) {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) {
      throw new HttpError(400, `Invalid date/time format: ${s}`);
    }
    return d.toISOString();
  }

  // Naive datetime-local (treat as Asia/Kolkata IST, UTC+05:30)
  const m = s.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/
  );
  if (!m) {
    throw new HttpError(400, `Invalid date/time format: ${s}`);
  }

  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4] || 0);
  const minute = Number(m[5] || 0);
  const second = Number(m[6] || 0);
  const utcMs = Date.UTC(year, month, day, hour, minute, second) - IST_OFFSET_MS;
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) {
    throw new HttpError(400, `Invalid date/time format: ${s}`);
  }
  return d.toISOString();
}

function istTodayRangeUtcIso() {
  const now = new Date();
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const startUtcMs =
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) -
    IST_OFFSET_MS;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;
  return {
    nowIso: now.toISOString(),
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
  };
}

function parseOptionalInt(value, fieldName = 'ID') {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!/^-?\d+$/.test(trimmed)) {
      throw new HttpError(400, `Invalid integer for ${fieldName}`);
    }
    return Number(trimmed);
  }
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  throw new HttpError(400, `Invalid integer for ${fieldName}`);
}

function emptyToNull(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

// =========================================================
// CRYPTO: PBKDF2-SHA256 PASSWORDS & HS256 JWT
// =========================================================

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return arr;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;

  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000) return false;

  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    expected.length * 8
  );
  return timingSafeEqual(new Uint8Array(bits), expected);
}

async function getJwtKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function getJwtSecret(env) {
  const secret = (env.JWT_SECRET_KEY || '').trim();
  if (!secret) {
    throw new HttpError(
      500,
      'JWT_SECRET_KEY is not configured. Add JWT_SECRET_KEY in Cloudflare Worker Settings -> Variables and secrets.'
    );
  }
  return secret;
}

async function signJwt(userId, env) {
  const secret = getJwtSecret(env);
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = base64UrlEncode(
    encoder.encode(JSON.stringify({ sub: String(userId), iat: nowSec, exp: nowSec + JWT_EXP_SECONDS }))
  );
  const data = `${headerB64}.${payloadB64}`;
  const key = await getJwtKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return `${data}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyJwt(token, env) {
  const secret = getJwtSecret(env);
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const data = `${headerB64}.${payloadB64}`;
  const key = await getJwtKey(secret);
  const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)));
  let providedSig;
  try {
    providedSig = base64UrlDecode(sigB64);
  } catch {
    return null;
  }

  if (!timingSafeEqual(expectedSig, providedSig)) return null;

  try {
    const payload = JSON.parse(decoder.decode(base64UrlDecode(payloadB64)));
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

// =========================================================
// DATABASE INITIALIZATION & ADMIN SEEDING
// =========================================================

function requireDb(env) {
  if (!env.DB) {
    throw new HttpError(
      503,
      'D1 database binding "DB" is missing. Go to Cloudflare Worker Settings -> Bindings -> Add D1 database with variable name DB.'
    );
  }
  return env.DB;
}

async function ensureInitialized(env) {
  const db = requireDb(env);

  if (!schemaReady) {
    for (const stmt of SCHEMA_STATEMENTS) {
      await db.prepare(stmt).run();
    }
    schemaReady = true;
  }

  const seedEnabled =
    (env.SEED_ADMIN || 'true').trim().toLowerCase() === 'true';

  const resetExistingAdmin =
    (env.RESET_ADMIN_PASSWORD || 'false').trim().toLowerCase() === 'true';

  const adminEmail = (env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD || '';

  if (seedEnabled && adminEmail && adminPassword) {
    const existing = await db
      .prepare('SELECT id, password_hash FROM user WHERE email = ?')
      .bind(adminEmail)
      .first();

    const adminName =
      (env.ADMIN_NAME || 'MOMO Admin').trim() || 'MOMO Admin';

    if (!existing) {
      const hash = await hashPassword(adminPassword);

      await db
        .prepare(
          'INSERT OR IGNORE INTO user (name, email, role, active, password_hash, created_at) VALUES (?, ?, ?, 1, ?, ?)'
        )
        .bind(adminName, adminEmail, 'admin', hash, nowIso())
        .run();

    } else if (
      resetExistingAdmin &&
      !(await verifyPassword(adminPassword, existing.password_hash))
    ) {
      const hash = await hashPassword(adminPassword);

      await db
        .prepare('UPDATE user SET password_hash = ? WHERE id = ?')
        .bind(hash, existing.id)
        .run();
    }
  }

  return db;
}

// =========================================================
// SERIALIZERS & AUTH GUARDS
// =========================================================

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? null,
    role: row.role,
  };
}

function publicClient(row) {
  return {
    id: row.id,
    business_name: row.business_name,
    contact_name: row.contact_name ?? null,
    phone: row.phone ?? null,
    whatsapp_number: row.whatsapp_number ?? null,
    email: row.email ?? null,
    category: row.category ?? null,
    city: row.city ?? null,
    service: row.service ?? null,
    source: row.source ?? null,
    status: row.status,
    notes: row.notes ?? null,
    assigned_to: row.assigned_to ?? null,
    created_at: row.created_at ?? null,
  };
}

function publicCall(row) {
  return {
    id: row.id,
    client_id: row.client_id,
    user_id: row.user_id,
    call_time: row.call_time ?? null,
    outcome: row.outcome ?? null,
    notes: row.notes ?? null,
    duration_minutes: row.duration_minutes ?? 0,
    next_action: row.next_action ?? null,
  };
}

function publicTask(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    user_id: row.user_id,
    client_id: row.client_id ?? null,
    due_at: row.due_at ?? null,
    priority: row.priority,
    status: row.status,
  };
}

function publicFollowup(row) {
  return {
    id: row.id,
    client_id: row.client_id,
    client_name: row.client_name || 'Client',
    phone: row.client_phone ?? null,
    assigned_to: row.assigned_to,
    title: row.title,
    scheduled_at: row.scheduled_at ?? null,
    status: row.status,
    notes: row.notes ?? null,
  };
}

function publicNotification(row) {
  return {
    id: row.id,
    channel: row.channel ?? null,
    message: row.message ?? null,
    status: row.status,
    created_at: row.created_at ?? null,
  };
}

async function requireUser(request, env, db) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) {
    throw new HttpError(401, 'Authentication required');
  }
  const token = auth.slice(7).trim();
  const payload = await verifyJwt(token, env);
  if (!payload || !payload.sub) {
    throw new HttpError(401, 'Invalid or expired token');
  }
  const userId = parseOptionalInt(payload.sub, 'user_id');
  const user = await db.prepare('SELECT * FROM user WHERE id = ?').bind(userId).first();
  if (!user || !user.active) {
    throw new HttpError(401, 'Authentication required');
  }
  return user;
}

function canAccessClient(client, user) {
  return (
    user.role === 'admin' ||
    client.assigned_to === user.id ||
    client.created_by === user.id
  );
}

async function getFollowupWithClient(db, id) {
  return db
    .prepare(
      `SELECT f.*, c.business_name AS client_name, c.phone AS client_phone
       FROM followup f
       LEFT JOIN client c ON c.id = f.client_id
       WHERE f.id = ?`
    )
    .bind(id)
    .first();
}

// =========================================================
// API ROUTER
// =========================================================

async function handleApi(request, env, url) {
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  // Health checks
  if (method === 'GET' && path === '/api/health') {
    return jsonResponse(
      { status: 'ok', app: 'MOMO Task & Follow-up Manager', runtime: 'cloudflare-workers' },
      200,
      request,
      env
    );
  }

  if (method === 'GET' && path === '/api/health/db') {
    try {
      const db = await ensureInitialized(env);
      await db.prepare('SELECT 1').first();
      return jsonResponse({ status: 'ok', database: 'connected', engine: 'd1' }, 200, request, env);
    } catch (err) {
      const msg = err instanceof HttpError ? err.message : 'Database connection unavailable';
      return jsonResponse({ status: 'error', database: 'unavailable', error: msg }, 503, request, env);
    }
  }

  const db = await ensureInitialized(env);

  // Auth login
  if (method === 'POST' && path === '/api/auth/login') {
    const data = await readJson(request);
    const email = String(data.email || '').trim().toLowerCase();
    const password = String(data.password || '');

    const userCountRow = await db.prepare('SELECT COUNT(*) AS cnt FROM user').first();
    if (!userCountRow || userCountRow.cnt === 0) {
      throw new HttpError(
        503,
        'No admin account configured yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in Cloudflare Worker Settings -> Variables and secrets.'
      );
    }

    const user = await db.prepare('SELECT * FROM user WHERE email = ?').bind(email).first();
    if (!user || !user.active || !(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'Invalid email or password');
    }

    const token = await signJwt(user.id, env);
    return jsonResponse({ access_token: token, user: publicUser(user) }, 200, request, env);
  }

  // Auth me
  if (method === 'GET' && path === '/api/auth/me') {
    const user = await requireUser(request, env, db);
    return jsonResponse(publicUser(user), 200, request, env);
  }

  // Users
  if (method === 'GET' && path === '/api/users') {
    const user = await requireUser(request, env, db);
    if (user.role === 'admin') {
      const { results } = await db.prepare('SELECT * FROM user ORDER BY name ASC').all();
      return jsonResponse(results.map(publicUser), 200, request, env);
    }
    return jsonResponse([publicUser(user)], 200, request, env);
  }

  if (method === 'POST' && path === '/api/users') {
    const user = await requireUser(request, env, db);
    if (user.role !== 'admin') throw new HttpError(403, 'Admin permission required');

    const d = await readJson(request);
    const name = String(d.name || '').trim();
    const email = String(d.email || '').trim().toLowerCase();
    const password = String(d.password || '');
    const role = String(d.role || 'employee').trim().toLowerCase();

    if (!name || !email || !password) {
      throw new HttpError(400, 'Name, email and password are required');
    }
    if (role !== 'admin' && role !== 'employee') {
      throw new HttpError(400, 'Invalid role');
    }

    const dup = await db.prepare('SELECT id FROM user WHERE email = ?').bind(email).first();
    if (dup) throw new HttpError(409, 'Email already exists');

    const passwordHash = await hashPassword(password);
    const res = await db
      .prepare(
        'INSERT INTO user (name, email, phone, role, active, password_hash, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
      )
      .bind(name, email, emptyToNull(d.phone), role, passwordHash, nowIso())
      .run();

    const created = await db.prepare('SELECT * FROM user WHERE id = ?').bind(res.meta.last_row_id).first();
    return jsonResponse(publicUser(created), 201, request, env);
  }

  // Clients
  if (method === 'GET' && path === '/api/clients') {
    const user = await requireUser(request, env, db);
    const q = (url.searchParams.get('q') || '').trim();

    const clauses = [];
    const params = [];

    if (user.role !== 'admin') {
      clauses.push('(assigned_to = ? OR created_by = ?)');
      params.push(user.id, user.id);
    }
    if (q) {
      const pattern = `%${q}%`;
      clauses.push('(business_name LIKE ? OR contact_name LIKE ? OR phone LIKE ?)');
      params.push(pattern, pattern, pattern);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const { results } = await db
      .prepare(`SELECT * FROM client ${where} ORDER BY created_at DESC`)
      .bind(...params)
      .all();

    return jsonResponse(results.map(publicClient), 200, request, env);
  }

  if (method === 'POST' && path === '/api/clients') {
    const user = await requireUser(request, env, db);
    const d = await readJson(request);
    const businessName = String(d.business_name || '').trim();
    if (!businessName) throw new HttpError(400, 'Business name is required');

    let assigned = user.id;
    if (user.role === 'admin') {
      assigned = parseOptionalInt(d.assigned_to, 'assigned_to') ?? user.id;
      const targetUser = await db.prepare('SELECT id FROM user WHERE id = ?').bind(assigned).first();
      if (!targetUser) throw new HttpError(400, 'Assigned user not found');
    }

    const res = await db
      .prepare(
        `INSERT INTO client (
          business_name, contact_name, phone, whatsapp_number, email,
          category, city, service, source, status, notes, assigned_to, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        businessName,
        emptyToNull(d.contact_name),
        emptyToNull(d.phone),
        emptyToNull(d.whatsapp_number),
        emptyToNull(d.email),
        emptyToNull(d.category),
        emptyToNull(d.city),
        emptyToNull(d.service),
        emptyToNull(d.source),
        String(d.status || 'new').trim() || 'new',
        emptyToNull(d.notes),
        assigned,
        user.id,
        nowIso()
      )
      .run();

    const created = await db.prepare('SELECT * FROM client WHERE id = ?').bind(res.meta.last_row_id).first();
    return jsonResponse(publicClient(created), 201, request, env);
  }

  const clientMatch = path.match(/^\/api\/clients\/(\d+)$/);
  if (method === 'PUT' && clientMatch) {
    const user = await requireUser(request, env, db);
    const cid = Number(clientMatch[1]);
    const existing = await db.prepare('SELECT * FROM client WHERE id = ?').bind(cid).first();
    if (!existing) throw new HttpError(404, 'Client not found');
    if (!canAccessClient(existing, user)) throw new HttpError(403, 'Not permitted');

    const d = await readJson(request);
    const allowed = [
      'business_name',
      'contact_name',
      'phone',
      'whatsapp_number',
      'email',
      'category',
      'city',
      'service',
      'source',
      'status',
      'notes',
    ];

    const updates = [];
    const params = [];
    for (const k of allowed) {
      if (k in d) {
        let val = d[k];
        if (k === 'business_name') {
          val = String(val || '').trim();
          if (!val) throw new HttpError(400, 'Business name is required');
        } else {
          val = emptyToNull(val);
        }
        updates.push(`${k} = ?`);
        params.push(val);
      }
    }

    if (user.role === 'admin' && 'assigned_to' in d) {
      const assigned = parseOptionalInt(d.assigned_to, 'assigned_to');
      if (assigned !== null) {
        const targetUser = await db.prepare('SELECT id FROM user WHERE id = ?').bind(assigned).first();
        if (!targetUser) throw new HttpError(400, 'Assigned user not found');
      }
      updates.push('assigned_to = ?');
      params.push(assigned);
    }

    if (updates.length) {
      await db.prepare(`UPDATE client SET ${updates.join(', ')} WHERE id = ?`).bind(...params, cid).run();
    }
    const updated = await db.prepare('SELECT * FROM client WHERE id = ?').bind(cid).first();
    return jsonResponse(publicClient(updated), 200, request, env);
  }

  // Call logs
  const clientCallsMatch = path.match(/^\/api\/clients\/(\d+)\/calls$/);
  if (method === 'GET' && clientCallsMatch) {
    const user = await requireUser(request, env, db);
    const cid = Number(clientCallsMatch[1]);
    const client = await db.prepare('SELECT * FROM client WHERE id = ?').bind(cid).first();
    if (!client) throw new HttpError(404, 'Client not found');
    if (!canAccessClient(client, user)) throw new HttpError(403, 'Not permitted');

    const { results } = await db
      .prepare('SELECT * FROM call_log WHERE client_id = ? ORDER BY call_time DESC')
      .bind(cid)
      .all();
    return jsonResponse(results.map(publicCall), 200, request, env);
  }

  if (method === 'POST' && path === '/api/calls') {
    const user = await requireUser(request, env, db);
    const d = await readJson(request);
    const clientId = parseOptionalInt(d.client_id, 'client_id');
    if (!clientId) throw new HttpError(400, 'Client is required');

    const client = await db.prepare('SELECT * FROM client WHERE id = ?').bind(clientId).first();
    if (!client) throw new HttpError(404, 'Client not found');
    if (!canAccessClient(client, user)) throw new HttpError(403, 'Not permitted');

    let duration = parseOptionalInt(d.duration_minutes, 'duration_minutes');
    if (duration === null || duration < 0) duration = 0;

    const callTime = parseDt(d.call_time) || nowIso();
    const callRes = await db
      .prepare(
        `INSERT INTO call_log (client_id, user_id, call_time, outcome, notes, duration_minutes, next_action)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        client.id,
        user.id,
        callTime,
        emptyToNull(d.outcome),
        emptyToNull(d.notes),
        duration,
        emptyToNull(d.next_action)
      )
      .run();

    const callRow = await db
      .prepare('SELECT * FROM call_log WHERE id = ?')
      .bind(callRes.meta.last_row_id)
      .first();

    let followupRow = null;
    const followupAt = parseDt(d.followup_at);
    if (followupAt) {
      const fRes = await db
        .prepare(
          `INSERT INTO followup (client_id, assigned_to, title, scheduled_at, status, notes, reminded_15, reminded_now, created_at)
           VALUES (?, ?, ?, ?, 'pending', ?, 0, 0, ?)`
        )
        .bind(
          client.id,
          user.id,
          String(d.next_action || '').trim() || 'Call client again',
          followupAt,
          emptyToNull(d.notes),
          nowIso()
        )
        .run();
      followupRow = await getFollowupWithClient(db, fRes.meta.last_row_id);
    }

    return jsonResponse(
      { call: publicCall(callRow), followup: followupRow ? publicFollowup(followupRow) : null },
      201,
      request,
      env
    );
  }

  // Tasks
  if (method === 'GET' && path === '/api/tasks') {
    const user = await requireUser(request, env, db);
    const stmt =
      user.role === 'admin'
        ? db.prepare('SELECT * FROM task ORDER BY due_at IS NULL ASC, due_at ASC')
        : db.prepare('SELECT * FROM task WHERE user_id = ? ORDER BY due_at IS NULL ASC, due_at ASC').bind(user.id);
    const { results } = await stmt.all();
    return jsonResponse(results.map(publicTask), 200, request, env);
  }

  if (method === 'POST' && path === '/api/tasks') {
    const user = await requireUser(request, env, db);
    const d = await readJson(request);
    const title = String(d.title || '').trim();
    if (!title) throw new HttpError(400, 'Task title is required');

    let assigned = user.id;
    if (user.role === 'admin') {
      assigned = parseOptionalInt(d.user_id, 'user_id') ?? user.id;
      const targetUser = await db.prepare('SELECT id FROM user WHERE id = ?').bind(assigned).first();
      if (!targetUser) throw new HttpError(400, 'Assigned user not found');
    }

    const clientId = parseOptionalInt(d.client_id, 'client_id');
    if (clientId !== null) {
      const client = await db.prepare('SELECT * FROM client WHERE id = ?').bind(clientId).first();
      if (!client) throw new HttpError(400, 'Client not found');
      if (!canAccessClient(client, user)) throw new HttpError(403, 'Not permitted');
    }

    const res = await db
      .prepare(
        `INSERT INTO task (title, description, user_id, created_by, client_id, due_at, priority, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .bind(
        title,
        emptyToNull(d.description),
        assigned,
        user.id,
        clientId,
        parseDt(d.due_at),
        String(d.priority || 'medium').trim() || 'medium',
        nowIso()
      )
      .run();

    const created = await db.prepare('SELECT * FROM task WHERE id = ?').bind(res.meta.last_row_id).first();
    return jsonResponse(publicTask(created), 201, request, env);
  }

  const taskMatch = path.match(/^\/api\/tasks\/(\d+)$/);
  if (method === 'PATCH' && taskMatch) {
    const user = await requireUser(request, env, db);
    const tid = Number(taskMatch[1]);
    const task = await db.prepare('SELECT * FROM task WHERE id = ?').bind(tid).first();
    if (!task) throw new HttpError(404, 'Task not found');
    if (user.role !== 'admin' && task.user_id !== user.id) throw new HttpError(403, 'Not permitted');

    const d = await readJson(request);
    const updates = [];
    const params = [];

    if ('status' in d && d.status) {
      updates.push('status = ?');
      params.push(String(d.status).trim());
    }
    if ('title' in d) {
      const title = String(d.title || '').trim();
      if (!title) throw new HttpError(400, 'Task title cannot be empty');
      updates.push('title = ?');
      params.push(title);
    }
    if ('description' in d) {
      updates.push('description = ?');
      params.push(emptyToNull(d.description));
    }
    if ('priority' in d && d.priority) {
      updates.push('priority = ?');
      params.push(String(d.priority).trim());
    }
    if ('due_at' in d) {
      updates.push('due_at = ?');
      params.push(parseDt(d.due_at));
    }

    if (updates.length) {
      await db.prepare(`UPDATE task SET ${updates.join(', ')} WHERE id = ?`).bind(...params, tid).run();
    }
    const updated = await db.prepare('SELECT * FROM task WHERE id = ?').bind(tid).first();
    return jsonResponse(publicTask(updated), 200, request, env);
  }

  // Follow-ups
  if (method === 'GET' && path === '/api/followups') {
    const user = await requireUser(request, env, db);
    const sql =
      user.role === 'admin'
        ? `SELECT f.*, c.business_name AS client_name, c.phone AS client_phone
           FROM followup f
           LEFT JOIN client c ON c.id = f.client_id
           ORDER BY f.scheduled_at ASC`
        : `SELECT f.*, c.business_name AS client_name, c.phone AS client_phone
           FROM followup f
           LEFT JOIN client c ON c.id = f.client_id
           WHERE f.assigned_to = ?
           ORDER BY f.scheduled_at ASC`;
    const stmt = user.role === 'admin' ? db.prepare(sql) : db.prepare(sql).bind(user.id);
    const { results } = await stmt.all();
    return jsonResponse(results.map(publicFollowup), 200, request, env);
  }

  if (method === 'POST' && path === '/api/followups') {
    const user = await requireUser(request, env, db);
    const d = await readJson(request);
    const clientId = parseOptionalInt(d.client_id, 'client_id');
    if (!clientId) throw new HttpError(400, 'Client is required');

    const client = await db.prepare('SELECT * FROM client WHERE id = ?').bind(clientId).first();
    if (!client) throw new HttpError(404, 'Client not found');
    if (!canAccessClient(client, user)) throw new HttpError(403, 'Not permitted');

    const scheduledAt = parseDt(d.scheduled_at);
    if (!scheduledAt) throw new HttpError(400, 'Follow-up date and time are required');

    let assignedTo = user.id;
    if (user.role === 'admin') {
      assignedTo = parseOptionalInt(d.assigned_to, 'assigned_to') ?? user.id;
      const targetUser = await db.prepare('SELECT id FROM user WHERE id = ?').bind(assignedTo).first();
      if (!targetUser) throw new HttpError(400, 'Assigned user not found');
    }

    const res = await db
      .prepare(
        `INSERT INTO followup (client_id, assigned_to, title, scheduled_at, status, notes, reminded_15, reminded_now, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, 0, 0, ?)`
      )
      .bind(
        client.id,
        assignedTo,
        String(d.title || '').trim() || 'Client follow-up',
        scheduledAt,
        emptyToNull(d.notes),
        nowIso()
      )
      .run();

    const created = await getFollowupWithClient(db, res.meta.last_row_id);
    return jsonResponse(publicFollowup(created), 201, request, env);
  }

  const followupMatch = path.match(/^\/api\/followups\/(\d+)$/);
  if (method === 'PATCH' && followupMatch) {
    const user = await requireUser(request, env, db);
    const fid = Number(followupMatch[1]);
    const existing = await db.prepare('SELECT * FROM followup WHERE id = ?').bind(fid).first();
    if (!existing) throw new HttpError(404, 'Follow-up not found');
    if (user.role !== 'admin' && existing.assigned_to !== user.id) {
      throw new HttpError(403, 'Not permitted');
    }

    const d = await readJson(request);
    const updates = [];
    const params = [];

    if ('scheduled_at' in d) {
      const scheduledAt = parseDt(d.scheduled_at);
      if (!scheduledAt) throw new HttpError(400, 'Follow-up date and time are required');
      updates.push('scheduled_at = ?', 'reminded_15 = 0', 'reminded_now = 0');
      params.push(scheduledAt);
    }
    if ('status' in d && d.status) {
      updates.push('status = ?');
      params.push(String(d.status).trim());
    }
    if ('notes' in d) {
      updates.push('notes = ?');
      params.push(emptyToNull(d.notes));
    }

    if (updates.length) {
      await db.prepare(`UPDATE followup SET ${updates.join(', ')} WHERE id = ?`).bind(...params, fid).run();
    }
    const updated = await getFollowupWithClient(db, fid);
    return jsonResponse(publicFollowup(updated), 200, request, env);
  }

  // Notifications
  if (method === 'GET' && path === '/api/notifications') {
    const user = await requireUser(request, env, db);
    const { results } = await db
      .prepare('SELECT * FROM notification WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
      .bind(user.id)
      .all();
    return jsonResponse(results.map(publicNotification), 200, request, env);
  }

  // Dashboard summary
  if (method === 'GET' && path === '/api/dashboard/summary') {
    const user = await requireUser(request, env, db);
    const { nowIso: utcNow, startIso, endIso } = istTodayRangeUtcIso();
    const isAdmin = user.role === 'admin';

    const clientsRow = isAdmin
      ? await db.prepare('SELECT COUNT(*) AS cnt FROM client').first()
      : await db
          .prepare('SELECT COUNT(*) AS cnt FROM client WHERE assigned_to = ? OR created_by = ?')
          .bind(user.id, user.id)
          .first();

    const todayRow = isAdmin
      ? await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM followup WHERE status = 'pending' AND scheduled_at >= ? AND scheduled_at < ?"
          )
          .bind(startIso, endIso)
          .first()
      : await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM followup WHERE assigned_to = ? AND status = 'pending' AND scheduled_at >= ? AND scheduled_at < ?"
          )
          .bind(user.id, startIso, endIso)
          .first();

    const overdueRow = isAdmin
      ? await db
          .prepare("SELECT COUNT(*) AS cnt FROM followup WHERE status = 'pending' AND scheduled_at < ?")
          .bind(utcNow)
          .first()
      : await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM followup WHERE assigned_to = ? AND status = 'pending' AND scheduled_at < ?"
          )
          .bind(user.id, utcNow)
          .first();

    const pendingTasksRow = isAdmin
      ? await db.prepare("SELECT COUNT(*) AS cnt FROM task WHERE status = 'pending'").first()
      : await db
          .prepare("SELECT COUNT(*) AS cnt FROM task WHERE user_id = ? AND status = 'pending'")
          .bind(user.id)
          .first();

    const completedTasksRow = isAdmin
      ? await db.prepare("SELECT COUNT(*) AS cnt FROM task WHERE status = 'completed'").first()
      : await db
          .prepare("SELECT COUNT(*) AS cnt FROM task WHERE user_id = ? AND status = 'completed'")
          .bind(user.id)
          .first();

    return jsonResponse(
      {
        clients: clientsRow?.cnt ?? 0,
        followups_today: todayRow?.cnt ?? 0,
        overdue: overdueRow?.cnt ?? 0,
        tasks_pending: pendingTasksRow?.cnt ?? 0,
        tasks_completed: completedTasksRow?.cnt ?? 0,
      },
      200,
      request,
      env
    );
  }

  // Push notifications subscription
  if (method === 'POST' && path === '/api/push/subscribe') {
    const user = await requireUser(request, env, db);
    const d = await readJson(request);
    const sub = d.subscription;
    if (!sub || !sub.endpoint) throw new HttpError(400, 'Subscription required');

    const endpoint = String(sub.endpoint);
    const existing = await db
      .prepare('SELECT id FROM push_subscription WHERE endpoint = ?')
      .bind(endpoint)
      .first();

    if (!existing) {
      await db
        .prepare('INSERT INTO push_subscription (user_id, endpoint, subscription_json) VALUES (?, ?, ?)')
        .bind(user.id, endpoint, JSON.stringify(sub))
        .run();
    } else {
      await db
        .prepare('UPDATE push_subscription SET user_id = ?, subscription_json = ? WHERE id = ?')
        .bind(user.id, JSON.stringify(sub), existing.id)
        .run();
    }

    return jsonResponse({ status: 'subscribed' }, 200, request, env);
  }

  throw new HttpError(404, 'API endpoint not found');
}

// =========================================================
// WORKER ENTRYPOINT
// =========================================================

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        if (err instanceof HttpError) {
          return jsonResponse({ error: err.message }, err.status, request, env);
        }
        const message = String(err?.message || '');
        if (message.includes('UNIQUE constraint failed')) {
          return jsonResponse({ error: 'Duplicate record already exists' }, 409, request, env);
        }
        return jsonResponse({ error: 'Internal server error' }, 500, request, env);
      }
    }

    // Serve static React app assets (with SPA fallback via wrangler.toml)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Assets binding not configured', { status: 500 });
  },
};

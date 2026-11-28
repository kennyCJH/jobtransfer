/**
 * 校園交接通 v2.0 — 零依賴全端 HTTP 伺服器（靜態檔白名單 + REST API + RBAC）
 *
 * 使用方式：
 *   node server.mjs
 *   PORT=8080 node server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  SESSION_COOKIE_NAME,
  createSessionStore,
  parseCookies,
  buildSessionCookie
} from './server/auth.mjs';
import {
  ROLES,
  ROLE_LABELS,
  MAX_IDENTITIES_PER_USER,
  canManageSystem,
  canViewSchoolOverview,
  canViewUnit,
  canEditUnit,
  canReviewUnit,
  getVisibleUnits,
  getVisibleDepartments,
  sanitizeUser
} from './server/rbac.mjs';
import { DEMO_ACCOUNTS_HINT } from './server/seed.mjs';
import { createDatabase } from './server/db.mjs';
import { parseUploadedFile } from './server/file-parser.mjs';
import { createCloudStorage } from './server/cloud-storage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 小時
const DEFAULT_JSON_LIMIT_BYTES = 2 * 1024 * 1024; // 2MB
const IMPORT_JSON_LIMIT_BYTES = 20 * 1024 * 1024; // 20MB（單組匯入與全校還原，因應無上限交接項目成長）
const RESTORE_JSON_LIMIT_BYTES = 20 * 1024 * 1024; // 20MB
const BATCH_TASKS_LIMIT_BYTES = 10 * 1024 * 1024; // 10MB（批次寫入交接項目，不設筆數上限）
const PARSE_JSON_LIMIT_BYTES = 30 * 1024 * 1024; // 30MB（容納 20MB 檔案之 Base64 編碼）
const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024; // 20MB 單檔上限

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer'
};

const API_SECURITY_HEADERS = {
  ...SECURITY_HEADERS,
  'Cache-Control': 'no-store',
  Pragma: 'no-cache'
};

// 僅允許對外提供的前端靜態資源白名單（嚴禁存取 data/、server/、server.mjs、tests/、docs/）
const ALLOWED_STATIC_ROOT_FILES = new Set(['index.html', 'favicon.ico']);
const ALLOWED_STATIC_DIRS = new Set(['styles', 'js']);

/**
 * 驗證並解析靜態檔案請求路徑：
 * 1. 阻擋空字元、上層目錄跳躍 (..)、隱藏檔 (.)、Windows 冒號 (::$DATA / C:)
 * 2. 僅放行前端靜態白名單（/、index.html、styles/*、js/*），嚴禁下載 data/school-db.json 或 server/*.mjs
 */
export function resolveSafePath(rootDir, requestUrl) {
  const baseDir = path.resolve(rootDir);
  const rawPath = String(requestUrl || '/').split('?')[0].split('#')[0];

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return { ok: false, status: 400, message: 'Bad Request' };
  }

  if (decodedPath.includes('\0')) {
    return { ok: false, status: 400, message: 'Bad Request' };
  }

  const normalizedSlashes = decodedPath.replace(/\\/g, '/');
  const segments = normalizedSlashes.split('/').filter(Boolean);

  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.startsWith('.') || seg.includes(':')) {
      return { ok: false, status: 403, message: 'Forbidden' };
    }
  }

  // 靜態白名單檢查
  if (segments.length === 1 && !ALLOWED_STATIC_ROOT_FILES.has(segments[0])) {
    return { ok: false, status: 403, message: 'Forbidden' };
  }
  if (segments.length >= 2 && !ALLOWED_STATIC_DIRS.has(segments[0])) {
    return { ok: false, status: 403, message: 'Forbidden' };
  }

  const relativePath = segments.length === 0 ? 'index.html' : segments.join(path.sep);
  const fullPath = path.resolve(baseDir, relativePath);
  const relCheck = path.relative(baseDir, fullPath);

  if (relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
    return { ok: false, status: 403, message: 'Forbidden' };
  }

  return { ok: true, fullPath };
}

function sendPlainText(res, statusCode, message) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    ...SECURITY_HEADERS
  });
  res.end(message);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...API_SECURITY_HEADERS,
    ...extraHeaders
  });
  res.end(body);
}

function decodeSegment(seg) {
  try {
    const val = decodeURIComponent(seg);
    if (!val || val.includes('\0')) return null;
    return val;
  } catch {
    return null;
  }
}

function hasValidCsrfProtection(req) {
  const xrw = String(req.headers['x-requested-with'] || '').trim();
  if (xrw === 'CampusHandover') return true;
  const mimeType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (mimeType === 'application/json') return true;
  return false;
}

function readJsonBody(req, maxBytes = DEFAULT_JSON_LIMIT_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        resolve({ ok: false, status: 413, error: '送出的資料超過大小上限，請確認檔案大小。' });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({ ok: true, body: {} });
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({ ok: true, body: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          resolve({ ok: false, status: 400, error: '請求內容格式必須為 JSON 物件。' });
          return;
        }
        resolve({ ok: true, body: parsed });
      } catch {
        resolve({ ok: false, status: 400, error: '請求內容不是有效的 JSON 格式。' });
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, status: 400, error: '讀取請求內容時發生錯誤。' });
    });
  });
}

function getAuthenticatedSession(req, sessionStore, db) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;

  const session = sessionStore.get(token);
  if (!session) return null;

  const user = db.findUserById(session.userId);
  if (!user || !user.active) {
    sessionStore.destroy(token);
    return null;
  }

  return { token, session, user };
}

function safePublicDirectory(db, includeIdentities = false) {
  const raw = typeof db.getUserPublicList === 'function' ? db.getUserPublicList() : db.listUsers();
  return (Array.isArray(raw) ? raw : []).map((u) => {
    const base = {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      active: Boolean(u.active)
    };
    if (includeIdentities) {
      base.identities = Array.isArray(u.identities) ? u.identities : [];
    }
    return base;
  });
}

function respondUnitMutation(res, result, db, unitId, successStatus = 200) {
  if (!result || result.ok === false) {
    sendJson(res, (result && result.status) || 400, {
      ok: false,
      error: (result && result.error) || '更新組別資料失敗，請檢查輸入內容。'
    });
    return;
  }
  const unit = result.unit || db.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { ok: false, error: '找不到指定的組別或班級。' });
    return;
  }
  sendJson(res, successStatus, {
    ok: true,
    unit,
    stats: db.computeUnitStats(unit)
  });
}

function buildV1CompatibleUnitExport(unit, school) {
  const meta = unit.meta || {};
  return {
    schemaVersion: 1,
    templateId: unit.templateKey || null,
    updatedAt: unit.updatedAt || new Date().toISOString(),
    meta: {
      schoolName: (school && school.name) || '',
      academicYear: (school && school.academicYear) || '115學年度',
      roleName: meta.roleName || unit.name || '',
      outgoingPerson: meta.outgoingPerson || '',
      incomingPerson: meta.incomingPerson || '',
      handoverDate: meta.handoverDate || '',
      notes: meta.notes || ''
    },
    tasks: Array.isArray(unit.tasks) ? unit.tasks : [],
    calendar: Array.isArray(unit.calendar) ? unit.calendar : [],
    assets: Array.isArray(unit.assets) ? unit.assets : [],
    contacts: Array.isArray(unit.contacts) ? unit.contacts : []
  };
}

function sanitizePathSegment(str, fallback = 'unit') {
  const cleaned = String(str || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || fallback;
}

function extractSafeExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (/^\.[a-z0-9]{1,12}$/.test(ext)) {
    return ext;
  }
  return '.bin';
}

function sanitizeDisplayFilename(filename) {
  const base = path.basename(String(filename || '').replace(/\\/g, '/')).trim();
  const clean = base
    .replace(/[\0\r\n]/g, '')
    .replace(/[\s.]+$/, '')
    .slice(0, 180);
  return clean || 'uploaded_file';
}

const PARSER_TYPE_LABELS = {
  docx: 'Word 文件 (.docx)',
  xlsx: 'Excel 試算表 (.xlsx)',
  pptx: '簡報 (.pptx)',
  odf: 'ODF 開放文件',
  odt: 'ODF 文件 (.odt)',
  ods: 'ODF 試算表 (.ods)',
  odp: 'ODF 簡報 (.odp)',
  pdf: 'PDF 文件 (.pdf)',
  csv: 'CSV/TSV 表格',
  html: '網頁檔 (.html)',
  json: 'JSON 結構化檔',
  rtf: 'RTF 文件',
  text: '純文字／Markdown',
  binary_fallback: '附件檔案',
  fallback: '參考附件／圖片'
};

function getParserTypeLabel(parserType, ext) {
  if (parserType && Object.prototype.hasOwnProperty.call(PARSER_TYPE_LABELS, parserType)) {
    return PARSER_TYPE_LABELS[parserType];
  }
  return ext ? `附件 (${ext})` : '參考附件';
}

function resolveUploadFilePath(baseUploadDir, relativeStoragePath) {
  if (!baseUploadDir || !relativeStoragePath) return null;
  const baseDir = path.resolve(baseUploadDir);
  const normalized = String(relativeStoragePath).replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.startsWith('.') || seg.includes(':')) {
      return null;
    }
  }
  const fullPath = path.resolve(baseDir, segments.join(path.sep));
  const rel = path.relative(baseDir, fullPath);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return null;
  }
  return fullPath;
}

/**
 * 嚴格將附件路徑鎖定於指定組別的專屬目錄下（僅接受單層安全 storedName）
 */
function resolveUnitUploadFilePath(uploadsDir, unitId, storedName) {
  if (!uploadsDir || !storedName || typeof storedName !== 'string') return null;
  const cleanStored = storedName.trim();
  if (
    !cleanStored ||
    cleanStored.includes('/') ||
    cleanStored.includes('\\') ||
    cleanStored.includes(':') ||
    cleanStored.includes('\0') ||
    cleanStored.startsWith('.')
  ) {
    return null;
  }
  const safeUnitFolder = sanitizePathSegment(unitId, 'unit');
  const unitDir = resolveUploadFilePath(uploadsDir, safeUnitFolder);
  if (!unitDir) return null;
  return resolveUploadFilePath(unitDir, cleanStored);
}

function getMemoryAttachmentKey(unitId, storedName) {
  if (!storedName || typeof storedName !== 'string') return '';
  return `${sanitizePathSegment(unitId, 'unit')}/${storedName.trim()}`;
}

function getCloudAttachmentKey(unitId, storedName) {
  if (!storedName || typeof storedName !== 'string') return null;
  const cleanStored = storedName.trim();
  if (
    !cleanStored ||
    cleanStored.includes('/') ||
    cleanStored.includes('\\') ||
    cleanStored.includes(':') ||
    cleanStored.includes('\0') ||
    cleanStored.startsWith('.')
  ) {
    return null;
  }
  return `uploads/${sanitizePathSegment(unitId, 'unit')}/${cleanStored}`;
}

/**
 * 雲端冷啟動預載：若設定 SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY，
 * 啟動伺服器前先確保 Private Bucket 存在並拉回最新 db/school-db.json 至本機快取路徑。
 */
export async function prepareCloudDatabase(options = {}) {
  const rootDir = path.resolve(options.rootDir || __dirname);
  const defaultDataDir = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(rootDir, 'data');
  const dbPath = path.resolve(options.dbPath || path.join(defaultDataDir, 'school-db.json'));
  const cloudStorage = options.cloudStorage || createCloudStorage();

  if (!cloudStorage.isEnabled()) {
    return { enabled: false, restored: false, needsInitialUpload: false, cloudStorage, dbPath };
  }

  await cloudStorage.ensureBucket();
  const remoteBuf = await cloudStorage.downloadBuffer('db/school-db.json');
  if (remoteBuf && remoteBuf.length > 0) {
    const raw = remoteBuf.toString('utf8');
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (
      parsed &&
      parsed.schemaVersion === 2 &&
      parsed.school &&
      Array.isArray(parsed.departments) &&
      Array.isArray(parsed.units) &&
      Array.isArray(parsed.users)
    ) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const tmpPath = `${dbPath}.cloud.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, raw, 'utf8');
      fs.renameSync(tmpPath, dbPath);
      return { enabled: true, restored: true, needsInitialUpload: false, cloudStorage, dbPath };
    }
  }

  return { enabled: true, restored: false, needsInitialUpload: true, cloudStorage, dbPath };
}

function decodeBase64File(contentBase64) {
  if (typeof contentBase64 !== 'string') {
    return { ok: false, error: '缺少檔案內容（contentBase64）。' };
  }
  let raw = contentBase64.trim();
  // 容錯剝除 Data URL 前綴（如 data:application/pdf;base64,...）
  const dataUrlMatch = /^data:[^;]*;base64,(.*)$/i.exec(raw);
  if (dataUrlMatch) {
    raw = dataUrlMatch[1];
  }
  const compact = raw.replace(/\s+/g, '');
  if (!compact) {
    return { ok: false, error: '上傳的檔案內容是空的。' };
  }
  if (compact.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return { ok: false, error: '檔案 Base64 編碼格式不正確。' };
  }
  // 先粗估解碼後位元組避免超大配置
  const estimatedBytes = Math.floor((compact.length * 3) / 4);
  if (estimatedBytes > MAX_UPLOAD_FILE_BYTES + 4) {
    return { ok: false, error: '單一檔案大小不可超過 20MB，請壓縮或拆分後再上傳。' };
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length > MAX_UPLOAD_FILE_BYTES) {
    return { ok: false, error: '單一檔案大小不可超過 20MB，請壓縮或拆分後再上傳。' };
  }
  return { ok: true, buffer };
}

function serveStaticFile(res, filePath, method) {
  const ext = path.extname(filePath).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, ext)) {
    sendPlainText(res, 403, 'Forbidden');
    return;
  }
  const contentType = MIME_TYPES[ext];

  fs.readFile(filePath, (readErr, data) => {
    if (readErr) {
      sendPlainText(res, 500, 'Internal Server Error');
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }
    res.end(data);
  });
}

/**
 * 建立「校園交接通 v2.1」全端 HTTP 伺服器。
 * @param {{ rootDir?: string, dbPath?: string, uploadsDir?: string, sessionTtlMs?: number, loginRateLimit?: false | { windowMs?: number, maxFailures?: number } }} [options]
 */
export function createServer(options = {}) {
  const rootDir = path.resolve(options.rootDir || __dirname);
  const isMemoryDb = options.dbPath === ':memory:';
  const defaultDataDir = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(rootDir, 'data');
  const dbPath = isMemoryDb
    ? ':memory:'
    : path.resolve(options.dbPath || path.join(defaultDataDir, 'school-db.json'));
  const uploadsDir = isMemoryDb
    ? null
    : path.resolve(options.uploadsDir || path.join(path.dirname(dbPath), 'uploads'));
  const cloudStorage =
    options.cloudStorage ||
    (isMemoryDb ? createCloudStorage({ url: '', serviceRoleKey: '' }) : createCloudStorage());
  const memoryAttachments = new Map(); // 供 :memory: 測試環境暫存附件 Buffer
  const sessionTtlMs =
    typeof options.sessionTtlMs === 'number' && options.sessionTtlMs > 0
      ? options.sessionTtlMs
      : DEFAULT_SESSION_TTL_MS;
  const maxAgeSeconds = Math.max(60, Math.floor(sessionTtlMs / 1000));

  const rateLimitEnabled = options.loginRateLimit !== false;
  const rateLimitWindowMs =
    options.loginRateLimit && typeof options.loginRateLimit.windowMs === 'number'
      ? options.loginRateLimit.windowMs
      : 10 * 60 * 1000;
  const rateLimitMaxFailures =
    options.loginRateLimit && typeof options.loginRateLimit.maxFailures === 'number'
      ? options.loginRateLimit.maxFailures
      : 20;
  const loginFailuresMap = new Map(); // key: `${ip}:${usernameLower}` -> number[] timestamps

  function getClientIp(req) {
    return (req.socket && req.socket.remoteAddress) || 'local';
  }

  function pruneFailures(key, now) {
    const arr = loginFailuresMap.get(key);
    if (!arr) return [];
    const recent = arr.filter((ts) => now - ts < rateLimitWindowMs);
    if (recent.length === 0) {
      loginFailuresMap.delete(key);
    } else {
      loginFailuresMap.set(key, recent);
    }
    return recent;
  }

  function isLoginRateLimited(key) {
    if (!rateLimitEnabled) return false;
    const recent = pruneFailures(key, Date.now());
    return recent.length >= rateLimitMaxFailures;
  }

  function recordLoginFailure(key) {
    if (!rateLimitEnabled) return;
    const now = Date.now();
    const recent = pruneFailures(key, now);
    recent.push(now);
    loginFailuresMap.set(key, recent);
  }

  function clearLoginFailures(key) {
    loginFailuresMap.delete(key);
  }

  const db = createDatabase(dbPath, {
    onSave: cloudStorage.isEnabled()
      ? (serialized) => {
          cloudStorage.syncDbQueued(serialized);
        }
      : null
  });
  const sessionStore = createSessionStore({ ttlMs: sessionTtlMs });

  async function handleApiRequest(req, res, pathname, method) {
    const segments = pathname.split('/').filter(Boolean); // e.g. ['api', 'auth', 'login']

    // 唯讀健康檢查端點（供雲端平台如 Render Health Check 偵測，不含任何機敏資訊）
    if (segments[1] === 'health' && segments.length === 2 && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        storage: cloudStorage.isEnabled() ? 'supabase' : 'local',
        version: '2.1'
      });
      return;
    }

    const isMutating = method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE';
    if (isMutating && !hasValidCsrfProtection(req)) {
      sendJson(res, 403, {
        ok: false,
        error: '安全性驗證失敗：缺少必要的請求標頭。'
      });
      return;
    }

    const auth = getAuthenticatedSession(req, sessionStore, db);

    // ------------------------------------------------------------------------
    // 1. 認證相關路由：/api/auth/*
    // ------------------------------------------------------------------------
    if (segments[1] === 'auth') {
      const action = segments[2];

      if (method === 'GET' && action === 'me' && segments.length === 3) {
        const school = db.getSchoolInfo();
        if (!auth) {
          sendJson(res, 200, {
            authenticated: false,
            user: null,
            school,
            demoHints: DEMO_ACCOUNTS_HINT,
            roles: ROLES,
            roleLabels: ROLE_LABELS,
            maxIdentities: MAX_IDENTITIES_PER_USER
          });
          return;
        }
        sendJson(res, 200, {
          authenticated: true,
          user: sanitizeUser(auth.user),
          school,
          demoHints: DEMO_ACCOUNTS_HINT,
          roles: ROLES,
          roleLabels: ROLE_LABELS,
          maxIdentities: MAX_IDENTITIES_PER_USER
        });
        return;
      }

      if (method === 'POST' && action === 'login' && segments.length === 3) {
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const username = typeof parsed.body.username === 'string' ? parsed.body.username.trim() : '';
        const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
        if (!username || !password) {
          sendJson(res, 400, { ok: false, error: '請輸入帳號與密碼。' });
          return;
        }

        const rateKey = `${getClientIp(req)}:${username.toLowerCase()}`;
        if (isLoginRateLimited(rateKey)) {
          sendJson(res, 429, {
            ok: false,
            error: '登入失敗次數過多，請稍候 10 分鐘後再試，或請系統管理者協助重設密碼。'
          });
          return;
        }

        const result = db.authenticate(username, password);
        if (!result || !result.ok || !result.user) {
          recordLoginFailure(rateKey);
          sendJson(res, 401, {
            ok: false,
            error: (result && result.error) || '帳號或密碼錯誤，或帳號已停用。'
          });
          return;
        }

        clearLoginFailures(rateKey);

        // 若原本有舊 Session，先銷毀防止 Session Fixation
        if (auth && auth.token) {
          sessionStore.destroy(auth.token);
        }
        const newSession = sessionStore.create(result.user.id);
        const cookieHeader = buildSessionCookie(newSession.token, { maxAgeSeconds });
        sendJson(
          res,
          200,
          { ok: true, user: sanitizeUser(result.user) },
          { 'Set-Cookie': cookieHeader }
        );
        return;
      }

      if (method === 'POST' && action === 'logout' && segments.length === 3) {
        const cookies = parseCookies(req.headers.cookie || '');
        if (cookies[SESSION_COOKIE_NAME]) {
          sessionStore.destroy(cookies[SESSION_COOKIE_NAME]);
        }
        const clearCookie = buildSessionCookie('', { clear: true });
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
        return;
      }

      if (method === 'POST' && action === 'change-password' && segments.length === 3) {
        if (!auth) {
          sendJson(res, 401, { ok: false, error: '請先登入後再修改密碼。' });
          return;
        }
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const oldPassword = typeof parsed.body.oldPassword === 'string' ? parsed.body.oldPassword : '';
        const newPassword = typeof parsed.body.newPassword === 'string' ? parsed.body.newPassword : '';
        const result = db.changeOwnPassword(auth.user.id, oldPassword, newPassword);
        if (!result || !result.ok) {
          sendJson(res, 400, {
            ok: false,
            error: (result && result.error) || '修改密碼失敗，請確認舊密碼與新密碼格式。'
          });
          return;
        }
        // 踢出該使用者所有舊 Session 並為目前裝置換發新 Session
        sessionStore.destroyAllForUser(auth.user.id);
        const rotated = sessionStore.create(auth.user.id);
        const cookieHeader = buildSessionCookie(rotated.token, { maxAgeSeconds });
        sendJson(
          res,
          200,
          { ok: true, message: '密碼已更新，其他裝置的登入狀態已自動登出。' },
          { 'Set-Cookie': cookieHeader }
        );
        return;
      }

      sendJson(res, 404, { ok: false, error: '找不到指定的認證 API。' });
      return;
    }

    // ------------------------------------------------------------------------
    // 以下所有 /api/* 路由一律需要登入
    // ------------------------------------------------------------------------
    if (!auth) {
      sendJson(res, 401, { ok: false, error: '尚未登入或登入已逾時，請重新登入。' });
      return;
    }

    const currentUser = auth.user;

    // ------------------------------------------------------------------------
    // 2. 工作台總覽：GET /api/workspace
    // ------------------------------------------------------------------------
    if (segments[1] === 'workspace' && segments.length === 2) {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: '不支援的請求方法。' });
        return;
      }

      const allDepts = db.listDepartments();
      const allUnits = db.listUnits();
      const visibleUnits = getVisibleUnits(currentUser, allUnits);
      const visibleDepts = getVisibleDepartments(currentUser, allDepts, allUnits);

      const unitsSummary = visibleUnits.map((u) => {
        const meta = u.meta || {};
        return {
          id: u.id,
          departmentId: u.departmentId,
          name: u.name,
          description: u.description || '',
          meta: {
            roleName: meta.roleName || u.name,
            outgoingUserId: meta.outgoingUserId || null,
            incomingUserId: meta.incomingUserId || null,
            outgoingPerson: meta.outgoingPerson || '',
            incomingPerson: meta.incomingPerson || '',
            handoverDate: meta.handoverDate || '',
            reviewStatus: meta.reviewStatus || 'pending',
            reviewNote: meta.reviewNote || '',
            reviewedBy: meta.reviewedBy || '',
            reviewedAt: meta.reviewedAt || ''
          },
          stats: db.computeUnitStats(u),
          permissions: {
            canEdit: canEditUnit(currentUser, u),
            canReview: canReviewUnit(currentUser, u)
          },
          updatedAt: u.updatedAt || ''
        };
      });

      const isAdminUser = canManageSystem(currentUser);
      sendJson(res, 200, {
        ok: true,
        user: sanitizeUser(currentUser),
        school: db.getSchoolInfo(),
        departments: visibleDepts,
        unitsSummary,
        usersDirectory: safePublicDirectory(db, isAdminUser),
        permissions: {
          canManageSystem: isAdminUser,
          canViewSchoolOverview: canViewSchoolOverview(currentUser)
        },
        roles: ROLES,
        roleLabels: ROLE_LABELS
      });
      return;
    }

    // ------------------------------------------------------------------------
    // 3. 單一組別業務路由：/api/units/:unitId/...
    // ------------------------------------------------------------------------
    if (segments[1] === 'units' && segments.length >= 3) {
      const unitId = decodeSegment(segments[2]);
      if (!unitId) {
        sendJson(res, 400, { ok: false, error: '無效的組別編號。' });
        return;
      }

      const unit = db.getUnitById(unitId);
      if (!unit) {
        sendJson(res, 404, { ok: false, error: '找不到指定的組別或班級。' });
        return;
      }

      // GET /api/units/:unitId
      if (segments.length === 3 && method === 'GET') {
        if (!canViewUnit(currentUser, unit)) {
          sendJson(res, 403, { ok: false, error: '權限不足：您無法查看此處組的交接資料。' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          unit,
          stats: db.computeUnitStats(unit),
          permissions: {
            canEdit: canEditUnit(currentUser, unit),
            canReview: canReviewUnit(currentUser, unit)
          }
        });
        return;
      }

      const sub = segments[3];

      // GET /api/units/:unitId/export
      if (segments.length === 4 && sub === 'export' && method === 'GET') {
        if (!canViewUnit(currentUser, unit)) {
          sendJson(res, 403, { ok: false, error: '權限不足：您無法匯出此處組的交接資料。' });
          return;
        }
        const exported = buildV1CompatibleUnitExport(unit, db.getSchoolInfo());
        sendJson(res, 200, exported, {
          'Content-Disposition': 'attachment; filename="unit-handover.json"'
        });
        return;
      }

      // GET /api/units/:unitId/attachments/:attachmentId/download（需 canViewUnit，非授權人員一律 403）
      if (
        segments.length === 6 &&
        sub === 'attachments' &&
        segments[5] === 'download' &&
        method === 'GET'
      ) {
        if (!canViewUnit(currentUser, unit)) {
          sendJson(res, 403, { ok: false, error: '權限不足：您無法下載此處組的參考附件。' });
          return;
        }
        const attachmentId = decodeSegment(segments[4]);
        if (!attachmentId) {
          sendJson(res, 400, { ok: false, error: '無效的附件編號。' });
          return;
        }
        if (typeof db.getAttachment !== 'function') {
          sendJson(res, 501, { ok: false, error: '目前資料庫模組尚未支援附件下載。' });
          return;
        }
        const attLookup = db.getAttachment(unitId, attachmentId);
        const att = attLookup && attLookup.attachment ? attLookup.attachment : attLookup;
        if (!att || !att.id) {
          sendJson(res, 404, { ok: false, error: '找不到指定的附件紀錄。' });
          return;
        }

        const storedName = typeof att.storedName === 'string' ? att.storedName.trim() : '';
        if (!storedName) {
          sendJson(res, 404, { ok: false, error: '附件儲存識別資料遺失。' });
          return;
        }
        let fileBuf = null;

        if (isMemoryDb) {
          fileBuf = memoryAttachments.get(getMemoryAttachmentKey(unitId, storedName)) || null;
          if (!fileBuf) {
            sendJson(res, 404, { ok: false, error: '找不到附件檔案內容。' });
            return;
          }
        } else {
          const targetPath = resolveUnitUploadFilePath(uploadsDir, unitId, storedName);
          if (!targetPath) {
            sendJson(res, 403, { ok: false, error: '拒絕存取不合法的附件路徑。' });
            return;
          }
          try {
            const stat = fs.statSync(targetPath);
            if (stat.isFile()) {
              fileBuf = fs.readFileSync(targetPath);
            }
          } catch {
            fileBuf = null;
          }

          if (!fileBuf && cloudStorage.isEnabled()) {
            const cloudKey = getCloudAttachmentKey(unitId, storedName);
            if (!cloudKey) {
              sendJson(res, 403, { ok: false, error: '拒絕存取不合法的雲端附件路徑。' });
              return;
            }
            try {
              fileBuf = await cloudStorage.downloadBuffer(cloudKey);
              if (fileBuf) {
                // 回補本機快取加速下次下載（失敗不影響回傳）
                try {
                  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
                  fs.writeFileSync(targetPath, fileBuf);
                } catch {
                  // ignore local cache error
                }
              }
            } catch {
              sendJson(res, 502, { ok: false, error: '自雲端儲存空間讀取附件失敗，請稍後再試。' });
              return;
            }
          }

          if (!fileBuf) {
            sendJson(res, 404, { ok: false, error: '附件檔案已遺失或無法讀取。' });
            return;
          }
        }

        const safeOriginal = sanitizeDisplayFilename(att.originalName || 'download').replace(/"/g, '_');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': fileBuf.length,
          'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(safeOriginal)}`,
          ...API_SECURITY_HEADERS
        });
        res.end(fileBuf);
        return;
      }

      // PATCH /api/units/:unitId/review（僅校長、系統管理者或該處室主任）
      if (segments.length === 4 && sub === 'review' && method === 'PATCH') {
        if (!canReviewUnit(currentUser, unit)) {
          sendJson(res, 403, {
            ok: false,
            error: '權限不足：僅限校長、系統管理者或本處室主任可進行監交核閱。'
          });
          return;
        }
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const resReview = db.updateUnitReview(unitId, {
          reviewStatus: parsed.body.reviewStatus,
          reviewNote: parsed.body.reviewNote,
          reviewedBy: currentUser.displayName || currentUser.username
        });
        respondUnitMutation(res, resReview, db, unitId);
        return;
      }

      // 以下所有組別編修路由皆強制檢查 canEditUnit
      if (!canEditUnit(currentUser, unit)) {
        sendJson(res, 403, {
          ok: false,
          error: '權限不足：非本處組人員、本處室主任、指定交接人員、校長或系統管理者不得異動此組別資料。'
        });
        return;
      }

      // PATCH /api/units/:unitId/meta
      if (segments.length === 4 && sub === 'meta' && method === 'PATCH') {
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const result = db.updateUnitMeta(unitId, parsed.body);
        respondUnitMutation(res, result, db, unitId);
        return;
      }

      // POST /api/units/:unitId/import
      if (segments.length === 4 && sub === 'import' && method === 'POST') {
        const parsed = await readJsonBody(req, IMPORT_JSON_LIMIT_BYTES);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const jsonString =
          typeof parsed.body.jsonString === 'string'
            ? parsed.body.jsonString
            : JSON.stringify(parsed.body);
        const result = db.importUnitData(unitId, jsonString);
        respondUnitMutation(res, result, db, unitId);
        return;
      }

      // POST /api/units/:unitId/preset
      if (segments.length === 4 && sub === 'preset' && method === 'POST') {
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const deptTarget =
          parsed.body.clear === true
            ? null
            : parsed.body.departmentId || unit.departmentId;
        const result = db.applyPresetToUnit(unitId, deptTarget);
        respondUnitMutation(res, result, db, unitId);
        return;
      }

      // POST /api/units/:unitId/files/parse（需 canEditUnit，JSON 上限 30MB 容納 20MB Base64）
      if (segments.length === 5 && sub === 'files' && segments[4] === 'parse' && method === 'POST') {
        const parsedBody = await readJsonBody(req, PARSE_JSON_LIMIT_BYTES);
        if (!parsedBody.ok) {
          sendJson(res, parsedBody.status, { ok: false, error: parsedBody.error });
          return;
        }

        const rawFilename = typeof parsedBody.body.filename === 'string' ? parsedBody.body.filename.trim() : '';
        if (!rawFilename) {
          sendJson(res, 400, { ok: false, error: '請提供上傳檔案的檔名（filename）。' });
          return;
        }
        const cleanFilename = sanitizeDisplayFilename(rawFilename);
        const mimeType = typeof parsedBody.body.mimeType === 'string' ? parsedBody.body.mimeType.trim() : '';
        const saveAttachment = parsedBody.body.saveAttachment !== false;

        const decoded = decodeBase64File(parsedBody.body.contentBase64);
        if (!decoded.ok) {
          sendJson(res, 400, { ok: false, error: decoded.error });
          return;
        }

        let parseResult;
        try {
          parseResult = await parseUploadedFile(decoded.buffer, cleanFilename, mimeType);
        } catch {
          sendJson(res, 400, { ok: false, error: '解析檔案時發生例外錯誤，請確認檔案未損毀。' });
          return;
        }

        if (!parseResult || !parseResult.ok) {
          sendJson(res, 400, {
            ok: false,
            error: (parseResult && parseResult.error) || '無法辨識此檔案內容。'
          });
          return;
        }

        let savedAttachment = null;
        let updatedUnit = db.getUnitById(unitId);

        if (saveAttachment && typeof db.addAttachment === 'function') {
          const safeExt = extractSafeExtension(cleanFilename);
          const storedName = `${crypto.randomUUID()}${safeExt}`;
          const memKey = getMemoryAttachmentKey(unitId, storedName);
          const suggestedCount = Array.isArray(parseResult.suggestedTasks)
            ? parseResult.suggestedTasks.length
            : 0;
          const resolvedTypeLabel =
            parseResult.fileTypeLabel ||
            getParserTypeLabel(parseResult.parserType, parseResult.ext || safeExt);

          let writtenDiskPath = null;
          let uploadedCloudKey = null;
          try {
            if (isMemoryDb) {
              memoryAttachments.set(memKey, decoded.buffer);
            } else {
              const targetPath = resolveUnitUploadFilePath(uploadsDir, unitId, storedName);
              if (!targetPath) {
                throw new Error('無效的附件儲存路徑');
              }
              fs.mkdirSync(path.dirname(targetPath), { recursive: true });
              fs.writeFileSync(targetPath, decoded.buffer);
              writtenDiskPath = targetPath;

              if (cloudStorage.isEnabled()) {
                const cloudKey = getCloudAttachmentKey(unitId, storedName);
                if (!cloudKey) {
                  throw new Error('無效的雲端附件路徑');
                }
                await cloudStorage.uploadBuffer(
                  cloudKey,
                  decoded.buffer,
                  mimeType || parseResult.mimeType || 'application/octet-stream'
                );
                uploadedCloudKey = cloudKey;
              }
            }

            const attResult = db.addAttachment(unitId, {
              originalName: cleanFilename,
              storedName,
              ext: parseResult.ext || safeExt,
              mimeType: mimeType || parseResult.mimeType || 'application/octet-stream',
              fileTypeLabel: resolvedTypeLabel,
              parserType: parseResult.parserType || '',
              size: decoded.buffer.length,
              sizeBytes: decoded.buffer.length,
              generatedCount: suggestedCount,
              extractedCount: suggestedCount,
              uploadedBy: currentUser.displayName || currentUser.username,
              uploadedById: currentUser.id
            });

            if (!attResult || attResult.ok === false) {
              if (writtenDiskPath) {
                try {
                  fs.unlinkSync(writtenDiskPath);
                } catch {
                  // ignore cleanup error
                }
              } else if (isMemoryDb) {
                memoryAttachments.delete(memKey);
              }
              if (uploadedCloudKey && cloudStorage.isEnabled()) {
                await cloudStorage.deleteObject(uploadedCloudKey).catch(() => {});
              }
              sendJson(res, 400, {
                ok: false,
                error: (attResult && attResult.error) || '儲存附件紀錄失敗。'
              });
              return;
            }

            savedAttachment = attResult.attachment || null;
            updatedUnit = attResult.unit || db.getUnitById(unitId);
          } catch {
            if (writtenDiskPath) {
              try {
                fs.unlinkSync(writtenDiskPath);
              } catch {
                // ignore cleanup error
              }
            } else if (isMemoryDb) {
              memoryAttachments.delete(memKey);
            }
            if (uploadedCloudKey && cloudStorage.isEnabled()) {
              await cloudStorage.deleteObject(uploadedCloudKey).catch(() => {});
            }
            sendJson(res, 500, { ok: false, error: '儲存上傳檔案時發生伺服器寫入錯誤。' });
            return;
          }
        }

        sendJson(res, 200, {
          ok: true,
          parseResult,
          attachment: savedAttachment,
          unit: updatedUnit
        });
        return;
      }

      // DELETE /api/units/:unitId/attachments/:attachmentId（需 canEditUnit）
      if (segments.length === 5 && sub === 'attachments' && method === 'DELETE') {
        const attachmentId = decodeSegment(segments[4]);
        if (!attachmentId) {
          sendJson(res, 400, { ok: false, error: '無效的附件編號。' });
          return;
        }
        if (typeof db.deleteAttachment !== 'function') {
          sendJson(res, 501, { ok: false, error: '目前資料庫模組尚未支援刪除附件。' });
          return;
        }
        const existingLookup =
          typeof db.getAttachment === 'function' ? db.getAttachment(unitId, attachmentId) : null;
        const existingAtt =
          existingLookup && existingLookup.attachment ? existingLookup.attachment : existingLookup;

        const delResult = db.deleteAttachment(unitId, attachmentId);
        if (!delResult || delResult.ok === false) {
          sendJson(res, (delResult && delResult.status) || 404, {
            ok: false,
            error: (delResult && delResult.error) || '找不到指定的附件紀錄。'
          });
          return;
        }

        const removedAtt =
          delResult.removed || delResult.deleted || delResult.attachment || existingAtt;
        const storedName =
          removedAtt && typeof removedAtt.storedName === 'string'
            ? removedAtt.storedName.trim()
            : '';

        if (storedName) {
          if (isMemoryDb) {
            memoryAttachments.delete(getMemoryAttachmentKey(unitId, storedName));
          } else {
            const diskFile = resolveUnitUploadFilePath(uploadsDir, unitId, storedName);
            if (diskFile) {
              try {
                fs.unlinkSync(diskFile);
              } catch {
                // 檔案若已不存在則靜默忽略
              }
            }
            if (cloudStorage.isEnabled()) {
              const cloudKey = getCloudAttachmentKey(unitId, storedName);
              if (cloudKey) {
                await cloudStorage.deleteObject(cloudKey).catch(() => {});
              }
            }
          }
        }

        const updatedUnit = delResult.unit || db.getUnitById(unitId);
        sendJson(res, 200, { ok: true, unit: updatedUnit });
        return;
      }

      // Tasks: POST /tasks, POST /tasks/batch, PATCH /tasks/:taskId, POST /tasks/:taskId/cycle, DELETE /tasks/:taskId
      if (sub === 'tasks') {
        if (segments.length === 4 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.addTask(unitId, parsed.body);
          respondUnitMutation(res, result, db, unitId, 201);
          return;
        }
        // POST /api/units/:unitId/tasks/batch（不設交接項目數量上限，Body 上限 10MB）
        if (segments.length === 5 && segments[4] === 'batch' && method === 'POST') {
          const parsed = await readJsonBody(req, BATCH_TASKS_LIMIT_BYTES);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          if (!Array.isArray(parsed.body.tasks) || parsed.body.tasks.length === 0) {
            sendJson(res, 400, { ok: false, error: '請至少勾選 1 筆要加入的交接項目。' });
            return;
          }
          if (typeof db.addTasksBatch !== 'function') {
            sendJson(res, 501, { ok: false, error: '目前資料庫模組尚未支援批次新增項目。' });
            return;
          }
          const result = db.addTasksBatch(unitId, parsed.body.tasks);
          if (!result || result.ok === false) {
            sendJson(res, (result && result.status) || 400, {
              ok: false,
              error: (result && result.error) || '批次加入交接項目失敗。'
            });
            return;
          }
          const updatedUnit = result.unit || db.getUnitById(unitId);
          const addedTasks = Array.isArray(result.addedTasks)
            ? result.addedTasks
            : Array.isArray(result.tasks)
              ? result.tasks
              : [];
          const addedCount =
            typeof result.addedCount === 'number' ? result.addedCount : addedTasks.length;
          sendJson(res, 201, {
            ok: true,
            addedCount,
            addedTasks,
            unit: updatedUnit,
            stats: db.computeUnitStats(updatedUnit)
          });
          return;
        }
        if (segments.length >= 5) {
          const taskId = decodeSegment(segments[4]);
          if (!taskId) {
            sendJson(res, 400, { ok: false, error: '無效的項目編號。' });
            return;
          }
          if (segments.length === 5 && method === 'PATCH') {
            const parsed = await readJsonBody(req);
            if (!parsed.ok) {
              sendJson(res, parsed.status, { ok: false, error: parsed.error });
              return;
            }
            const result = db.updateTask(unitId, taskId, parsed.body);
            respondUnitMutation(res, result, db, unitId);
            return;
          }
          if (segments.length === 5 && method === 'DELETE') {
            const result = db.deleteTask(unitId, taskId);
            respondUnitMutation(res, result, db, unitId);
            return;
          }
          if (segments.length === 6 && segments[5] === 'cycle' && method === 'POST') {
            const result = db.cycleTaskStatus(unitId, taskId);
            respondUnitMutation(res, result, db, unitId);
            return;
          }
        }
      }

      // Calendar: POST /calendar, DELETE /calendar/:itemId
      if (sub === 'calendar') {
        if (segments.length === 4 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.addCalendarItem(unitId, parsed.body);
          respondUnitMutation(res, result, db, unitId, 201);
          return;
        }
        if (segments.length === 5 && method === 'DELETE') {
          const itemId = decodeSegment(segments[4]);
          if (!itemId) {
            sendJson(res, 400, { ok: false, error: '無效的行事曆項目編號。' });
            return;
          }
          const result = db.deleteCalendarItem(unitId, itemId);
          respondUnitMutation(res, result, db, unitId);
          return;
        }
      }

      // Assets: POST /assets, POST /assets/:assetId/toggle, DELETE /assets/:assetId
      if (sub === 'assets') {
        if (segments.length === 4 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.addAsset(unitId, parsed.body);
          respondUnitMutation(res, result, db, unitId, 201);
          return;
        }
        if (segments.length >= 5) {
          const assetId = decodeSegment(segments[4]);
          if (!assetId) {
            sendJson(res, 400, { ok: false, error: '無效的清點項目編號。' });
            return;
          }
          if (segments.length === 5 && method === 'DELETE') {
            const result = db.deleteAsset(unitId, assetId);
            respondUnitMutation(res, result, db, unitId);
            return;
          }
          if (segments.length === 6 && segments[5] === 'toggle' && method === 'POST') {
            const result = db.toggleAssetChecked(unitId, assetId);
            respondUnitMutation(res, result, db, unitId);
            return;
          }
        }
      }

      // Contacts: POST /contacts, DELETE /contacts/:contactId
      if (sub === 'contacts') {
        if (segments.length === 4 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.addContact(unitId, parsed.body);
          respondUnitMutation(res, result, db, unitId, 201);
          return;
        }
        if (segments.length === 5 && method === 'DELETE') {
          const contactId = decodeSegment(segments[4]);
          if (!contactId) {
            sendJson(res, 400, { ok: false, error: '無效的聯絡窗口編號。' });
            return;
          }
          const result = db.deleteContact(unitId, contactId);
          respondUnitMutation(res, result, db, unitId);
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: '找不到指定的組別操作 API。' });
      return;
    }

    // ------------------------------------------------------------------------
    // 4. 系統管理者專屬 API：/api/admin/*（非 admin 一律 403）
    // ------------------------------------------------------------------------
    if (segments[1] === 'admin') {
      if (!canManageSystem(currentUser)) {
        sendJson(res, 403, {
          ok: false,
          error: '權限不足：此管理功能僅限「系統管理者」使用。'
        });
        return;
      }

      const resource = segments[2];

      // PATCH /api/admin/school
      if (resource === 'school' && segments.length === 3 && method === 'PATCH') {
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const result = db.updateSchoolInfo(parsed.body);
        if (!result || !result.ok) {
          sendJson(res, 400, {
            ok: false,
            error: (result && result.error) || '更新學校資訊失敗。'
          });
          return;
        }
        sendJson(res, 200, { ok: true, school: result.school });
        return;
      }

      // GET /api/admin/backup
      if (resource === 'backup' && segments.length === 3 && method === 'GET') {
        const backupJson = db.exportSchoolBackup();
        const bodyBuf = Buffer.from(backupJson, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': bodyBuf.length,
          'Content-Disposition': 'attachment; filename="school-handover-backup.json"',
          ...API_SECURITY_HEADERS
        });
        res.end(bodyBuf);
        return;
      }

      // POST /api/admin/restore（僅系統管理者，上限 20MB）
      if (resource === 'restore' && segments.length === 3 && method === 'POST') {
        const parsed = await readJsonBody(req, RESTORE_JSON_LIMIT_BYTES);
        if (!parsed.ok) {
          sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        if (typeof db.restoreSchoolBackup !== 'function') {
          sendJson(res, 501, { ok: false, error: '目前資料庫模組尚未支援全校備份還原。' });
          return;
        }
        const rawPayload =
          typeof parsed.body.jsonString === 'string'
            ? parsed.body.jsonString
            : parsed.body;
        const result = db.restoreSchoolBackup(rawPayload);
        if (!result || !result.ok) {
          sendJson(res, 400, {
            ok: false,
            error: (result && result.error) || '還原全校備份失敗，請確認檔案格式正確。'
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          school: result.school || db.getSchoolInfo(),
          departmentCount:
            typeof result.departmentCount === 'number'
              ? result.departmentCount
              : db.listDepartments().length,
          unitCount:
            typeof result.unitCount === 'number'
              ? result.unitCount
              : db.listUnits().length
        });
        return;
      }

      // Users: GET /users, POST /users, PATCH /users/:userId, POST /users/:userId/reset-password
      if (resource === 'users') {
        if (segments.length === 3 && method === 'GET') {
          const users = db.listUsers().map(sanitizeUser);
          sendJson(res, 200, { ok: true, users });
          return;
        }

        if (segments.length === 3 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.createUser(parsed.body);
          if (!result || !result.ok) {
            sendJson(res, 400, {
              ok: false,
              error: (result && result.error) || '建立帳號失敗。'
            });
            return;
          }
          sendJson(res, 201, { ok: true, user: sanitizeUser(result.user) });
          return;
        }

        if (segments.length >= 4) {
          const targetUserId = decodeSegment(segments[3]);
          if (!targetUserId) {
            sendJson(res, 400, { ok: false, error: '無效的使用者編號。' });
            return;
          }

          if (segments.length === 4 && method === 'PATCH') {
            const parsed = await readJsonBody(req);
            if (!parsed.ok) {
              sendJson(res, parsed.status, { ok: false, error: parsed.error });
              return;
            }
            const result = db.updateUser(targetUserId, parsed.body);
            if (!result || !result.ok) {
              sendJson(res, (result && result.status) || 400, {
                ok: false,
                error: (result && result.error) || '更新帳號資料失敗。'
              });
              return;
            }
            // 若帳號被停用，立即踢出其所有有效 Session
            if (result.user && !result.user.active) {
              sessionStore.destroyAllForUser(targetUserId);
            }
            sendJson(res, 200, { ok: true, user: sanitizeUser(result.user) });
            return;
          }

          if (segments.length === 5 && segments[4] === 'reset-password' && method === 'POST') {
            const parsed = await readJsonBody(req);
            if (!parsed.ok) {
              sendJson(res, parsed.status, { ok: false, error: parsed.error });
              return;
            }
            const newPassword = typeof parsed.body.newPassword === 'string' ? parsed.body.newPassword : '';
            const result = db.resetUserPassword(targetUserId, newPassword);
            if (!result || !result.ok) {
              sendJson(res, (result && result.status) || 400, {
                ok: false,
                error: (result && result.error) || '重設密碼失敗。'
              });
              return;
            }
            // 強制踢出被重設帳號的所有舊 Session
            sessionStore.destroyAllForUser(targetUserId);
            const extraHeaders = {};
            if (targetUserId === currentUser.id) {
              const rotated = sessionStore.create(currentUser.id);
              extraHeaders['Set-Cookie'] = buildSessionCookie(rotated.token, { maxAgeSeconds });
            }
            sendJson(
              res,
              200,
              { ok: true, message: '已成功重設密碼，並自動登出該帳號的舊登入狀態。' },
              extraHeaders
            );
            return;
          }
        }
      }

      // Units: POST /units, PATCH /units/:unitId, DELETE /units/:unitId
      if (resource === 'units') {
        if (segments.length === 3 && method === 'POST') {
          const parsed = await readJsonBody(req);
          if (!parsed.ok) {
            sendJson(res, parsed.status, { ok: false, error: parsed.error });
            return;
          }
          const result = db.createUnit(parsed.body);
          if (!result || !result.ok) {
            sendJson(res, 400, {
              ok: false,
              error: (result && result.error) || '新增組別失敗。'
            });
            return;
          }
          sendJson(res, 201, { ok: true, unit: result.unit });
          return;
        }

        if (segments.length === 4) {
          const targetUnitId = decodeSegment(segments[3]);
          if (!targetUnitId) {
            sendJson(res, 400, { ok: false, error: '無效的組別編號。' });
            return;
          }

          if (method === 'PATCH') {
            const parsed = await readJsonBody(req);
            if (!parsed.ok) {
              sendJson(res, parsed.status, { ok: false, error: parsed.error });
              return;
            }
            const result = db.updateUnitDefinition(targetUnitId, parsed.body);
            if (!result || !result.ok) {
              sendJson(res, (result && result.status) || 400, {
                ok: false,
                error: (result && result.error) || '更新組別設定失敗。'
              });
              return;
            }
            sendJson(res, 200, { ok: true, unit: result.unit });
            return;
          }

          if (method === 'DELETE') {
            const existingUnitForCleanup = db.getUnitById(targetUnitId);
            const cloudKeysToClean =
              existingUnitForCleanup && Array.isArray(existingUnitForCleanup.attachments)
                ? existingUnitForCleanup.attachments
                    .map((a) => getCloudAttachmentKey(targetUnitId, a && a.storedName))
                    .filter(Boolean)
                : [];
            const result = db.deleteUnit(targetUnitId);
            if (!result || !result.ok) {
              sendJson(res, (result && result.status) || 400, {
                ok: false,
                error: (result && result.error) || '刪除組別失敗。'
              });
              return;
            }
            // 同步清理該組已上傳附件目錄、記憶體附件或雲端附件，不留孤兒檔
            const safeUnitFolder = sanitizePathSegment(targetUnitId, 'unit');
            if (isMemoryDb) {
              const prefix = `${safeUnitFolder}/`;
              for (const key of Array.from(memoryAttachments.keys())) {
                if (key.startsWith(prefix)) {
                  memoryAttachments.delete(key);
                }
              }
            } else {
              const unitUploadDir = resolveUploadFilePath(uploadsDir, safeUnitFolder);
              if (unitUploadDir) {
                try {
                  fs.rmSync(unitUploadDir, { recursive: true, force: true });
                } catch {
                  // 目錄不存在時靜默忽略
                }
              }
              if (cloudStorage.isEnabled() && cloudKeysToClean.length > 0) {
                await Promise.all(
                  cloudKeysToClean.map((k) => cloudStorage.deleteObject(k).catch(() => {}))
                );
              }
            }
            sendJson(res, 200, { ok: true });
            return;
          }
        }
      }

      sendJson(res, 404, { ok: false, error: '找不到指定的系統管理 API。' });
      return;
    }

    sendJson(res, 404, { ok: false, error: '找不到指定的 API 路徑。' });
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = String(req.url || '/');
    const pathname = rawUrl.split('?')[0].split('#')[0];

    // API 請求分流
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      handleApiRequest(req, res, pathname, method).catch(() => {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: '伺服器內部發生非預期錯誤，請稍後再試。' });
        }
      });
      return;
    }

    // 靜態資源請求分流（僅允許 GET / HEAD + 白名單）
    if (method !== 'GET' && method !== 'HEAD') {
      sendPlainText(res, 405, 'Method Not Allowed');
      return;
    }

    const resolved = resolveSafePath(rootDir, rawUrl);
    if (!resolved.ok) {
      sendPlainText(res, resolved.status, resolved.message);
      return;
    }

    const targetPath = resolved.fullPath;
    fs.stat(targetPath, (statErr, stats) => {
      if (statErr || !stats.isFile()) {
        sendPlainText(res, 404, 'Not Found');
        return;
      }
      serveStaticFile(res, targetPath, method);
    });
  });

  // 附掛參考供進階測試觀察（不暴露外部路由）
  server.db = db;
  server.sessionStore = sessionStore;
  server.cloudStorage = cloudStorage;

  return server;
}

const isDirectRun = (() => {
  if (typeof process === 'undefined' || !process.argv[1]) {
    return false;
  }
  const resolvedArgv = path.resolve(process.argv[1]);
  if (process.platform === 'win32') {
    return resolvedArgv.toLowerCase() === __filename.toLowerCase();
  }
  return resolvedArgv === __filename;
})();

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  (async () => {
    const prep = await prepareCloudDatabase();
    const server = createServer({
      dbPath: prep.dbPath,
      cloudStorage: prep.cloudStorage
    });
    if (prep.enabled && prep.needsInitialUpload && fs.existsSync(prep.dbPath)) {
      const initialRaw = fs.readFileSync(prep.dbPath, 'utf8');
      await prep.cloudStorage.syncDbQueued(initialRaw);
      await prep.cloudStorage.flushPendingSync();
    }

    const gracefulShutdown = async () => {
      if (prep.enabled) {
        await prep.cloudStorage.flushPendingSync().catch(() => {});
      }
      server.close(() => process.exit(0));
    };
    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGINT', gracefulShutdown);

    server.listen(port, host, () => {
      // eslint-disable-next-line no-console
      console.log(`🏫 校園交接通 v2.1 伺服器已啟動：http://${host}:${port}`);
      if (prep.enabled) {
        // eslint-disable-next-line no-console
        console.log(
          `☁️ 雲端儲存模式已啟用（Supabase Private Bucket: ${prep.cloudStorage.bucket}，資料庫${prep.restored ? '已從雲端還原' : '已初始化並同步至雲端'}）。`
        );
      } else if (host === '127.0.0.1' || host === 'localhost') {
        // eslint-disable-next-line no-console
        console.log("🌐 若需開放校內其他電腦連網共用，請以 $env:HOST='0.0.0.0'; node server.mjs（macOS/Linux：HOST=0.0.0.0 node server.mjs）啟動。");
      }
      // eslint-disable-next-line no-console
      console.log('💡 請以瀏覽器開啟上述網址登入使用（按 Ctrl+C 可安全關閉伺服器）。');
    });
  })().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[校園交接通] 啟動失敗：', err && err.message ? err.message : err);
    process.exit(1);
  });
}

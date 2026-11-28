/**
 * 校園交接通 v2.0 — 密碼安全雜湊與伺服端 Session 認證模組
 * 零外部依賴，採用 Node.js 內建 crypto.scryptSync + crypto.timingSafeEqual。
 */
import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'campus_sid';

const SCRYPT_KEYLEN = 64;
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12 小時
const FORBIDDEN_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 使用隨機 16 bytes salt 與 scrypt 產生安全密碼雜湊
 * @param {string} plainPassword
 * @returns {string} `${saltHex}:${derivedKeyHex}`
 */
export function hashPassword(plainPassword) {
  if (typeof plainPassword !== 'string') {
    throw new TypeError('密碼必須為字串');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, SCRYPT_KEYLEN).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * 使用常數時間比對驗證明文密碼與儲存雜湊是否相符
 * @param {string} plainPassword
 * @param {string} storedHash
 * @returns {boolean}
 */
export function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length !== SCRYPT_KEYLEN * 2 || !/^[0-9a-f]+$/i.test(keyHex)) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(keyHex, 'hex');
    const actualBuf = crypto.scryptSync(plainPassword, salt, SCRYPT_KEYLEN);
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

/**
 * 檢核密碼強度（至少 6 碼、最多 128 碼）
 * @param {*} plainPassword
 * @returns {{ ok: boolean, error?: string }}
 */
export function validatePasswordStrength(plainPassword) {
  if (typeof plainPassword !== 'string') {
    return { ok: false, error: '密碼格式不正確，請輸入文字密碼。' };
  }
  if (plainPassword.length < 6) {
    return { ok: false, error: '密碼長度至少需要 6 個字元。' };
  }
  if (plainPassword.length > 128) {
    return { ok: false, error: '密碼長度不可超過 128 個字元。' };
  }
  return { ok: true };
}

/**
 * 建立伺服端記憶體 Session 儲存體（支援滑動展延與依使用者批次登出）
 * @param {{ ttlMs?: number }} [options]
 */
export function createSessionStore({ ttlMs = DEFAULT_TTL_MS, pruneThreshold = 100 } = {}) {
  const effectiveTtl = typeof ttlMs === 'number' && ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;
  const pruneIntervalMs = Math.min(effectiveTtl, 5 * 60 * 1000);
  const sessions = new Map();
  let lastPruneAt = Date.now();

  function pruneExpired(now = Date.now()) {
    for (const [token, entry] of sessions.entries()) {
      if (now > entry.expiresAt) {
        sessions.delete(token);
      }
    }
    lastPruneAt = now;
  }

  function create(userId) {
    const now = Date.now();
    if (sessions.size >= pruneThreshold || now - lastPruneAt >= pruneIntervalMs) {
      pruneExpired(now);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const entry = {
      token,
      userId,
      expiresAt: now + effectiveTtl
    };
    sessions.set(token, entry);
    return { ...entry };
  }

  function get(token) {
    if (typeof token !== 'string' || !token) {
      return null;
    }
    const entry = sessions.get(token);
    if (!entry) {
      return null;
    }
    const now = Date.now();
    if (now > entry.expiresAt) {
      sessions.delete(token);
      return null;
    }
    // 滑動展延有效期
    entry.expiresAt = now + effectiveTtl;
    return { ...entry };
  }

  function destroy(token) {
    if (typeof token === 'string' && token) {
      sessions.delete(token);
    }
  }

  function destroyAllForUser(userId) {
    for (const [token, entry] of sessions.entries()) {
      if (entry.userId === userId) {
        sessions.delete(token);
      }
    }
  }

  return {
    create,
    get,
    destroy,
    destroyAllForUser,
    pruneExpired
  };
}

/**
 * 安全解析 HTTP Cookie 標頭（防原型污染與非法 URI 編碼）
 * @param {string} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  const result = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return result;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const rawKey = pair.slice(0, eqIndex).trim();
    if (!rawKey || FORBIDDEN_COOKIE_KEYS.has(rawKey)) {
      continue;
    }
    const rawVal = pair.slice(eqIndex + 1).trim();
    try {
      result[rawKey] = decodeURIComponent(rawVal);
    } catch {
      result[rawKey] = rawVal;
    }
  }
  return result;
}

/**
 * 組合 HttpOnly + SameSite=Lax 的 Session Set-Cookie 標頭值
 * @param {string} token
 * @param {{ maxAgeSeconds?: number, clear?: boolean, secure?: boolean }} [options]
 * @returns {string}
 */
export function buildSessionCookie(token, { maxAgeSeconds, clear = false, secure } = {}) {
  const isSecure = typeof secure === 'boolean' ? secure : process.env.COOKIE_SECURE === '1';
  const secureFlag = isSecure ? '; Secure' : '';
  if (clear || typeof token !== 'string' || !token) {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`;
  }
  const safeToken = token.replace(/[^a-zA-Z0-9._-]/g, '');
  const maxAge =
    typeof maxAgeSeconds === 'number' && Number.isFinite(maxAgeSeconds) && maxAgeSeconds >= 0
      ? Math.floor(maxAgeSeconds)
      : Math.floor(DEFAULT_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${safeToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureFlag}`;
}

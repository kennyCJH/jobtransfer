/**
 * 校園交接通 v2.1 — 零外部依賴 Supabase Private Storage 雲端儲存客戶端
 *
 * 使用 Node.js 20+ 原生 fetch 與 Supabase Storage REST API 溝通：
 * - 僅於設定 SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY 時啟用
 * - 預設使用 Private Bucket（handover-files），外部無法直接下載，須經後端 RBAC 驗證代取
 * - 內建序列化佇列（syncDbQueued），避免高頻存檔發生競態覆寫
 */

const DEFAULT_BUCKET = 'handover-files';
const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024; // 20MB

/**
 * 自動正規化使用者從 Supabase 後台各頁面複製的網址：
 * - 移除尾端 /rest/v1、/storage/v1、/storage/v1/s3、/auth/v1
 * - 將 *.storage.supabase.co 還原為 *.supabase.co
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeSupabaseBaseUrl(rawUrl) {
  let cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  cleaned = cleaned.replace(/\/+(?:rest|storage|auth)\/v1(?:\/s3)?$/i, '');
  cleaned = cleaned.replace(/^https:\/\/([a-z0-9-]+)\.storage\.supabase\.co$/i, 'https://$1.supabase.co');
  return cleaned.replace(/\/+$/, '');
}

/**
 * 嚴格驗證並正規化物件鍵路徑，防止路徑穿越與非法字元
 * @param {string} objectPath
 * @returns {string}
 */
export function normalizeCloudObjectPath(objectPath) {
  const raw = String(objectPath || '').replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || raw.includes('\0') || raw.includes(':')) {
    throw new Error(`不合法的雲端物件路徑：${raw}`);
  }
  const segments = raw.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('雲端物件路徑不可為空。');
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.startsWith('.')) {
      throw new Error(`雲端物件路徑含禁止區段：${seg}`);
    }
  }
  return segments.join('/');
}

function encodeObjectPath(normalizedPath) {
  return normalizedPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function isSupabaseNotFoundResponse(res) {
  if (res.status === 404) return true;
  if (res.status === 400) {
    try {
      const text = await res.text();
      if (/not[_\s]?found|404/i.test(text)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 建立 Supabase Private Storage 客戶端
 * @param {{ url?: string, serviceRoleKey?: string, bucket?: string, fetchImpl?: typeof fetch }} [options]
 */
export function createCloudStorage(options = {}) {
  const rawUrl = options.url !== undefined ? options.url : process.env.SUPABASE_URL;
  const rawKey =
    options.serviceRoleKey !== undefined
      ? options.serviceRoleKey
      : process.env.SUPABASE_SERVICE_ROLE_KEY;
  const rawBucket =
    options.bucket !== undefined
      ? options.bucket
      : process.env.SUPABASE_BUCKET || DEFAULT_BUCKET;

  const baseUrl = normalizeSupabaseBaseUrl(rawUrl);
  const serviceRoleKey = String(rawKey || '').trim();
  const bucket = String(rawBucket || DEFAULT_BUCKET).trim() || DEFAULT_BUCKET;
  const fetchFn = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;

  const enabled = Boolean(baseUrl && serviceRoleKey && typeof fetchFn === 'function');

  function authHeaders(extra = {}) {
    return {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      ...extra
    };
  }

  function isEnabled() {
    return enabled;
  }

  async function ensureBucket() {
    if (!enabled) return { ok: false, skipped: true };
    const getUrl = `${baseUrl}/storage/v1/bucket/${encodeURIComponent(bucket)}`;
    const getRes = await fetchFn(getUrl, {
      method: 'GET',
      headers: authHeaders()
    });
    if (getRes.ok) {
      return { ok: true, existed: true, bucket };
    }
    const notFound = await isSupabaseNotFoundResponse(getRes);
    if (!notFound) {
      throw new Error(`檢查 Supabase Bucket 失敗（HTTP ${getRes.status}）`);
    }

    const createUrl = `${baseUrl}/storage/v1/bucket`;
    const createRes = await fetchFn(createUrl, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: bucket,
        name: bucket,
        public: false,
        file_size_limit: DEFAULT_MAX_FILE_BYTES
      })
    });
    if (!createRes.ok && createRes.status !== 409) {
      const errText = await createRes.text().catch(() => '');
      throw new Error(`建立 Supabase Private Bucket 失敗（HTTP ${createRes.status}）：${errText.slice(0, 200)}`);
    }
    return { ok: true, created: true, bucket };
  }

  async function downloadBuffer(objectPath) {
    if (!enabled) return null;
    const normalized = normalizeCloudObjectPath(objectPath);
    const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(normalized)}`;
    const res = await fetchFn(url, {
      method: 'GET',
      headers: authHeaders()
    });
    if (res.ok) {
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    }
    if (await isSupabaseNotFoundResponse(res)) {
      return null;
    }
    throw new Error(`下載雲端物件失敗（${normalized}, HTTP ${res.status}）`);
  }

  async function uploadBuffer(objectPath, buffer, contentType = 'application/octet-stream') {
    if (!enabled) return { ok: false, skipped: true };
    const normalized = normalizeCloudObjectPath(objectPath);
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(normalized)}`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': contentType || 'application/octet-stream',
        'x-upsert': 'true'
      }),
      body: buf
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`上傳雲端物件失敗（${normalized}, HTTP ${res.status}）：${errText.slice(0, 200)}`);
    }
    return { ok: true, path: normalized, size: buf.length };
  }

  async function deleteObject(objectPath) {
    if (!enabled) return { ok: false, skipped: true };
    const normalized = normalizeCloudObjectPath(objectPath);
    const url = `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(normalized)}`;
    const res = await fetchFn(url, {
      method: 'DELETE',
      headers: authHeaders()
    });
    if (res.ok || (await isSupabaseNotFoundResponse(res))) {
      return { ok: true, path: normalized };
    }
    const errText = await res.text().catch(() => '');
    throw new Error(`刪除雲端物件失敗（${normalized}, HTTP ${res.status}）：${errText.slice(0, 200)}`);
  }

  // ---- 序列化資料庫同步佇列（合併高頻寫入，確保最新狀態不漏傳） ----
  let latestDbPayload = null;
  let syncPromise = null;
  let lastSyncError = null;

  async function runDbSyncLoop() {
    while (latestDbPayload !== null) {
      const payload = latestDbPayload;
      latestDbPayload = null;
      try {
        await uploadBuffer('db/school-db.json', Buffer.from(payload, 'utf8'), 'application/json; charset=utf-8');
        lastSyncError = null;
      } catch (err) {
        lastSyncError = err;
        // eslint-disable-next-line no-console
        console.error('[校園交接通][雲端同步錯誤]', err && err.message ? err.message : err);
      }
    }
  }

  function syncDbQueued(serializedJson) {
    if (!enabled || typeof serializedJson !== 'string') {
      return Promise.resolve({ ok: false, skipped: true });
    }
    latestDbPayload = serializedJson;
    if (!syncPromise) {
      syncPromise = runDbSyncLoop().finally(() => {
        syncPromise = null;
      });
    }
    return syncPromise;
  }

  async function flushPendingSync() {
    while (syncPromise || latestDbPayload !== null) {
      if (syncPromise) {
        await syncPromise;
      } else if (latestDbPayload !== null) {
        await syncDbQueued(latestDbPayload);
      }
    }
    return { ok: lastSyncError === null, error: lastSyncError };
  }

  return {
    isEnabled,
    bucket,
    baseUrl,
    ensureBucket,
    downloadBuffer,
    uploadBuffer,
    deleteObject,
    syncDbQueued,
    flushPendingSync
  };
}

/**
 * Supabase Private Storage 雲端整合自動化測試（tests/cloud-storage.test.mjs）
 * 採無 Socket In-Process 測試框架（相容任何沙盒與 CI 環境），完整驗證真實 server.mjs + db.mjs + cloud-storage.mjs：
 * 1. 啟動自動建立 Private Bucket 與初始化 db/school-db.json 上雲
 * 2. 多同仁上傳檔案與編輯交接項目同步寫入雲端
 * 3. 模擬雲端容器重啟並清空全部本機暫存磁碟後，重啟伺服器可完整還原交接資料並經 RBAC 驗證下載原檔（非授權人員仍回 403）
 * 4. 刪除附件時同步刪除雲端物件，不留孤兒檔
 * 5. 路徑穿越防護與 /api/health 回報 storage: 'supabase'
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, prepareCloudDatabase } from '../server.mjs';
import { createCloudStorage, normalizeCloudObjectPath, normalizeSupabaseBaseUrl } from '../server/cloud-storage.mjs';

function createMockSupabaseFetch(expectedKey = 'svc-secret-123') {
  const buckets = new Map();
  const objects = new Map(); // key: `${bucket}/${objectPath}` -> { buf, contentType }

  async function fetchImpl(urlStr, opts = {}) {
    const headers = opts.headers || {};
    const auth = headers.Authorization || headers.authorization || '';
    const apikey = headers.apikey || '';
    const makeRes = (status, bodyBuf, contentType = 'application/json') => {
      const buf = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(String(bodyBuf), 'utf8');
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { 'content-type': contentType },
        async text() {
          return buf.toString('utf8');
        },
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        }
      };
    };

    if (auth !== `Bearer ${expectedKey}` || apikey !== expectedKey) {
      return makeRes(401, JSON.stringify({ error: 'unauthorized' }));
    }

    const u = new URL(urlStr);
    const urlPath = u.pathname;
    const method = (opts.method || 'GET').toUpperCase();
    const bodyBuf =
      opts.body == null
        ? Buffer.alloc(0)
        : Buffer.isBuffer(opts.body)
          ? opts.body
          : Buffer.from(String(opts.body), 'utf8');

    const getBucketMatch = /^\/storage\/v1\/bucket\/([^/]+)$/.exec(urlPath);
    if (method === 'GET' && getBucketMatch) {
      const id = decodeURIComponent(getBucketMatch[1]);
      if (buckets.has(id)) return makeRes(200, JSON.stringify(buckets.get(id)));
      return makeRes(400, JSON.stringify({ statusCode: '404', error: 'not_found', message: 'Bucket not found' }));
    }

    if (method === 'POST' && urlPath === '/storage/v1/bucket') {
      const parsed = JSON.parse(bodyBuf.toString('utf8'));
      buckets.set(parsed.id, parsed);
      return makeRes(200, JSON.stringify({ name: parsed.id }));
    }

    const objMatch = /^\/storage\/v1\/object\/([^/]+)\/(.+)$/.exec(urlPath);
    if (objMatch) {
      const bucket = decodeURIComponent(objMatch[1]);
      const objectPath = objMatch[2]
        .split('/')
        .map((s) => decodeURIComponent(s))
        .join('/');
      const fullKey = `${bucket}/${objectPath}`;

      if (method === 'POST') {
        objects.set(fullKey, {
          buf: Buffer.from(bodyBuf),
          contentType: headers['Content-Type'] || headers['content-type'] || 'application/octet-stream'
        });
        return makeRes(200, JSON.stringify({ Key: fullKey }));
      }
      if (method === 'GET') {
        const item = objects.get(fullKey);
        if (!item) {
          return makeRes(400, JSON.stringify({ statusCode: '404', error: 'not_found', message: 'Object not found' }));
        }
        return makeRes(200, item.buf, item.contentType);
      }
      if (method === 'DELETE') {
        objects.delete(fullKey);
        return makeRes(200, JSON.stringify({ message: 'Successfully deleted' }));
      }
    }

    return makeRes(404, JSON.stringify({ error: 'unknown_route', urlPath }));
  }

  return { buckets, objects, fetchImpl };
}

function invokeServer(server, method, urlPath, { cookie = '', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {
      accept: 'application/json',
      'x-requested-with': 'CampusHandover'
    };
    if (cookie) headers.cookie = cookie;

    let bodyBuf = Buffer.alloc(0);
    if (body !== null) {
      headers['content-type'] = 'application/json; charset=utf-8';
      bodyBuf = Buffer.from(JSON.stringify(body), 'utf8');
      headers['content-length'] = String(bodyBuf.length);
    }

    const req = new EventEmitter();
    req.method = method;
    req.url = urlPath;
    req.headers = headers;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.destroy = () => {};

    const resHeaders = {};
    const chunks = [];
    const res = {
      statusCode: 200,
      headersSent: false,
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      getHeader(k) {
        return resHeaders[k.toLowerCase()];
      },
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        this.headersSent = true;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
        return true;
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
        }
        this.headersSent = true;
        const buf = Buffer.concat(chunks);
        let json = null;
        try {
          json = JSON.parse(buf.toString('utf8'));
        } catch {
          json = null;
        }
        const rawSetCookie = resHeaders['set-cookie'];
        const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] || '' : rawSetCookie || '';
        resolve({
          status: this.statusCode,
          headers: resHeaders,
          buf,
          json,
          cookie: setCookie.split(';')[0] || cookie
        });
      }
    };

    try {
      server.emit('request', req, res);
      queueMicrotask(() => {
        if (bodyBuf.length > 0) req.emit('data', bodyBuf);
        req.emit('end');
      });
    } catch (err) {
      reject(err);
    }
  });
}

test('cloud-storage: Supabase 網址正規化應相容 /rest/v1、/storage/v1/s3 與 *.storage.supabase.co', () => {
  assert.equal(normalizeSupabaseBaseUrl('https://abc123.supabase.co/'), 'https://abc123.supabase.co');
  assert.equal(normalizeSupabaseBaseUrl('https://abc123.supabase.co/rest/v1'), 'https://abc123.supabase.co');
  assert.equal(normalizeSupabaseBaseUrl('https://abc123.supabase.co/rest/v1/'), 'https://abc123.supabase.co');
  assert.equal(normalizeSupabaseBaseUrl('https://abc123.storage.supabase.co/storage/v1/s3'), 'https://abc123.supabase.co');
});

test('cloud-storage: 路徑正規化應阻擋路徑穿越、空字元與冒號', () => {
  assert.equal(normalizeCloudObjectPath('uploads/unit-a/test.pdf'), 'uploads/unit-a/test.pdf');
  assert.throws(() => normalizeCloudObjectPath('../secret.json'));
  assert.throws(() => normalizeCloudObjectPath('uploads/../db/school-db.json'));
  assert.throws(() => normalizeCloudObjectPath('/leading/slash.txt'));
  assert.throws(() => normalizeCloudObjectPath('uploads/a:b.txt'));
});

test('cloud-storage: 完整實測雲端上傳、容器重啟清空本機後還原資料與 RBAC 權限下載原檔', async () => {
  const mockSupabase = createMockSupabaseFetch('svc-secret-123');
  const supabaseUrl = 'https://mock-project.supabase.co';
  const tempDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-cloud-boot1-'));
  const tempDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-cloud-boot2-'));

  try {
    // ================= 階段 1：首次冷啟動（容器 1） =================
    const cloud1 = createCloudStorage({
      url: supabaseUrl,
      serviceRoleKey: 'svc-secret-123',
      bucket: 'handover-files',
      fetchImpl: mockSupabase.fetchImpl
    });
    const prep1 = await prepareCloudDatabase({
      dbPath: path.join(tempDir1, 'school-db.json'),
      cloudStorage: cloud1
    });
    assert.equal(prep1.enabled, true);
    assert.equal(prep1.needsInitialUpload, true);
    assert.equal(mockSupabase.buckets.get('handover-files').public, false, '必須建立 Private Bucket');

    const srv1 = createServer({
      dbPath: prep1.dbPath,
      cloudStorage: cloud1,
      loginRateLimit: false
    });

    // 驗證 /api/health 回報 supabase 儲存模式
    const health = await invokeServer(srv1, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.storage, 'supabase');

    // 以教務主任登入，新增交接項目並上傳檔案（含原檔保存）
    const dirLogin = await invokeServer(srv1, 'POST', '/api/auth/login', {
      body: { username: 'director_acad', password: 'school123' }
    });
    assert.equal(dirLogin.status, 200);
    const dirCookie = dirLogin.cookie;

    const addTaskRes = await invokeServer(srv1, 'POST', '/api/units/unit-acad-teaching/tasks', {
      cookie: dirCookie,
      body: { title: '雲端持久化驗證事項', category: '文件檔案', priority: 'high' }
    });
    assert.equal(addTaskRes.status, 201);

    const sampleContent = '1. 排課表交接清冊\n2. 必做急件：期中考卷彌封移交\n';
    const uploadRes = await invokeServer(srv1, 'POST', '/api/units/unit-acad-teaching/files/parse', {
      cookie: dirCookie,
      body: {
        filename: '115排課交接.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from(sampleContent, 'utf8').toString('base64'),
        saveAttachment: true
      }
    });
    assert.equal(uploadRes.status, 200);
    assert.ok(uploadRes.json.attachment && uploadRes.json.attachment.id);
    const attachmentId = uploadRes.json.attachment.id;
    const storedName = uploadRes.json.attachment.storedName;

    // 確認所有背景同步落雲完成
    const flushed = await cloud1.flushPendingSync();
    assert.equal(flushed.ok, true);
    assert.ok(mockSupabase.objects.has('handover-files/db/school-db.json'), '資料庫應已同步上雲');
    assert.ok(
      mockSupabase.objects.has(`handover-files/uploads/unit-acad-teaching/${storedName}`),
      '上傳原檔應已存於雲端 Private Bucket'
    );

    // 完全刪除容器 1 的本機磁碟（模擬 Render Free 休眠重啟／重新部署）
    fs.rmSync(tempDir1, { recursive: true, force: true });

    // ================= 階段 2：全新空容器冷啟動（容器 2） =================
    const cloud2 = createCloudStorage({
      url: supabaseUrl,
      serviceRoleKey: 'svc-secret-123',
      bucket: 'handover-files',
      fetchImpl: mockSupabase.fetchImpl
    });
    const prep2 = await prepareCloudDatabase({
      dbPath: path.join(tempDir2, 'school-db.json'),
      cloudStorage: cloud2
    });
    assert.equal(prep2.restored, true, '應自動從 Supabase 還原資料庫');

    const srv2 = createServer({
      dbPath: prep2.dbPath,
      cloudStorage: cloud2,
      loginRateLimit: false
    });

    // 同仁 A（雙重身份組長 chief_dual，具備 unit-acad-teaching 權限）登入並下載容器 1 上傳的原檔
    const chiefLogin = await invokeServer(srv2, 'POST', '/api/auth/login', {
      body: { username: 'chief_dual', password: 'school123' }
    });
    assert.equal(chiefLogin.status, 200);

    const unitAfterReboot = await invokeServer(srv2, 'GET', '/api/units/unit-acad-teaching', {
      cookie: chiefLogin.cookie
    });
    assert.equal(unitAfterReboot.status, 200);
    assert.ok(
      unitAfterReboot.json.unit.tasks.some((t) => t.title === '雲端持久化驗證事項'),
      '重啟後交接項目應完整保留'
    );

    const dlAuthorized = await invokeServer(
      srv2,
      'GET',
      `/api/units/unit-acad-teaching/attachments/${attachmentId}/download`,
      { cookie: chiefLogin.cookie }
    );
    assert.equal(dlAuthorized.status, 200, '授權同仁應能從雲端取回原檔');
    assert.equal(dlAuthorized.buf.toString('utf8'), sampleContent, '下載內容應與原檔位元組完全一致');

    // 非授權同仁（附設幼兒園教保組長 teacher_kinder）嘗試下載教務處附件必須被 RBAC 擋下 (403)
    const kinderLogin = await invokeServer(srv2, 'POST', '/api/auth/login', {
      body: { username: 'teacher_kinder', password: 'school123' }
    });
    assert.equal(kinderLogin.status, 200);
    const dlForbidden = await invokeServer(
      srv2,
      'GET',
      `/api/units/unit-acad-teaching/attachments/${attachmentId}/download`,
      { cookie: kinderLogin.cookie }
    );
    assert.equal(dlForbidden.status, 403, '非授權同仁嚴禁下載他處室雲端附件');

    // 刪除附件應同步刪除雲端物件
    const delAtt = await invokeServer(
      srv2,
      'DELETE',
      `/api/units/unit-acad-teaching/attachments/${attachmentId}`,
      { cookie: chiefLogin.cookie }
    );
    assert.equal(delAtt.status, 200);
    await cloud2.flushPendingSync();
    assert.equal(
      mockSupabase.objects.has(`handover-files/uploads/unit-acad-teaching/${storedName}`),
      false,
      '刪除附件後應一併刪除雲端物件'
    );
  } finally {
    fs.rmSync(tempDir1, { recursive: true, force: true });
    fs.rmSync(tempDir2, { recursive: true, force: true });
  }
});

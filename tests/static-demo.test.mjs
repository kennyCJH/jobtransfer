/**
 * GitHub Pages 靜態公開體驗模式自動化測試（tests/static-demo.test.mjs）
 * 驗證：
 * 1. 於 *.github.io 主機自動啟用靜態體驗模式，不發送任何後端 fetch 即可登入、查詢與寫入
 * 2. RBAC 權限隔離（雙重身份組長僅能看到所屬 2 組，存取未授權組別回 403，且 usersDirectory 不暴露 identities）
 * 3. 資料變更持久保存於 localStorage，重載模擬瀏覽器後仍存在
 * 4. 自訂靜態網域收到 404 HTML 時自動無縫降級為靜態體驗模式
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), '..');

function createBrowserEnv({ hostname = 'kennycjh.github.io', search = '', fetchImpl = null, storageMap = new Map() } = {}) {
  const localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  };

  let fetchCalls = 0;
  const sandbox = {
    console,
    localStorage,
    TextDecoder,
    Buffer,
    location: {
      protocol: 'https:',
      hostname,
      search,
      href: `https://${hostname}/jobtransfer/${search}`
    },
    fetch: async (...args) => {
      fetchCalls += 1;
      if (fetchImpl) return fetchImpl(...args);
      throw new Error('靜態模式不應呼叫外部 fetch');
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of ['js/templates.js', 'js/store.js', 'js/api.js']) {
    const code = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  return {
    api: sandbox.HandoverAPI,
    storageMap,
    getFetchCalls: () => fetchCalls
  };
}

test('Static Demo Mode: GitHub Pages 網域自動啟用、支援登入、雙重身份隔離、CRUD 與 localStorage 持久化', async () => {
  const sharedStorage = new Map();
  const env1 = createBrowserEnv({ hostname: 'kennycjh.github.io', storageMap: sharedStorage });

  assert.equal(env1.api.isStaticDemoMode(), true);

  // 1. 初始未登入 getMe，應回傳 6 組示範帳號且完全不呼叫 fetch
  const me0 = await env1.api.getMe();
  assert.equal(me0.authenticated, false);
  assert.equal(me0.staticDemoMode, true);
  assert.equal(me0.demoHints.length, 6);
  assert.equal(env1.getFetchCalls(), 0);

  // 2. 以雙重身份組長 chief_dual 登入
  const loginRes = await env1.api.login('chief_dual', 'school123');
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.user.username, 'chief_dual');
  assert.equal('demoSecret' in loginRes.user, false, '不可外洩密碼欄位');

  // 3. 驗證工作台 RBAC 隔離：僅可見 2 個所屬組別，且非 admin 的 usersDirectory 不含 identities
  const ws = await env1.api.getWorkspace();
  assert.equal(ws.unitsSummary.length, 2);
  assert.equal(ws.permissions.canManageSystem, false);
  assert.equal(ws.usersDirectory.every((u) => !('identities' in u)), true);

  // 4. 越權存取未授權組別與管理 API 必須拒絕 (403)
  await assert.rejects(() => env1.api.getUnit('unit-principal-office'), (err) => err.status === 403);
  await assert.rejects(() => env1.api.listUsers(), (err) => err.status === 403);

  // 5. 於所屬組別新增交接項目並切換進度
  const addRes = await env1.api.addTask('unit-acad-teaching', {
    title: 'GitHub Pages 公開體驗測試項目',
    category: '例行業務',
    priority: 'high'
  });
  assert.equal(addRes.ok, true);
  const createdTask = addRes.unit.tasks.find((t) => t.title === 'GitHub Pages 公開體驗測試項目');
  assert.ok(createdTask);

  const cycleRes = await env1.api.cycleTask('unit-acad-teaching', createdTask.id);
  assert.equal(cycleRes.unit.tasks.find((t) => t.id === createdTask.id).status, 'doing');

  // 6. 模擬重新整理頁面（共用同一個 localStorage）：登入狀態與新增項目都應保留
  const env2 = createBrowserEnv({ hostname: 'kennycjh.github.io', storageMap: sharedStorage });
  const meAfterReload = await env2.api.getMe();
  assert.equal(meAfterReload.authenticated, true);
  assert.equal(meAfterReload.user.username, 'chief_dual');
  const unitAfterReload = await env2.api.getUnit('unit-acad-teaching');
  assert.equal(
    unitAfterReload.unit.tasks.find((t) => t.id === createdTask.id).status,
    'doing'
  );
  assert.equal(env2.getFetchCalls(), 0);
});

test('Static Demo Mode: 自訂靜態網域收到 404 HTML 時應自動降級為靜態體驗模式', async () => {
  const env = createBrowserEnv({
    hostname: 'handover.example.edu.tw',
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      text: async () => '<!DOCTYPE html><html><body>404 Not Found</body></html>'
    })
  });

  assert.equal(env.api.isStaticDemoMode(), false);
  const me = await env.api.getMe();
  assert.equal(me.staticDemoMode, true);
  assert.equal(env.api.isStaticDemoMode(), true);
  assert.equal(env.getFetchCalls(), 1);

  const adminLogin = await env.api.login('admin', 'admin123');
  assert.equal(adminLogin.ok, true);
  const ws = await env.api.getWorkspace();
  assert.equal(ws.departments.length, 7);
  assert.equal(ws.unitsSummary.length, 24);
  assert.equal(ws.permissions.canManageSystem, true);
});

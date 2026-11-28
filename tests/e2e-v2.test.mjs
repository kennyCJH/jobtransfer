/**
 * 校園交接通 v2.0 — 零依賴全端端對端 QA 測試套件 (tests/e2e-v2.test.mjs)
 *
 * 覆蓋範圍：
 * 1. 靜態白名單、Content-Type、安全標頭與路徑穿越／敏感檔案嚴格阻擋 (403)
 * 2. 認證、Session Cookie (HttpOnly; SameSite=Lax)、密碼變更生命週期、CSRF (403) 與速率限制 (429)
 * 3. 五級角色隔離（admin / principal / director / section_chief / teacher）× 雙重身份 × 交接人員動態授權
 * 4. 學校兩層大架構（6 大處室含「輔導處/室」無舊稱殘留）、組別維護、全校備份／還原、暫存檔持久化、最後管理者保護與即時踢出
 * 5. 前端 DOM ID 100% 完整性、Script 順序、無外部 CDN、列印 CSS 修正、HandoverUI XSS 防護、雙重身份徽章、A4 簽收單與 VM 全端貫通
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import { createServer, resolveSafePath } from '../server.mjs';
import { SESSION_COOKIE_NAME } from '../server/auth.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// ============================================================================
// 工具 1：全端 HTTP 測試執行器（優先真實 loopback TCP/HTTP，沙盒受限時自動降級直呼 handler）
// ============================================================================

function parseHttpHeaders(lines) {
  const headers = {};
  const setCookies = [];
  for (let i = 1; i < lines.length; i += 1) {
    const idx = lines[i].indexOf(':');
    if (idx === -1) continue;
    const key = lines[i].slice(0, idx).trim().toLowerCase();
    const val = lines[i].slice(idx + 1).trim();
    if (key === 'set-cookie') {
      setCookies.push(val);
      headers['set-cookie'] = setCookies;
    } else {
      headers[key] = val;
    }
  }
  return { headers, setCookies };
}

/**
 * 原生 TCP/HTTP 請求（保留未經正規化的原始 path，以便真實測試 /../secret 與 ::$DATA）
 */
function rawHttpRequest(port, method, rawPath, reqHeaders = {}, body = null) {
  return new Promise((resolve, reject) => {
    const bodyBuf =
      body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), 'utf8');

    const headerLines = [
      `${method} ${rawPath} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: close'
    ];

    const normalizedHeaderKeys = new Set();
    for (const [k, v] of Object.entries(reqHeaders || {})) {
      if (v === undefined || v === null) continue;
      normalizedHeaderKeys.add(k.toLowerCase());
      headerLines.push(`${k}: ${v}`);
    }
    if (bodyBuf && !normalizedHeaderKeys.has('content-length')) {
      headerLines.push(`Content-Length: ${bodyBuf.length}`);
    }

    const headBuf = Buffer.from(`${headerLines.join('\r\n')}\r\n\r\n`, 'utf8');
    const payloadBuf = bodyBuf ? Buffer.concat([headBuf, bodyBuf]) : headBuf;

    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(payloadBuf);
    });

    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('end', () => {
      const raw = Buffer.concat(chunks);
      const headerEnd = raw.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        reject(new Error('Invalid HTTP response received'));
        return;
      }
      const headerText = raw.slice(0, headerEnd).toString('utf8');
      const bodyBuffer = raw.slice(headerEnd + 4);
      const lines = headerText.split('\r\n');
      const statusMatch = lines[0].match(/^HTTP\/\d\.\d\s+(\d{3})/);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      const { headers, setCookies } = parseHttpHeaders(lines);

      const text = bodyBuffer.toString('utf8');
      let json = null;
      if ((headers['content-type'] || '').includes('application/json') && text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }

      resolve({
        statusCode,
        headers,
        setCookies,
        body: text,
        bodyLength: bodyBuffer.length,
        json
      });
    });
  });
}

/**
 * 當沙盒環境禁止 socket listen / connect (EPERM / EACCES) 時的備援：
 * 直接對 http.Server 觸發 'request' 事件，完整覆蓋 server.mjs 所有路由、Cookie、Body 與檔案讀取流程。
 */
function invokeServerHandler(server, method, rawPath, reqHeaders = {}, body = null) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = rawPath;
    req.headers = { host: '127.0.0.1' };
    for (const [k, v] of Object.entries(reqHeaders || {})) {
      if (v !== undefined && v !== null) {
        req.headers[k.toLowerCase()] = String(v);
      }
    }
    req.socket = { remoteAddress: '127.0.0.1' };
    req.resume = () => {};

    const bodyBuf =
      body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), 'utf8');

    const chunks = [];
    let statusCode = 200;
    const headers = {};
    const setCookies = [];

    const res = new EventEmitter();
    res.headersSent = false;

    const recordHeader = (k, v) => {
      const lower = k.toLowerCase();
      if (lower === 'set-cookie') {
        const list = Array.isArray(v) ? v.map(String) : [String(v)];
        setCookies.push(...list);
        headers['set-cookie'] = setCookies;
      } else {
        headers[lower] = String(v);
      }
    };

    res.writeHead = (code, hdrs) => {
      statusCode = code;
      res.headersSent = true;
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) {
          recordHeader(k, v);
        }
      }
      return res;
    };
    res.setHeader = (k, v) => {
      recordHeader(k, v);
    };
    res.write = (chunk) => {
      res.headersSent = true;
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return true;
    };
    res.end = (chunk) => {
      res.headersSent = true;
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const bodyBuffer = Buffer.concat(chunks);
      const text = bodyBuffer.toString('utf8');
      let json = null;
      if ((headers['content-type'] || '').includes('application/json') && text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      resolve({
        statusCode,
        headers,
        setCookies,
        body: text,
        bodyLength: bodyBuffer.length,
        json
      });
    };

    server.emit('request', req, res);

    setImmediate(() => {
      if (bodyBuf && bodyBuf.length > 0) {
        req.emit('data', bodyBuf);
      }
      req.emit('end');
    });
  });
}

async function createServerHarness(serverOptions = {}) {
  const server = createServer({
    rootDir: ROOT_DIR,
    dbPath: ':memory:',
    ...serverOptions
  });

  let mode = 'loopback';
  let port = null;

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    port = server.address().port;

    // 探測 loopback connect 是否受沙盒限制
    await new Promise((resolve, reject) => {
      const probe = net.createConnection({ host: '127.0.0.1', port }, () => {
        probe.destroy();
        resolve();
      });
      probe.once('error', (err) => {
        probe.destroy();
        reject(err);
      });
    });
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      mode = 'in-memory';
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    } else {
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
      throw err;
    }
  }

  async function sendRaw(method, rawPath, headers = {}, body = null) {
    if (mode === 'loopback') {
      return rawHttpRequest(port, method, rawPath, headers, body);
    }
    return invokeServerHandler(server, method, rawPath, headers, body);
  }

  function createClient() {
    const cookieJar = new Map();

    function applySetCookies(setCookies = []) {
      for (const line of setCookies) {
        const parts = String(line).split(';').map((p) => p.trim());
        const eqIdx = parts[0].indexOf('=');
        if (eqIdx <= 0) continue;
        const name = parts[0].slice(0, eqIdx).trim();
        const val = parts[0].slice(eqIdx + 1).trim();
        const maxAgeZero = parts.some((p) => /^max-age=0$/i.test(p));
        if (maxAgeZero || val === '') {
          cookieJar.delete(name);
        } else {
          cookieJar.set(name, val);
        }
      }
    }

    function buildCookieHeader() {
      if (cookieJar.size === 0) return '';
      return Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    async function request(method, rawPath, { headers = {}, body = null, rawJson = false } = {}) {
      const mergedHeaders = { ...headers };
      const cookieStr = buildCookieHeader();
      if (cookieStr && !Object.keys(mergedHeaders).some((k) => k.toLowerCase() === 'cookie')) {
        mergedHeaders.Cookie = cookieStr;
      }

      let bodyStr = body;
      if (body !== null && body !== undefined && typeof body === 'object' && !Buffer.isBuffer(body) && !rawJson) {
        bodyStr = JSON.stringify(body);
        if (!Object.keys(mergedHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          mergedHeaders['Content-Type'] = 'application/json; charset=utf-8';
        }
      }

      const res = await sendRaw(method, rawPath, mergedHeaders, bodyStr);
      applySetCookies(res.setCookies);
      return res;
    }

    return {
      cookieJar,
      getCookie(name) {
        return cookieJar.get(name);
      },
      setCookie(name, value) {
        cookieJar.set(name, value);
      },
      clearCookies() {
        cookieJar.clear();
      },
      raw: request,
      get(urlPath, headers = {}) {
        return request('GET', urlPath, {
          headers: { Accept: 'application/json', 'X-Requested-With': 'CampusHandover', ...headers }
        });
      },
      post(urlPath, body = {}, headers = {}) {
        return request('POST', urlPath, {
          body,
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'CampusHandover',
            'Content-Type': 'application/json; charset=utf-8',
            ...headers
          }
        });
      },
      patch(urlPath, body = {}, headers = {}) {
        return request('PATCH', urlPath, {
          body,
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'CampusHandover',
            'Content-Type': 'application/json; charset=utf-8',
            ...headers
          }
        });
      },
      del(urlPath, headers = {}) {
        return request('DELETE', urlPath, {
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'CampusHandover',
            ...headers
          }
        });
      },
      async login(username, password) {
        return this.post('/api/auth/login', { username, password });
      },
      async logout() {
        return this.post('/api/auth/logout', {});
      }
    };
  }

  return {
    mode,
    server,
    sendRaw,
    createClient,
    async close() {
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  };
}

function assertNoPasswordHashLeak(res, label = '') {
  assert.doesNotMatch(
    res.body || '',
    /passwordHash/i,
    `${label} 回應中絕不可出現 passwordHash`
  );
}

// ============================================================================
// 工具 2：輕量級模擬 DOM 與隔離 node:vm 瀏覽器沙盒（載入真實 index.html 與 js/*.js）
// ============================================================================

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(attrString) {
  const attrs = new Map();
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    attrs.set(name, decodeHtmlEntities(val));
  }
  return attrs;
}

class MockClassList {
  constructor(el) {
    this._el = el;
    this._set = new Set();
  }
  _syncFromString(str) {
    this._set.clear();
    String(str || '')
      .split(/\s+/)
      .filter(Boolean)
      .forEach((c) => this._set.add(c));
  }
  add(...names) {
    names.forEach((n) => n && this._set.add(n));
  }
  remove(...names) {
    names.forEach((n) => this._set.delete(n));
  }
  contains(name) {
    return this._set.has(name);
  }
  toggle(name, force) {
    if (force === true) {
      this._set.add(name);
      return true;
    }
    if (force === false) {
      this._set.delete(name);
      return false;
    }
    if (this._set.has(name)) {
      this._set.delete(name);
      return false;
    }
    this._set.add(name);
    return true;
  }
  toString() {
    return Array.from(this._set).join(' ');
  }
}

class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.classList = new MockClassList(this);
    this.style = {};
    this._listeners = new Map();
    this._innerHTML = '';
    this._textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.required = false;
    this.files = [];
  }

  get id() {
    return this.attributes.get('id') || '';
  }
  set id(val) {
    this.attributes.set('id', String(val || ''));
    if (this.ownerDocument && val) {
      this.ownerDocument._idMap.set(String(val), this);
    }
  }

  get className() {
    return this.classList.toString();
  }
  set className(val) {
    this.classList._syncFromString(val);
    this.attributes.set('class', this.classList.toString());
  }

  get hidden() {
    return this.attributes.has('hidden');
  }
  set hidden(val) {
    if (val) {
      this.attributes.set('hidden', '');
    } else {
      this.attributes.delete('hidden');
    }
  }

  get textContent() {
    if (this.children.length > 0 && !this._textContent) {
      return this.children.map((c) => c.textContent).join('');
    }
    return this._textContent;
  }
  set textContent(val) {
    this._textContent = String(val === null || val === undefined ? '' : val);
    this._innerHTML = '';
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(html) {
    this._innerHTML = String(html === null || html === undefined ? '' : html);
    this._textContent = '';
    this.children = [];
    buildNodesFromHtml(this._innerHTML, this, this.ownerDocument);
    if (this.tagName === 'SELECT') {
      const options = this.querySelectorAll('option');
      const selectedOpt = options.find((o) => o.attributes.has('selected')) || options[0];
      this.value = selectedOpt ? selectedOpt.getAttribute('value') || '' : '';
    }
  }

  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    const str = String(value === undefined ? '' : value);
    this.attributes.set(key, str);
    if (key === 'id' && this.ownerDocument && str) {
      this.ownerDocument._idMap.set(str, this);
    } else if (key === 'class') {
      this.classList._syncFromString(str);
    } else if (key === 'value') {
      this.value = str;
    } else if (key === 'checked') {
      this.checked = true;
    } else if (key === 'disabled') {
      this.disabled = true;
    }
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    if (key === 'class') return this.classList.toString() || null;
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }

  removeAttribute(name) {
    const key = String(name).toLowerCase();
    this.attributes.delete(key);
    if (key === 'disabled') this.disabled = false;
    if (key === 'checked') this.checked = false;
  }

  appendChild(child) {
    if (!child) return child;
    child.parentNode = this;
    this.children.push(child);
    if (child.id && this.ownerDocument) {
      this.ownerDocument._idMap.set(child.id, child);
    }
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  focus() {}
  select() {}

  reset() {
    this.querySelectorAll('input, textarea, select').forEach((el) => {
      if (el.tagName === 'INPUT' && (el.getAttribute('type') === 'checkbox' || el.getAttribute('type') === 'radio')) {
        el.checked = el.attributes.has('checked');
      } else if (el.tagName === 'SELECT') {
        const opts = el.querySelectorAll('option');
        const sel = opts.find((o) => o.attributes.has('selected')) || opts[0];
        el.value = sel ? sel.getAttribute('value') || '' : '';
      } else {
        el.value = '';
      }
    });
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(fn);
  }

  dispatchEvent(evt) {
    const event = evt || {};
    event.target = event.target || this;
    event.preventDefault = event.preventDefault || (() => { event.defaultPrevented = true; });
    event.stopPropagation = event.stopPropagation || (() => { event._stopped = true; });

    let node = this;
    while (node) {
      const list = node._listeners && node._listeners.get(event.type);
      if (list) {
        for (const fn of list) {
          fn.call(node, event);
        }
      }
      if (event._stopped) break;
      node = node.parentNode || (node !== this.ownerDocument ? this.ownerDocument : null);
    }
  }

  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }

  matches(selector) {
    const sel = String(selector || '').trim();
    if (!sel) return false;
    if (sel.includes(',')) {
      return sel.split(',').some((part) => this.matches(part.trim()));
    }
    if (sel.startsWith('#')) {
      return this.id === sel.slice(1);
    }
    if (sel.startsWith('.')) {
      return this.classList.contains(sel.slice(1));
    }
    const attrEq = sel.match(/^\[([^=\]]+)=["']?([^"'\]]+)["']?\]$/);
    if (attrEq) {
      return this.getAttribute(attrEq[1]) === attrEq[2];
    }
    const attrHas = sel.match(/^\[([^\]]+)\]$/);
    if (attrHas) {
      return this.attributes.has(attrHas[1].toLowerCase());
    }
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }

  closest(selector) {
    let cur = this;
    while (cur && cur !== this.ownerDocument) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function buildNodesFromHtml(html, rootContainer, doc) {
  const cleaned = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const tokenRe = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
  const stack = [rootContainer];
  let match;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, closing, rawTag, rawAttrs, textChunk] = match;
    if (textChunk !== undefined) {
      const parent = stack[stack.length - 1];
      if (parent && textChunk) {
        parent._textContent += decodeHtmlEntities(textChunk);
      }
      continue;
    }

    const tag = rawTag.toLowerCase();
    if (closing) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName.toLowerCase() === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const el = new MockElement(tag, doc);
    const attrs = parseAttributes(rawAttrs || '');
    for (const [k, v] of attrs.entries()) {
      el.setAttribute(k, v);
    }

    const parent = stack[stack.length - 1];
    parent.appendChild(el);

    const selfClosing = /\/\s*$/.test(rawAttrs || '') || VOID_TAGS.has(tag);
    if (!selfClosing) {
      stack.push(el);
    }
  }
}

class MockDocument {
  constructor(html) {
    this._idMap = new Map();
    this._listeners = new Map();
    this.readyState = 'complete';
    this.body = new MockElement('body', this);
    const bodyMatch = String(html || '').match(/<body[^>]*>([\s\S]*)<\/body>/i);
    buildNodesFromHtml(bodyMatch ? bodyMatch[1] : html, this.body, this);
  }
  getElementById(id) {
    return this._idMap.get(String(id)) || null;
  }
  querySelector(sel) {
    return this.body.querySelector(sel);
  }
  querySelectorAll(sel) {
    return this.body.querySelectorAll(sel);
  }
  createElement(tag) {
    return new MockElement(tag, this);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(fn);
  }
  execCommand() {
    return true;
  }
}

function flushMicrotasks(rounds = 12) {
  return new Promise((resolve) => {
    let left = rounds;
    const step = () => {
      left -= 1;
      if (left <= 0) resolve();
      else setImmediate(step);
    };
    setImmediate(step);
  });
}

function createFrontendVmSandbox({ harnessClient = null } = {}) {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const document = new MockDocument(html);
  const printCalls = [];

  const sandboxFetch = async (url, options = {}) => {
    if (!harnessClient) {
      throw new Error('No harnessClient wired into sandbox');
    }
    const method = (options.method || 'GET').toUpperCase();
    const res = await harnessClient.raw(method, url, {
      headers: options.headers || {},
      body: options.body !== undefined ? options.body : null,
      rawJson: true
    });
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      async text() {
        return res.body;
      }
    };
  };

  const sandbox = {
    console,
    URL,
    Blob: class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts && opts.type;
      }
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    document,
    navigator: {
      clipboard: {
        writeText: async () => {}
      }
    },
    location: {
      protocol: 'http:',
      href: 'http://127.0.0.1:3000/'
    },
    fetch: sandboxFetch,
    confirm: () => true,
    alert: () => {},
    print: () => {
      printCalls.push(Date.now());
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);

  function loadScripts(scriptFiles) {
    for (const rel of scriptFiles) {
      const code = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      vm.runInContext(code, ctx, { filename: rel });
    }
  }

  return { sandbox, ctx, document, printCalls, loadScripts };
}

// ============================================================================
// 測試組 1：靜態白名單、Content-Type 與安全標頭（含嚴格 403 阻擋）
// ============================================================================

test('E2E-1: 靜態資源白名單回傳 200 + 正確 Content-Type + 安全標頭，並嚴格阻擋所有非白名單與攻擊路徑', async () => {
  const harness = await createServerHarness();
  try {
    // 1. 白名單靜態資源驗證
    const allowedAssets = [
      { path: '/', contentType: /text\/html/i, snippet: '校園交接通' },
      { path: '/index.html', contentType: /text\/html/i, snippet: '<!DOCTYPE html>' },
      { path: '/styles/main.css', contentType: /text\/css/i, snippet: '#view-unit:not([hidden])' },
      { path: '/js/templates.js', contentType: /application\/javascript/i, snippet: 'HandoverTemplates' },
      { path: '/js/store.js', contentType: /application\/javascript/i, snippet: 'HandoverStore' },
      { path: '/js/api.js', contentType: /application\/javascript/i, snippet: 'HandoverAPI' },
      { path: '/js/ui.js', contentType: /application\/javascript/i, snippet: 'HandoverUI' },
      { path: '/js/app.js', contentType: /application\/javascript/i, snippet: 'initApp' }
    ];

    for (const asset of allowedAssets) {
      const res = await harness.sendRaw('GET', asset.path);
      assert.equal(res.statusCode, 200, `${asset.path} 應回傳 200`);
      assert.match(res.headers['content-type'] || '', asset.contentType, `${asset.path} Content-Type 錯誤`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${asset.path} 缺少 nosniff`);
      assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN', `${asset.path} 缺少 SAMEORIGIN`);
      assert.equal(res.headers['referrer-policy'], 'no-referrer', `${asset.path} 缺少 Referrer-Policy`);
      assert.ok(res.body.includes(asset.snippet), `${asset.path} 內容應包含 ${asset.snippet}`);
    }

    // HEAD 請求應回傳 200 且無 body
    const headRes = await harness.sendRaw('HEAD', '/');
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.bodyLength, 0);

    // 2. 嚴格阻擋敏感檔案與路徑穿越（全數 403）
    const forbiddenPaths = [
      '/data/school-db.json',
      '/server/auth.mjs',
      '/server/db.mjs',
      '/server/rbac.mjs',
      '/server/seed.mjs',
      '/server.mjs',
      '/../secret',
      '/%2e%2e/server.mjs',
      '/.git/config',
      '/index.html::$DATA',
      '/docs/SPEC.md',
      '/tests/e2e-v2.test.mjs'
    ];

    for (const badPath of forbiddenPaths) {
      const res = await harness.sendRaw('GET', badPath);
      assert.equal(res.statusCode, 403, `攻擊／敏感路徑 ${badPath} 必須回傳 403，實際為 ${res.statusCode}`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }

    // 亦直接驗證 resolveSafePath 函式本身
    assert.equal(resolveSafePath(ROOT_DIR, '/data/school-db.json').status, 403);
    assert.equal(resolveSafePath(ROOT_DIR, '/index.html::$DATA').status, 403);
    assert.equal(resolveSafePath(ROOT_DIR, '/../secret').status, 403);

    // 3. 白名單目錄下不存在檔案回 404，靜態路由非 GET/HEAD 回 405
    const notFoundRes = await harness.sendRaw('GET', '/js/does-not-exist.js');
    assert.equal(notFoundRes.statusCode, 404);

    const methodNotAllowed = await harness.sendRaw('POST', '/index.html');
    assert.equal(methodNotAllowed.statusCode, 405);
  } finally {
    await harness.close();
  }
});

// ============================================================================
// 測試組 2：認證、密碼生命週期、CSRF 防護與登入速率限制
// ============================================================================

test('E2E-2: 未登入 401、CSRF 403、HttpOnly Cookie、改密碼踢出舊 Session、登出失效與 429 速率限制', async () => {
  const harness = await createServerHarness();
  try {
    const anon = harness.createClient();

    // 1. 未登入 GET /api/auth/me 應回 200 authenticated:false，且絕不含 passwordHash
    const meAnon = await anon.get('/api/auth/me');
    assert.equal(meAnon.statusCode, 200);
    assert.equal(meAnon.json.authenticated, false);
    assert.equal(meAnon.json.user, null);
    assert.ok(Array.isArray(meAnon.json.demoHints) && meAnon.json.demoHints.length === 6);
    assert.equal(meAnon.headers['cache-control'], 'no-store');
    assertNoPasswordHashLeak(meAnon, 'GET /api/auth/me');

    // 2. 未登入存取所有受保護 API 一律 401
    const protectedEndpoints = [
      ['GET', '/api/workspace'],
      ['GET', '/api/units/unit-acad-teaching'],
      ['PATCH', '/api/units/unit-acad-teaching/meta'],
      ['GET', '/api/admin/users'],
      ['POST', '/api/admin/users'],
      ['POST', '/api/auth/change-password']
    ];
    for (const [m, p] of protectedEndpoints) {
      const res = await anon.raw(m, p, {
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'CampusHandover' },
        body: m === 'GET' ? null : '{}'
      });
      assert.equal(res.statusCode, 401, `未登入存取 ${m} ${p} 應回 401`);
    }

    // 3. CSRF 防護：帶 text/plain 且無 X-Requested-With 發 POST /api/auth/login 必須回 403
    const csrfRes = await anon.raw('POST', '/api/auth/login', {
      headers: { 'Content-Type': 'text/plain; charset=application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
      rawJson: true
    });
    assert.equal(csrfRes.statusCode, 403, '缺少 JSON Content-Type 與 X-Requested-With 應被 CSRF 防護擋下回 403');
    assert.equal(csrfRes.json.ok, false);

    // 4. 正常帳號密碼登入：取得 HttpOnly; SameSite=Lax Cookie 且絕不含 passwordHash
    const deviceA = harness.createClient();
    const deviceB = harness.createClient();

    const loginA = await deviceA.login('teacher_kinder', 'school123');
    assert.equal(loginA.statusCode, 200);
    assert.equal(loginA.json.ok, true);
    assert.equal(loginA.json.user.username, 'teacher_kinder');
    assertNoPasswordHashLeak(loginA, 'POST /api/auth/login');

    assert.ok(loginA.setCookies.length >= 1, '登入應回傳 Set-Cookie');
    const cookieLine = loginA.setCookies[0];
    assert.match(cookieLine, new RegExp(`^${SESSION_COOKIE_NAME}=[a-f0-9]+`, 'i'));
    assert.match(cookieLine, /HttpOnly/i);
    assert.match(cookieLine, /SameSite=Lax/i);

    const oldTokenA = deviceA.getCookie(SESSION_COOKIE_NAME);
    assert.ok(oldTokenA, 'Client 應儲存有效 Session Token');

    // 裝置 B 也以同帳號登入（模擬多裝置舊 Session）
    const loginB = await deviceB.login('teacher_kinder', 'school123');
    assert.equal(loginB.statusCode, 200);
    assert.equal((await deviceB.get('/api/workspace')).statusCode, 200);

    // 5. 使用者自行修改密碼：錯舊密碼失敗、短新密碼失敗、正確舊密碼成功
    const wrongOldRes = await deviceA.post('/api/auth/change-password', {
      oldPassword: 'wrong-password',
      newPassword: 'newPassword123'
    });
    assert.equal(wrongOldRes.statusCode, 400);
    assert.equal(wrongOldRes.json.ok, false);

    const shortNewRes = await deviceA.post('/api/auth/change-password', {
      oldPassword: 'school123',
      newPassword: '123'
    });
    assert.equal(shortNewRes.statusCode, 400);
    assert.equal(shortNewRes.json.ok, false);

    const changeOkRes = await deviceA.post('/api/auth/change-password', {
      oldPassword: 'school123',
      newPassword: 'NewKinderPass!2026'
    });
    assert.equal(changeOkRes.statusCode, 200);
    assert.equal(changeOkRes.json.ok, true);
    assertNoPasswordHashLeak(changeOkRes, 'POST /api/auth/change-password');

    // 換發後裝置 A 取得新 Token 且仍可正常存取
    const newTokenA = deviceA.getCookie(SESSION_COOKIE_NAME);
    assert.ok(newTokenA && newTokenA !== oldTokenA, '改密碼後應輪換 Session Token');
    assert.equal((await deviceA.get('/api/workspace')).statusCode, 200);

    // 裝置 B（舊 Session）與裝置 A 原本的舊 Token 皆必須立刻失效 (401)
    const deviceBWs = await deviceB.get('/api/workspace');
    assert.equal(deviceBWs.statusCode, 401, '修改密碼後其他裝置舊 Session 必須立刻失效');

    const replayOldA = harness.createClient();
    replayOldA.setCookie(SESSION_COOKIE_NAME, oldTokenA);
    assert.equal((await replayOldA.get('/api/workspace')).statusCode, 401, '修改密碼前之舊 Token 必須立刻失效');

    // 舊密碼登入失敗，新密碼登入成功
    const freshClient = harness.createClient();
    const oldPwdLogin = await freshClient.login('teacher_kinder', 'school123');
    assert.equal(oldPwdLogin.statusCode, 401, '改密碼後舊密碼必須無法登入');

    const newPwdLogin = await freshClient.login('teacher_kinder', 'NewKinderPass!2026');
    assert.equal(newPwdLogin.statusCode, 200, '新密碼應可正常登入');
    assertNoPasswordHashLeak(newPwdLogin, 're-login with new password');

    // 6. 登出後 Session 立刻失效（重放登出前 Cookie 回 401）
    const tokenBeforeLogout = freshClient.getCookie(SESSION_COOKIE_NAME);
    const logoutRes = await freshClient.logout();
    assert.equal(logoutRes.statusCode, 200);
    assert.match(logoutRes.setCookies[0] || '', /Max-Age=0/i);

    const replayAfterLogout = harness.createClient();
    replayAfterLogout.setCookie(SESSION_COOKIE_NAME, tokenBeforeLogout);
    const afterLogoutWs = await replayAfterLogout.get('/api/workspace');
    assert.equal(afterLogoutWs.statusCode, 401, '登出後舊 Session 必須立刻失效回 401');

    // 7. 登入速率限制：連續錯誤密碼超過上限後觸發 429（使用獨立低門檻實例加速驗證 + 驗證不誤傷其他帳號）
    const rateHarness = await createServerHarness({
      loginRateLimit: { windowMs: 60_000, maxFailures: 5 }
    });
    try {
      const attacker = rateHarness.createClient();
      for (let i = 1; i <= 5; i += 1) {
        const failRes = await attacker.login('principal', `bad-pass-${i}`);
        assert.equal(failRes.statusCode, 401, `第 ${i} 次失敗應為 401`);
      }
      // 第 6 次即使輸入正確密碼，也應被 429 速率限制阻擋
      const blockedRes = await attacker.login('principal', 'school123');
      assert.equal(blockedRes.statusCode, 429, '連續失敗達上限後必須觸發 429');
      assert.equal(blockedRes.json.ok, false);

      // 不影響同一 IP 下其他正常帳號登入
      const otherUserRes = await attacker.login('admin', 'admin123');
      assert.equal(otherUserRes.statusCode, 200, '速率限制應依 IP+帳號隔離，不阻擋其他帳號');
    } finally {
      await rateHarness.close();
    }
  } finally {
    await harness.close();
  }
});

// ============================================================================
// 測試組 3：五級角色隔離 × 雙重身份 × 交接人員動態授權全旅程
// ============================================================================

test('E2E-3A: 系統管理者建立「雙重身份」帳號，驗證嚴格隔離與 usersDirectory 不洩漏 identities', async () => {
  const harness = await createServerHarness();
  try {
    const admin = harness.createClient();
    assert.equal((await admin.login('admin', 'admin123')).statusCode, 200);

    // 確認 admin 的 /api/workspace 中 usersDirectory 可見 identities（供系統管理使用）
    const adminWs = await admin.get('/api/workspace');
    assert.equal(adminWs.statusCode, 200);
    assert.equal(adminWs.json.permissions.canManageSystem, true);
    assertNoPasswordHashLeak(adminWs, 'admin GET /api/workspace');
    assert.ok(
      Array.isArray(adminWs.json.usersDirectory[0].identities),
      '系統管理者工作台可取得 identities 供管理介面顯示'
    );

    // 建立新帳號並賦予雙重身份：總務處事務組長 + 附設幼兒園主任
    const createRes = await admin.post('/api/admin/users', {
      username: 'dual_gen_kinder',
      displayName: '吳雙職事務幼教組長',
      password: 'DualUser2026',
      active: true,
      identities: [
        { role: 'section_chief', departmentId: 'dept-general', unitId: 'unit-gen-affairs' },
        { role: 'section_chief', departmentId: 'dept-kindergarten', unitId: 'unit-kinder-director' }
      ]
    });
    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.json.ok, true);
    assert.equal(createRes.json.user.identities.length, 2);
    assertNoPasswordHashLeak(createRes, 'POST /api/admin/users');

    // 以新建立的雙重身份帳號登入驗證
    const dualUser = harness.createClient();
    const dualLogin = await dualUser.login('dual_gen_kinder', 'DualUser2026');
    assert.equal(dualLogin.statusCode, 200);
    assertNoPasswordHashLeak(dualLogin, 'dual user login');

    const dualWs = await dualUser.get('/api/workspace');
    assert.equal(dualWs.statusCode, 200);
    assertNoPasswordHashLeak(dualWs, 'dual user workspace');
    assert.equal(dualWs.json.permissions.canManageSystem, false);
    assert.equal(dualWs.json.permissions.canViewSchoolOverview, false);

    // 只看得到這 2 個組別與 2 個對應處室
    const visibleUnitIds = dualWs.json.unitsSummary.map((u) => u.id).sort();
    assert.deepEqual(visibleUnitIds, ['unit-gen-affairs', 'unit-kinder-director']);

    const visibleDeptIds = dualWs.json.departments.map((d) => d.id).sort();
    assert.deepEqual(visibleDeptIds, ['dept-general', 'dept-kindergarten']);

    // 嚴格驗證：非管理者呼叫 /api/workspace 時，usersDirectory 絕不可洩漏 identities 欄位
    assert.ok(dualWs.json.usersDirectory.length >= 7);
    for (const entry of dualWs.json.usersDirectory) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(entry, 'identities'),
        false,
        `一般使用者的 usersDirectory 不可洩漏 ${entry.username} 的 identities`
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(entry, 'passwordHash'),
        false,
        'usersDirectory 絕不可含 passwordHash'
      );
    }

    // 本身兩個組別皆可讀取與新增交接項目，但不可核閱
    for (const allowedId of ['unit-gen-affairs', 'unit-kinder-director']) {
      const getOk = await dualUser.get(`/api/units/${allowedId}`);
      assert.equal(getOk.statusCode, 200);
      assert.equal(getOk.json.permissions.canEdit, true);
      assert.equal(getOk.json.permissions.canReview, false);

      const addOk = await dualUser.post(`/api/units/${allowedId}/tasks`, {
        title: `雙職測試項目-${allowedId}`,
        category: '例行業務',
        priority: 'high'
      });
      assert.equal(addOk.statusCode, 201);

      const reviewDenied = await dualUser.patch(`/api/units/${allowedId}/review`, {
        reviewStatus: 'reviewed',
        reviewNote: '組長不可自行核閱'
      });
      assert.equal(reviewDenied.statusCode, 403);
    }

    // 嘗試存取未授權處組（輔導處/室、教務處、總務處文書組）一律 403
    const forbiddenUnits = ['unit-couns-guidance', 'unit-acad-teaching', 'unit-gen-docs'];
    for (const forbiddenId of forbiddenUnits) {
      assert.equal((await dualUser.get(`/api/units/${forbiddenId}`)).statusCode, 403, `讀取 ${forbiddenId} 應 403`);
      assert.equal(
        (await dualUser.post(`/api/units/${forbiddenId}/tasks`, { title: '越權新增' })).statusCode,
        403,
        `新增 ${forbiddenId} 任務應 403`
      );
      assert.equal(
        (await dualUser.patch(`/api/units/${forbiddenId}/meta`, { notes: '越權修改' })).statusCode,
        403,
        `修改 ${forbiddenId} meta 應 403`
      );
      assert.equal(
        (await dualUser.patch(`/api/units/${forbiddenId}/review`, { reviewStatus: 'reviewed' })).statusCode,
        403,
        `核閱 ${forbiddenId} 應 403`
      );
    }

    // 無法存取系統管理 API
    assert.equal((await dualUser.get('/api/admin/users')).statusCode, 403);
  } finally {
    await harness.close();
  }
});

test('E2E-3B: 交接人員動態授權（指派教保組長為教務處課程發展組長 incomingUserId，立即獲增刪權但不可越組與不可核閱）', async () => {
  const harness = await createServerHarness();
  try {
    const directorAcad = harness.createClient();
    const teacherKinder = harness.createClient();

    assert.equal((await directorAcad.login('director_acad', 'school123')).statusCode, 200);
    assert.equal((await teacherKinder.login('teacher_kinder', 'school123')).statusCode, 200);

    // 指派前：teacher_kinder 無法讀取教務處課程發展組長
    assert.equal((await teacherKinder.get('/api/units/unit-acad-curriculum')).statusCode, 403);

    // 教務主任將 teacher_kinder (user-teacher-kinder) 指派為課程發展組長接任人
    const assignRes = await directorAcad.patch('/api/units/unit-acad-curriculum/meta', {
      incomingUserId: 'user-teacher-kinder'
    });
    assert.equal(assignRes.statusCode, 200);
    assert.equal(assignRes.json.unit.meta.incomingUserId, 'user-teacher-kinder');
    assert.equal(assignRes.json.unit.meta.incomingPerson, '附設幼兒園教保組長');

    // 指派後：teacher_kinder 工作台立刻可見「教務處－課程發展組長」與原本的「附設幼兒園－教保組長」
    const ws = await teacherKinder.get('/api/workspace');
    assert.equal(ws.statusCode, 200);
    const unitIds = ws.json.unitsSummary.map((u) => u.id).sort();
    assert.deepEqual(unitIds, ['unit-acad-curriculum', 'unit-kinder-care']);

    // 立即獲得課程發展組檢視與增刪交接項目權限
    const regGet = await teacherKinder.get('/api/units/unit-acad-curriculum');
    assert.equal(regGet.statusCode, 200);
    assert.equal(regGet.json.permissions.canEdit, true);
    assert.equal(regGet.json.permissions.canReview, false);

    const addTaskRes = await teacherKinder.post('/api/units/unit-acad-curriculum/tasks', {
      title: '接任人新增：核對115學年度課程計畫備查版',
      category: '文件檔案',
      priority: 'high'
    });
    assert.equal(addTaskRes.statusCode, 201);
    const createdTask = addTaskRes.json.unit.tasks.find((t) => t.title === '接任人新增：核對115學年度課程計畫備查版');
    assert.ok(createdTask);

    const cycleRes = await teacherKinder.post(`/api/units/unit-acad-curriculum/tasks/${createdTask.id}/cycle`, {});
    assert.equal(cycleRes.statusCode, 200);
    const cycled = cycleRes.json.unit.tasks.find((t) => t.id === createdTask.id);
    assert.equal(cycled.status, 'doing');

    const delRes = await teacherKinder.del(`/api/units/unit-acad-curriculum/tasks/${createdTask.id}`);
    assert.equal(delRes.statusCode, 200);
    assert.equal(
      delRes.json.unit.tasks.some((t) => t.id === createdTask.id),
      false
    );

    // 仍無法存取同處室其他組別「教務處－教學研究組長」，也無法呼叫 PATCH /review
    assert.equal((await teacherKinder.get('/api/units/unit-acad-teaching')).statusCode, 403);
    assert.equal(
      (await teacherKinder.post('/api/units/unit-acad-teaching/tasks', { title: '不可越組' })).statusCode,
      403
    );
    assert.equal(
      (await teacherKinder.patch('/api/units/unit-acad-curriculum/review', {
        reviewStatus: 'reviewed',
        reviewNote: '接任人不得自行核閱'
      })).statusCode,
      403
    );
  } finally {
    await harness.close();
  }
});

test('E2E-3C & 3D: 教務主任本處室隔離與核閱、校長全校 6 大處室（含輔導處/室無舊稱殘留）總覽與核閱但隔離 /api/admin/*', async () => {
  const harness = await createServerHarness();
  try {
    // --- 教務主任 (director_acad) ---
    const director = harness.createClient();
    assert.equal((await director.login('director_acad', 'school123')).statusCode, 200);

    const dirWs = await director.get('/api/workspace');
    assert.equal(dirWs.statusCode, 200);
    assert.equal(dirWs.json.permissions.canViewSchoolOverview, true);
    assert.equal(dirWs.json.permissions.canManageSystem, false);
    assert.deepEqual(
      dirWs.json.departments.map((d) => d.id),
      ['dept-academic']
    );
    assert.deepEqual(
      dirWs.json.unitsSummary.map((u) => u.id).sort(),
      [
        'unit-acad-advisory',
        'unit-acad-curriculum',
        'unit-acad-digital',
        'unit-acad-director',
        'unit-acad-resource',
        'unit-acad-teaching'
      ]
    );

    // 教務主任可對教務處組別新增、刪除與監交核閱
    const dirAdd = await director.post('/api/units/unit-acad-teaching/tasks', {
      title: '教務主任補充：排課原則審核',
      priority: 'high'
    });
    assert.equal(dirAdd.statusCode, 201);
    const addedId = dirAdd.json.unit.tasks.find((t) => t.title === '教務主任補充：排課原則審核').id;

    const dirReview = await director.patch('/api/units/unit-acad-teaching/review', {
      reviewStatus: 'reviewed',
      reviewNote: '教務處教學研究組清冊完整，核閱通過。'
    });
    assert.equal(dirReview.statusCode, 200);
    assert.equal(dirReview.json.unit.meta.reviewStatus, 'reviewed');
    assert.equal(dirReview.json.unit.meta.reviewedBy, '教務主任');

    assert.equal((await director.del(`/api/units/unit-acad-teaching/tasks/${addedId}`)).statusCode, 200);

    // 教務主任跨處室（輔導處/室、總務處）與系統管理 API 全數 403
    assert.equal((await director.get('/api/units/unit-couns-guidance')).statusCode, 403);
    assert.equal((await director.get('/api/units/unit-gen-affairs')).statusCode, 403);
    assert.equal(
      (await director.patch('/api/units/unit-couns-guidance/review', { reviewStatus: 'reviewed' })).statusCode,
      403
    );
    assert.equal((await director.get('/api/admin/users')).statusCode, 403);
    assert.equal((await director.post('/api/admin/units', { departmentId: 'dept-academic', name: 'X' })).statusCode, 403);
    assert.equal((await director.get('/api/admin/backup')).statusCode, 403);

    // --- 校長 (principal) ---
    const principal = harness.createClient();
    assert.equal((await principal.login('principal', 'school123')).statusCode, 200);

    const prinWs = await principal.get('/api/workspace');
    assert.equal(prinWs.statusCode, 200);
    assert.equal(prinWs.json.permissions.canViewSchoolOverview, true);
    assert.equal(prinWs.json.permissions.canManageSystem, false);
    assert.equal(prinWs.json.departments.length, 7, '校長應看到全校 7 大處室（含校長室）');
    assert.equal(prinWs.json.unitsSummary.length, 24, '校長應看到全校 24 個預設組別');

    // 驗證「校長室（校長）」與「輔導處（含特教組長）」存在且無舊稱殘留
    const principalDept = prinWs.json.departments.find((d) => d.id === 'dept-principal');
    assert.ok(principalDept && principalDept.name === '校長室', '必須存在校長室');
    const principalUnit = await principal.get('/api/units/unit-principal-office');
    assert.equal(principalUnit.statusCode, 200);
    assert.equal(principalUnit.json.unit.name, '校長');

    const counselingDept = prinWs.json.departments.find((d) => d.id === 'dept-counseling');
    assert.ok(counselingDept, '必須存在 dept-counseling');
    assert.equal(counselingDept.name, '輔導處');
    const specialUnit = await principal.get('/api/units/unit-couns-special');
    assert.equal(specialUnit.statusCode, 200);
    assert.equal(specialUnit.json.unit.name, '特教組長');

    assert.doesNotMatch(
      JSON.stringify({ departments: prinWs.json.departments, unitsSummary: prinWs.json.unitsSummary }),
      /輔導室|輔導處\/室/,
      '全校處室與組別總覽絕不可殘留舊稱「輔導室」或「輔導處/室」'
    );

    // 校長可查看並監交核閱輔導處組別，亦可於必要時增刪業務資料
    const counsGet = await principal.get('/api/units/unit-couns-guidance');
    assert.equal(counsGet.statusCode, 200);
    assert.doesNotMatch(counsGet.body, /輔導室|輔導處\/室/, '輔導處詳細內容不應殘留舊稱');

    const prinReview = await principal.patch('/api/units/unit-couns-guidance/review', {
      reviewStatus: 'reviewed',
      reviewNote: '陳校長監交確認，保密個案已當面點交上鎖。'
    });
    assert.equal(prinReview.statusCode, 200);
    assert.equal(prinReview.json.unit.meta.reviewStatus, 'reviewed');
    assert.equal(prinReview.json.unit.meta.reviewedBy, '蘭潭國小校長');

    const prinAdd = await principal.post('/api/units/unit-couns-guidance/tasks', {
      title: '校長指示：確認特教轉銜會議紀錄',
      priority: 'normal'
    });
    assert.equal(prinAdd.statusCode, 201);
    const prinTaskId = prinAdd.json.unit.tasks.find((t) => t.title === '校長指示：確認特教轉銜會議紀錄').id;
    assert.equal((await principal.del(`/api/units/unit-couns-guidance/tasks/${prinTaskId}`)).statusCode, 200);

    // 校長不可存取系統管理中心專屬 API（嚴格隔離）
    assert.equal((await principal.get('/api/admin/users')).statusCode, 403);
    assert.equal((await principal.post('/api/admin/users', { username: 'x', displayName: 'x', password: 'password1', identities: [] })).statusCode, 403);
    assert.equal((await principal.get('/api/admin/backup')).statusCode, 403);
    assert.equal((await principal.post('/api/admin/restore', {})).statusCode, 403);
    assert.equal((await principal.patch('/api/admin/school', { name: '篡改校名' })).statusCode, 403);
  } finally {
    await harness.close();
  }
});

test('E2E-3E: 系統管理者組別維護、全校備份與還原、暫存檔持久化、保護最後管理者、重設密碼與停用即時踢出 Session', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-handover-e2e-'));
  const tempDbPath = path.join(tempDir, 'test-school-db.json');

  const harness = await createServerHarness({ dbPath: tempDbPath });
  try {
    const admin = harness.createClient();
    assert.equal((await admin.login('admin', 'admin123')).statusCode, 200);

    // 1. 在「輔導處/室」底下新增自訂組別「特教資源班」（帶入預設清單）並更名
    const createUnitRes = await admin.post('/api/admin/units', {
      departmentId: 'dept-counseling',
      name: '特教資源班',
      description: '校內資源班個別化教育計畫與特教教材教具交接',
      usePreset: true
    });
    assert.equal(createUnitRes.statusCode, 201);
    const customUnitId = createUnitRes.json.unit.id;
    assert.equal(createUnitRes.json.unit.departmentId, 'dept-counseling');
    assert.ok(createUnitRes.json.unit.tasks.length > 0, 'usePreset:true 應自動帶入輔導處/室預設任務');

    const renameUnitRes = await admin.patch(`/api/admin/units/${customUnitId}`, {
      name: '特教資源班（115學年）',
      description: '資源班個別化教學與評量交接'
    });
    assert.equal(renameUnitRes.statusCode, 200);
    assert.equal(renameUnitRes.json.unit.name, '特教資源班（115學年）');

    // 2. 下載全校備份，驗證不含 passwordHash 且包含新建更名後的組別
    const backupRes = await admin.get('/api/admin/backup');
    assert.equal(backupRes.statusCode, 200);
    assertNoPasswordHashLeak(backupRes, 'GET /api/admin/backup');
    const backupObj = JSON.parse(backupRes.body);
    assert.equal(backupObj.schemaVersion, 2);
    assert.ok(backupObj.units.some((u) => u.id === customUnitId && u.name === '特教資源班（115學年）'));
    const backupJsonString = backupRes.body;

    // 3. 製造資料異動（改校名 + 刪除自訂組別），再透過 POST /api/admin/restore 完整還原
    assert.equal(
      (await admin.patch('/api/admin/school', { name: '臨時變更測試校名', academicYear: '119學年度' })).statusCode,
      200
    );
    assert.equal((await admin.del(`/api/admin/units/${customUnitId}`)).statusCode, 200);
    assert.equal((await admin.get(`/api/units/${customUnitId}`)).statusCode, 404);

    const restoreRes = await admin.post('/api/admin/restore', { jsonString: backupJsonString });
    assert.equal(restoreRes.statusCode, 200);
    assert.equal(restoreRes.json.ok, true);
    assert.equal(restoreRes.json.school.name, backupObj.school.name);
    assert.equal(restoreRes.json.departmentCount, 7);

    // 驗證還原後組別完整回來
    const restoredUnitGet = await admin.get(`/api/units/${customUnitId}`);
    assert.equal(restoredUnitGet.statusCode, 200);
    assert.equal(restoredUnitGet.json.unit.name, '特教資源班（115學年）');

    // 驗證還原後現有帳號密碼仍可正常登入
    const checkPrincipal = harness.createClient();
    assert.equal((await checkPrincipal.login('principal', 'school123')).statusCode, 200);

    // 4. 保護最後一位系統管理者（不可停用或降級）
    const disableLastAdmin = await admin.patch('/api/admin/users/user-admin', {
      active: false
    });
    assert.equal(disableLastAdmin.statusCode, 400, '不可停用最後一位啟用中的系統管理者');
    assert.equal(disableLastAdmin.json.ok, false);

    const demoteLastAdmin = await admin.patch('/api/admin/users/user-admin', {
      identities: [{ role: 'principal', departmentId: null, unitId: null }]
    });
    assert.equal(demoteLastAdmin.statusCode, 400, '不可降級最後一位啟用中的系統管理者');
    assert.equal(demoteLastAdmin.json.ok, false);

    // 5. 重設密碼與停用帳號立刻踢出舊 Session
    const chiefClient = harness.createClient();
    assert.equal((await chiefClient.login('chief_dual', 'school123')).statusCode, 200);
    assert.equal((await chiefClient.get('/api/workspace')).statusCode, 200);

    // 管理者重設 chief_dual 密碼
    const resetPwdRes = await admin.post('/api/admin/users/user-chief-dual/reset-password', {
      newPassword: 'ResetByAdmin#2026'
    });
    assert.equal(resetPwdRes.statusCode, 200);

    // chief_dual 舊 Session 立刻被踢出 (401)
    assert.equal(
      (await chiefClient.get('/api/workspace')).statusCode,
      401,
      '管理者重設密碼後應立即踢出目標帳號舊 Session'
    );
    // 舊密碼失敗、新密碼登入成功
    assert.equal((await chiefClient.login('chief_dual', 'school123')).statusCode, 401);
    assert.equal((await chiefClient.login('chief_dual', 'ResetByAdmin#2026')).statusCode, 200);
    assert.equal((await chiefClient.get('/api/workspace')).statusCode, 200);

    // 管理者停用 chief_dual 帳號 -> 剛剛登入的 Session 立刻失效 (401)，且無法再登入
    const disableChiefRes = await admin.patch('/api/admin/users/user-chief-dual', {
      active: false
    });
    assert.equal(disableChiefRes.statusCode, 200);
    assert.equal(disableChiefRes.json.user.active, false);

    assert.equal(
      (await chiefClient.get('/api/workspace')).statusCode,
      401,
      '停用帳號後應立即踢出其所有有效 Session'
    );
    assert.equal(
      (await chiefClient.login('chief_dual', 'ResetByAdmin#2026')).statusCode,
      401,
      '已停用帳號不可再次登入'
    );

    // 6. 確認暫存檔 dbPath 真實寫入磁碟，重啟新 server 實例後資料與重設後狀態持久存在
    assert.ok(fs.existsSync(tempDbPath), '暫存檔資料庫應已落盤');
    const harness2 = await createServerHarness({ dbPath: tempDbPath });
    try {
      const admin2 = harness2.createClient();
      assert.equal((await admin2.login('admin', 'admin123')).statusCode, 200);
      const persistedUnit = await admin2.get(`/api/units/${customUnitId}`);
      assert.equal(persistedUnit.statusCode, 200);
      assert.equal(persistedUnit.json.unit.name, '特教資源班（115學年）');

      // 確認被停用狀態亦已持久化
      const chief2 = harness2.createClient();
      assert.equal((await chief2.login('chief_dual', 'ResetByAdmin#2026')).statusCode, 401);
    } finally {
      await harness2.close();
    }
  } finally {
    await harness.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 測試組 4：前端 DOM 完整性、Script 順序、無外部 CDN、XSS 防護、雙重身份與 A4 簽收單
// ============================================================================

test('E2E-4A: index.html 載入順序、無 type=module、無外部 CDN、列印 CSS 修正、無「輔導室」殘留與 100% DOM ID 對應', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const mainCss = fs.readFileSync(path.join(ROOT_DIR, 'styles/main.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'js/app.js'), 'utf8');
  const uiJs = fs.readFileSync(path.join(ROOT_DIR, 'js/ui.js'), 'utf8');
  const templatesJs = fs.readFileSync(path.join(ROOT_DIR, 'js/templates.js'), 'utf8');

  // 1. 驗證 <script> 載入順序嚴格為 templates.js -> store.js -> api.js -> ui.js -> app.js 且無 type="module"
  const scriptMatches = Array.from(indexHtml.matchAll(/<script\b([^>]*)>/gi));
  const scriptSrcs = scriptMatches.map((m) => {
    const attrs = m[1];
    assert.doesNotMatch(attrs, /type\s*=\s*["']?module["']?/i, 'index.html 不可使用 type="module"');
    const srcMatch = attrs.match(/src\s*=\s*["']([^"']+)["']/i);
    assert.ok(srcMatch, '所有 <script> 標籤應為本機 src');
    return srcMatch[1];
  });
  assert.deepEqual(scriptSrcs, [
    'js/templates.js',
    'js/store.js',
    'js/api.js',
    'js/ui.js',
    'js/app.js'
  ]);

  // 2. 驗證無外部 CDN 資源
  const externalResourcePattern = /https?:\/\/[^\s"'<>]*(cdn|unpkg|jsdelivr|googleapis|gstatic|cdnjs|cloudflare|bootstrap|fontawesome)/i;
  for (const [name, content] of [
    ['index.html', indexHtml],
    ['styles/main.css', mainCss],
    ['js/api.js', fs.readFileSync(path.join(ROOT_DIR, 'js/api.js'), 'utf8')],
    ['js/ui.js', uiJs],
    ['js/app.js', appJs]
  ]) {
    assert.doesNotMatch(content, externalResourcePattern, `${name} 不可引用外部 CDN`);
  }
  const linkHrefs = Array.from(indexHtml.matchAll(/<link\b[^>]*href\s*=\s*["']([^"']+)["']/gi)).map((m) => m[1]);
  for (const href of linkHrefs) {
    assert.doesNotMatch(href, /^https?:\/\//i, `<link href="${href}"> 必須為本機相對路徑`);
  }

  // 3. 驗證 styles/main.css 含 #view-unit:not([hidden]) 列印修正
  assert.match(mainCss, /@media\s+print/, 'styles/main.css 必須包含 @media print');
  assert.match(mainCss, /#view-unit:not\(\[hidden\]\)/, 'styles/main.css 必須包含 #view-unit:not([hidden]) 列印修正');
  assert.match(mainCss, /#view-unit\[hidden\]/, 'styles/main.css 必須包含 #view-unit[hidden] 隱藏規則');

  // 4. 驗證前端與範本無舊稱「輔導室」殘留（僅允許「輔導處/室」）
  for (const [name, content] of [
    ['index.html', indexHtml],
    ['js/templates.js', templatesJs],
    ['js/ui.js', uiJs],
    ['js/app.js', appJs]
  ]) {
    assert.doesNotMatch(content, /輔導室/, `${name} 不可殘留舊稱「輔導室」，應統一為「輔導處/室」`);
  }

  // 5. 靜態掃描 js/app.js 與 js/ui.js 參照的所有 DOM ID 在 index.html 100% 存在
  const htmlIds = new Set(Array.from(indexHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)).map((m) => m[1]));
  const referencedIds = new Set();

  // 直接字面量 document.getElementById('...')
  for (const src of [appJs, uiJs]) {
    for (const m of src.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      referencedIds.add(m[1]);
    }
    // 常見 helper：setText('...') / setVal('...') / openModal('...') / closeModal('...')
    for (const m of src.matchAll(/\b(?:setText|setVal|openModal|closeModal)\(\s*['"]([^'"]+)['"]/g)) {
      referencedIds.add(m[1]);
    }
  }

  // 陣列字面量中用來 getElementById 的 ID
  const dynamicKnownIds = [
    'modal-task', 'modal-change-password', 'modal-admin-user', 'modal-admin-reset-pwd', 'modal-admin-unit',
    'filter-keyword', 'filter-category', 'filter-status', 'filter-priority',
    'sidebar-dept-tree', 'overview-dept-groups',
    'meta-roleName', 'meta-outgoingUserId', 'meta-outgoingPerson', 'meta-handoverDate',
    'meta-incomingUserId', 'meta-incomingPerson', 'meta-notes',
    'panel-tasks', 'panel-calendar', 'panel-assets', 'panel-contacts', 'panel-summary',
    'id1-role', 'id1-dept', 'id1-unit', 'id1-dept-wrap', 'id1-unit-wrap',
    'id2-role', 'id2-dept', 'id2-unit', 'id2-dept-wrap', 'id2-unit-wrap'
  ];
  dynamicKnownIds.forEach((id) => referencedIds.add(id));

  const missingIds = Array.from(referencedIds).filter((id) => !htmlIds.has(id));
  assert.deepEqual(
    missingIds,
    [],
    `js/app.js 與 js/ui.js 參照到不存在於 index.html 的 DOM ID：${missingIds.join(', ')}`
  );
  assert.ok(referencedIds.size >= 70, `應掃描到完整 DOM ID（實際 ${referencedIds.size} 個）`);
});

function assertNoXssInContainer(container, label = '') {
  const html = container.innerHTML || '';
  assert.doesNotMatch(html, /<script\b/i, `${label} 絕不可含未轉義 <script> 標籤`);
  assert.doesNotMatch(html, /<img\b/i, `${label} 絕不可含未轉義 <img> 標籤`);
  assert.doesNotMatch(html, /href\s*=\s*["']\s*(?:javascript|data|vbscript):/i, `${label} 絕不可含危險協定 href`);

  // 遞迴檢查解析後的 DOM 樹：絕無任何 <script>/<img> 節點或 on* 事件屬性／危險 href
  const visit = (node) => {
    for (const child of node.children || []) {
      const tag = String(child.tagName || '').toLowerCase();
      assert.notEqual(tag, 'script', `${label} DOM 樹不應出現 <script> 元素`);
      assert.notEqual(tag, 'img', `${label} DOM 樹不應出現 <img> 元素`);
      for (const [attrName, attrVal] of child.attributes.entries()) {
        assert.equal(
          /^on/i.test(attrName),
          false,
          `${label} DOM 標籤 <${tag}> 不可含事件注入屬性 ${attrName}`
        );
        if (attrName === 'href' || attrName === 'src') {
          assert.doesNotMatch(
            String(attrVal).trim(),
            /^(?:javascript|data|vbscript):/i,
            `${label} DOM 標籤 <${tag}> 的 ${attrName} 不可含危險協定`
          );
        }
      }
      visit(child);
    }
  };
  visit(container);
}

test('E2E-4B: HandoverUI XSS 攻擊字串 100% 轉義、阻擋 javascript: 網址、正確渲染雙重身份徽章與 A4 簽收單', () => {
  const vmEnv = createFrontendVmSandbox();
  vmEnv.loadScripts(['js/templates.js', 'js/store.js', 'js/api.js', 'js/ui.js']);
  const ui = vmEnv.sandbox.HandoverUI;
  const { document } = vmEnv;

  const xssScript = '<script>alert("xss")</script>';
  const xssImg = '<img src=x onerror=alert(1)>';
  const xssAttr = '" onclick="alert(2)';

  const departments = [
    { id: 'dept-academic', name: '教務處', icon: '🏫', order: 1 },
    { id: 'dept-counseling', name: '輔導處/室', icon: '💛', order: 4 }
  ];
  const unitsSummary = [
    {
      id: 'unit-acad-teaching',
      departmentId: 'dept-academic',
      name: `教學組 ${xssScript}`,
      description: `簡介 ${xssImg}`,
      meta: {
        outgoingPerson: `前任${xssImg}`,
        incomingPerson: `接任${xssAttr}`,
        reviewStatus: 'reviewed',
        reviewedBy: `陳校長${xssScript}`,
        reviewNote: `核閱批示 ${xssImg} ${xssScript}`
      },
      stats: { total: 2, done: 1, doing: 1, todo: 0, highPending: 1, progressPercent: 50, assetsChecked: 1, assetsTotal: 2 }
    },
    {
      id: 'unit-couns-guidance',
      departmentId: 'dept-counseling',
      name: '輔導組',
      description: '輔導業務',
      meta: { reviewStatus: 'pending' },
      stats: { total: 1, done: 0, doing: 0, todo: 1, highPending: 0, progressPercent: 0, assetsChecked: 0, assetsTotal: 0 }
    }
  ];

  // 1. 雙重身份徽章渲染
  const badgeContainer = document.getElementById('header-identities');
  ui.renderUserIdentityBadges(
    badgeContainer,
    [
      { role: 'section_chief', departmentId: 'dept-academic', unitId: 'unit-acad-teaching' },
      { role: 'section_chief', departmentId: 'dept-counseling', unitId: 'unit-couns-guidance' }
    ],
    departments,
    unitsSummary
  );
  assertNoXssInContainer(badgeContainer, 'renderUserIdentityBadges');
  assert.ok(badgeContainer.innerHTML.includes('組長｜教務處・教學組'));
  assert.ok(badgeContainer.innerHTML.includes('組長｜輔導處/室・輔導組'));
  assert.equal(badgeContainer.querySelectorAll('.identity-pill').length, 2);

  // 2. 側邊欄與總覽 XSS 檢查
  const sidebarEl = document.getElementById('sidebar-dept-tree');
  ui.renderSidebarDeptTree(sidebarEl, departments, unitsSummary, 'unit-acad-teaching');
  assertNoXssInContainer(sidebarEl, 'renderSidebarDeptTree');
  assert.ok(sidebarEl.innerHTML.includes('&lt;script&gt;'));

  const kpiEl = document.getElementById('overview-kpi-grid');
  const groupsEl = document.getElementById('overview-dept-groups');
  ui.renderSchoolOverview(kpiEl, groupsEl, departments, unitsSummary);
  assertNoXssInContainer(groupsEl, 'renderSchoolOverview');
  assert.ok(groupsEl.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(groupsEl.innerHTML.includes('&quot; onclick=&quot;alert(2)'));

  // 3. 交接項目列表 XSS 檢查
  const taskListEl = document.getElementById('task-list');
  const taskHintEl = document.getElementById('tasks-filter-hint');
  const maliciousTasks = [
    {
      id: `t1${xssAttr}`,
      title: `項目 ${xssScript}`,
      category: '系統帳號',
      priority: 'high',
      status: 'doing',
      location: `位置 ${xssImg}`,
      detail: `細節 ${xssScript} ${xssImg}`
    }
  ];
  ui.renderTaskList(taskListEl, taskHintEl, maliciousTasks, 1);
  assertNoXssInContainer(taskListEl, 'renderTaskList');
  assert.ok(taskListEl.innerHTML.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));

  // 4. 系統與物品清點：阻擋 javascript: / data: / vbscript: 危險連結，僅放行 https://
  assert.equal(ui.isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(ui.isSafeHttpUrl('JAVASCRIPT:alert(1)'), false);
  assert.equal(ui.isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(ui.isSafeHttpUrl('vbscript:msgbox(1)'), false);
  assert.equal(ui.isSafeHttpUrl('https://school.edu.tw/portal'), true);

  const assetListEl = document.getElementById('asset-list');
  ui.renderAssetList(assetListEl, [
    {
      id: 'a1',
      type: '系統',
      name: `惡意連結 ${xssImg}`,
      accessOrPlace: 'javascript:alert(1)',
      handoffNote: `備註 ${xssScript}`,
      checked: false
    },
    {
      id: 'a2',
      type: '系統',
      name: '校務系統安全入口',
      accessOrPlace: 'https://school.edu.tw/portal',
      handoffNote: '請資訊組移轉權限',
      checked: true
    }
  ]);
  assertNoXssInContainer(assetListEl, 'renderAssetList');
  assert.equal(assetListEl.querySelectorAll('a').length, 1, '只有合法 https 網址才應渲染為 <a>，javascript: 絕不可產生連結');
  assert.ok(
    assetListEl.innerHTML.includes('<a class="safe-ext-link" href="https://school.edu.tw/portal" target="_blank" rel="noopener noreferrer">'),
    '合法 https 網址應渲染為安全外開連結'
  );

  // 4b. 行事曆、聯絡人與管理中心表格 XSS 檢查
  const calEl = document.getElementById('calendar-list');
  ui.renderCalendarList(calEl, [{ id: `c1${xssAttr}`, month: 9, title: xssScript, note: xssImg }]);
  assertNoXssInContainer(calEl, 'renderCalendarList');

  const contactEl = document.getElementById('contact-list');
  ui.renderContactList(contactEl, [{ id: `ct1${xssAttr}`, name: xssImg, org: xssScript, phone: xssAttr, note: xssScript }]);
  assertNoXssInContainer(contactEl, 'renderContactList');

  const adminUsersEl = document.getElementById('admin-users-tbody');
  ui.renderAdminUsersTable(
    adminUsersEl,
    [{ id: `u1${xssAttr}`, username: `u${xssAttr}`, displayName: xssScript, active: true, identities: [{ role: 'section_chief', departmentId: 'dept-academic', unitId: 'unit-acad-teaching' }] }],
    departments,
    unitsSummary
  );
  assertNoXssInContainer(adminUsersEl, 'renderAdminUsersTable');

  const adminOrgEl = document.getElementById('admin-org-depts');
  ui.renderAdminOrgDepts(adminOrgEl, departments, unitsSummary);
  assertNoXssInContainer(adminOrgEl, 'renderAdminOrgDepts');

  // 5. A4 正式交接簽收單：XSS 轉義 + 監交核閱紀錄 + 三方簽章欄
  const printSheetEl = document.getElementById('print-sheet');
  const fullUnit = {
    id: 'unit-acad-teaching',
    departmentId: 'dept-academic',
    name: `教學組 ${xssScript}`,
    meta: {
      roleName: `教務處－教學組 ${xssImg}`,
      outgoingPerson: `王移交${xssScript}`,
      incomingPerson: `李接任${xssImg}`,
      handoverDate: '2026-07-31',
      notes: `備註 ${xssScript}`,
      reviewStatus: 'reviewed',
      reviewedBy: `陳校長${xssImg}`,
      reviewedAt: '2026-07-30T10:00:00.000Z',
      reviewNote: `清冊完整無誤 ${xssScript}`
    },
    tasks: maliciousTasks,
    calendar: [{ id: 'c1', month: 8, title: `開學籌備 ${xssScript}`, note: `提醒 ${xssImg}` }],
    assets: [{ id: 'a1', type: '系統', name: `系統 ${xssScript}`, accessOrPlace: 'javascript:alert(1)', handoffNote: '不記密碼', checked: true }],
    contacts: [{ id: 'ct1', name: `聯絡人 ${xssImg}`, org: '教育局', phone: '02-12345678', note: xssScript }]
  };
  ui.renderPrintSheet(
    printSheetEl,
    fullUnit,
    { name: `示範國小 ${xssScript}`, academicYear: '115學年度' },
    departments[0],
    unitsSummary[0].stats,
    null,
    fullUnit.calendar
  );

  assertNoXssInContainer(printSheetEl, 'renderPrintSheet');
  const sheetHtml = printSheetEl.innerHTML;
  assert.ok(sheetHtml.includes('一、交接基本資料與監交核閱紀錄'), 'A4 簽收單須含監交核閱紀錄區塊');
  assert.ok(sheetHtml.includes('已核閱通過'), 'A4 簽收單須顯示核閱狀態');
  assert.ok(sheetHtml.includes('清冊完整無誤 &lt;script&gt;'), 'A4 簽收單須安全轉義核閱批示');
  assert.ok(sheetHtml.includes('移交人簽章'), 'A4 簽收單須含移交人簽章欄');
  assert.ok(sheetHtml.includes('接任人簽章'), 'A4 簽收單須含接任人簽章欄');
  assert.ok(sheetHtml.includes('監交人／主管簽章'), 'A4 簽收單須含監交人／主管簽章欄');
});

test('E2E-4C: 隔離 node:vm 沙盒完整載入前端五檔串接真實 server.mjs，實測雙重身份登入、跨處室切換、新增項目與登出', async () => {
  const harness = await createServerHarness();
  try {
    const client = harness.createClient();
    const vmEnv = createFrontendVmSandbox({ harnessClient: client });

    // 嚴格依 index.html 順序載入 5 支前端腳本
    vmEnv.loadScripts([
      'js/templates.js',
      'js/store.js',
      'js/api.js',
      'js/ui.js',
      'js/app.js'
    ]);
    await flushMicrotasks();

    const { document } = vmEnv;

    // 初始為未登入狀態：顯示 login-view、隱藏 app-view、並已渲染 6 組示範帳號速查卡
    assert.equal(document.getElementById('login-view').hidden, false);
    assert.equal(document.getElementById('app-view').hidden, true);
    assert.equal(document.querySelectorAll('.demo-account-btn').length, 6);

    // 模擬登入雙重身份組長 chief_dual（同時兼任教務處教學研究組長＋輔導處/室輔導組長）
    document.getElementById('login-username').value = 'chief_dual';
    document.getElementById('login-password').value = 'school123';
    document.getElementById('form-login').dispatchEvent({ type: 'submit' });
    await flushMicrotasks(20);

    // 驗證登入成功後畫面切換、雙重身份徽章與側邊欄 2 個跨處室組別
    assert.equal(document.getElementById('login-view').hidden, true);
    assert.equal(document.getElementById('app-view').hidden, false);
    assert.equal(document.getElementById('header-user-name').textContent, '雙重身份組長（交接示範）');
    assert.equal(document.getElementById('sidebar-visible-count').textContent, '2 組');

    const idHtml = document.getElementById('header-identities').innerHTML;
    assert.ok(idHtml.includes('組長｜教務處・教學研究組長'), '頂部列應顯示第一身份徽章');
    assert.ok(idHtml.includes('組長｜輔導處・輔導組長'), '頂部列應顯示第二身份徽章（輔導處）');

    // 系統管理中心與全校總覽按鈕對組長必須隱藏
    assert.equal(document.getElementById('nav-btn-admin').hidden, true);
    assert.equal(document.getElementById('nav-btn-overview').hidden, true);

    // 側邊欄應可點選切換到輔導處－輔導組長
    const counsBtn = document
      .getElementById('sidebar-dept-tree')
      .querySelector('[data-unit-id="unit-couns-guidance"]');
    assert.ok(counsBtn, '側邊欄應呈現輔導處－輔導組長');
    counsBtn.click();
    await flushMicrotasks(20);

    assert.equal(document.getElementById('unit-name-heading').textContent, '輔導組長');
    assert.ok(document.getElementById('unit-dept-badge').textContent.includes('輔導處'));

    // 透過前端表單新增交接項目並確認同步寫入伺服器與 A4 簽收單
    document.getElementById('btn-add-task').click();
    document.getElementById('task-title').value = 'VM 全端新增：高關懷個案保密櫃點交';
    document.getElementById('task-priority').value = 'high';
    document.getElementById('form-task').dispatchEvent({ type: 'submit' });
    await flushMicrotasks(20);

    assert.ok(
      document.getElementById('task-list').innerHTML.includes('VM 全端新增：高關懷個案保密櫃點交'),
      '前端交接清冊應立即呈現新增項目'
    );
    assert.ok(
      document.getElementById('print-sheet').innerHTML.includes('VM 全端新增：高關懷個案保密櫃點交'),
      'A4 正式簽收單應同步呈現新增項目'
    );

    // 點擊登出，確認回到登入頁並清除 Session
    document.getElementById('btn-logout').click();
    await flushMicrotasks(20);
    assert.equal(document.getElementById('login-view').hidden, false);
    assert.equal(document.getElementById('app-view').hidden, true);
    assert.equal(client.getCookie(SESSION_COOKIE_NAME), undefined);
  } finally {
    await harness.close();
  }
});

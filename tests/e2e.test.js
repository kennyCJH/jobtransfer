'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..');

// ============================================================================
// 工具函式：HTTP 請求執行器（優先真實 loopback socket，若環境受限則降級直呼 handler）
// ============================================================================

async function loadServerModule() {
  const serverUrl = pathToFileURL(path.join(ROOT_DIR, 'server.mjs')).href;
  return import(serverUrl);
}

/**
 * 以真實 TCP / HTTP 連線送出原始請求（保留未經瀏覽器/Client 正規化的原始 path，
 * 以便真實測試 /../secret、/%2e%2e/secret、/index.html::$DATA 等攻擊路徑）。
 */
function rawHttpRequest(port, method, rawPath) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(
        `${method} ${rawPath} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Connection: close\r\n\r\n`
      );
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
      const headers = {};
      for (let i = 1; i < lines.length; i += 1) {
        const idx = lines[i].indexOf(':');
        if (idx !== -1) {
          const key = lines[i].slice(0, idx).trim().toLowerCase();
          const val = lines[i].slice(idx + 1).trim();
          headers[key] = val;
        }
      }
      resolve({
        statusCode,
        headers,
        body: bodyBuffer.toString('utf8'),
        bodyLength: bodyBuffer.length
      });
    });
  });
}

/**
 * 當沙盒環境禁止 socket listen (EPERM / EACCES) 時的備援：
 * 直接對 http.Server 觸發 'request' 事件，完整覆蓋 server.mjs 的請求處理與檔案讀取流程。
 */
function invokeServerHandler(server, method, rawPath) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = rawPath;
    req.headers = { host: '127.0.0.1' };

    const chunks = [];
    let statusCode = 200;
    const headers = {};

    const res = new EventEmitter();
    res.writeHead = (code, hdrs) => {
      statusCode = code;
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = String(v);
        }
      }
      return res;
    };
    res.setHeader = (k, v) => {
      headers[k.toLowerCase()] = String(v);
    };
    res.write = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return true;
    };
    res.end = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const bodyBuffer = Buffer.concat(chunks);
      resolve({
        statusCode,
        headers,
        body: bodyBuffer.toString('utf8'),
        bodyLength: bodyBuffer.length
      });
    };

    server.emit('request', req, res);
  });
}

async function createHttpHarness() {
  const { createServer, resolveSafePath } = await loadServerModule();
  const server = createServer({ rootDir: ROOT_DIR });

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

    // 探測 loopback connect 是否受沙盒限制（部分 Windows 沙盒允許 listen 但阻擋 connect）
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

  return {
    mode,
    resolveSafePath,
    async request(method, rawPath) {
      if (mode === 'loopback') {
        return rawHttpRequest(port, method, rawPath);
      }
      return invokeServerHandler(server, method, rawPath);
    },
    async close() {
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  };
}

// ============================================================================
// 工具函式：輕量級模擬 DOM + 瀏覽器沙盒（支援解析真實 index.html 與事件冒泡）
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
  const regex = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
    attrs.set(name, rawVal !== undefined ? decodeHtmlEntities(rawVal) : '');
  }
  return attrs;
}

function createClassList(el) {
  const getList = () => {
    const cls = el.getAttribute('class') || '';
    return cls.trim() ? cls.trim().split(/\s+/) : [];
  };
  const setList = (arr) => {
    const unique = Array.from(new Set(arr.filter(Boolean)));
    el.setAttribute('class', unique.join(' '));
  };
  return {
    add(...tokens) {
      setList([...getList(), ...tokens]);
    },
    remove(...tokens) {
      setList(getList().filter((c) => !tokens.includes(c)));
    },
    contains(token) {
      return getList().includes(token);
    },
    toggle(token, force) {
      const has = getList().includes(token);
      const shouldAdd = force !== undefined ? Boolean(force) : !has;
      if (shouldAdd) {
        this.add(token);
      } else {
        this.remove(token);
      }
      return shouldAdd;
    }
  };
}

function matchesSimpleSelector(el, selector) {
  if (!el || !selector) return false;
  const sel = selector.trim();

  if (sel.startsWith('#')) {
    return el.id === sel.slice(1);
  }
  if (sel.startsWith('.')) {
    return el.classList.contains(sel.slice(1));
  }
  const attrMatch = sel.match(/^\[([a-zA-Z0-9_:-]+)(?:=["']?([^"'\]]*)["']?)?\]$/);
  if (attrMatch) {
    const attrName = attrMatch[1].toLowerCase();
    if (!el.hasAttribute(attrName)) return false;
    if (attrMatch[2] !== undefined) {
      return el.getAttribute(attrName) === attrMatch[2];
    }
    return true;
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.style = {};
    this.files = [];
    this._value = '';
    this._textContent = '';
    this._innerHTML = '';
    this.classList = createClassList(this);
  }

  get id() {
    return this.getAttribute('id') || '';
  }

  set id(val) {
    const oldId = this.getAttribute('id');
    if (oldId && this.ownerDocument) {
      this.ownerDocument._unregisterId(oldId, this);
    }
    this.setAttribute('id', String(val));
  }

  get className() {
    return this.getAttribute('class') || '';
  }

  set className(val) {
    this.setAttribute('class', String(val || ''));
  }

  get hidden() {
    return this.hasAttribute('hidden');
  }

  set hidden(val) {
    if (val) {
      this.attributes.set('hidden', '');
    } else {
      this.attributes.delete('hidden');
    }
  }

  get value() {
    if (this.tagName === 'SELECT' && this._value === '' && this.children.length > 0) {
      const firstOpt = this.children.find((c) => c.tagName === 'OPTION');
      if (firstOpt) {
        return firstOpt.getAttribute('value') !== null ? firstOpt.getAttribute('value') : firstOpt.textContent;
      }
    }
    return this._value;
  }

  set value(val) {
    this._value = val === null || val === undefined ? '' : String(val);
  }

  get textContent() {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val) {
    this._clearChildren();
    this._textContent = val === null || val === undefined ? '' : String(val);
    this._innerHTML = this._textContent;
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(html) {
    const str = html === null || html === undefined ? '' : String(html);
    this._clearChildren();
    this._textContent = '';
    this._innerHTML = str;
    parseHtmlInto(str, this, this.ownerDocument);
  }

  _clearChildren() {
    for (const child of this.children) {
      child._unregisterSubtree();
      child.parentNode = null;
    }
    this.children = [];
  }

  _unregisterSubtree() {
    if (this.ownerDocument && this.id) {
      this.ownerDocument._unregisterId(this.id, this);
    }
    for (const child of this.children) {
      child._unregisterSubtree();
    }
  }

  _registerSubtree() {
    if (this.ownerDocument && this.id) {
      this.ownerDocument._registerId(this.id, this);
    }
    for (const child of this.children) {
      child._registerSubtree();
    }
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }

  setAttribute(name, val) {
    const key = String(name).toLowerCase();
    const strVal = String(val);
    this.attributes.set(key, strVal);
    if (key === 'id' && this.ownerDocument && strVal) {
      this.ownerDocument._registerId(strVal, this);
    }
    if (key === 'value') {
      this._value = strVal;
    }
  }

  hasAttribute(name) {
    return this.attributes.has(String(name).toLowerCase());
  }

  appendChild(child) {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    child._registerSubtree();
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child._unregisterSubtree();
      child.parentNode = null;
    }
    return child;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    const evt = Object.assign(
      {
        type: '',
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopped = true;
        }
      },
      event
    );
    evt.target = this;

    let current = this;
    while (current && !evt._stopped) {
      evt.currentTarget = current;
      const list = current.listeners.get(evt.type) || [];
      for (const fn of list.slice()) {
        fn.call(current, evt);
      }
      current = current.parentNode;
    }

    if (!evt._stopped && this.ownerDocument) {
      evt.currentTarget = this.ownerDocument;
      const docListeners = this.ownerDocument.listeners.get(evt.type) || [];
      for (const fn of docListeners.slice()) {
        fn.call(this.ownerDocument, evt);
      }
    }

    return !evt.defaultPrevented;
  }

  click() {
    if (this.tagName === 'A' && this.download && this.ownerDocument && this.ownerDocument._onAnchorDownload) {
      this.ownerDocument._onAnchorDownload({
        download: this.download,
        href: this.href
      });
    }
    this.dispatchEvent({ type: 'click' });
  }

  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
  }

  select() {
    // no-op for textarea fallback copy
  }

  reset() {
    const walk = (node) => {
      if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
        node._value = '';
      }
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(this);
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    const found = this.querySelectorAll(selector);
    return found.length > 0 ? found[0] : null;
  }
}

/**
 * 將 HTML 片段解析為 MockElement 樹（支援巢狀標籤、屬性與文字內容）。
 */
function parseHtmlInto(html, rootEl, ownerDocument) {
  const cleaned = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const tokenRegex = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/g;
  const stack = [rootEl];
  let match;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    const fullToken = match[0];
    const tagName = match[1];
    const attrPart = match[2];
    const textPart = match[3];
    const parent = stack[stack.length - 1];

    if (textPart !== undefined) {
      if (textPart) {
        parent._textContent += decodeHtmlEntities(textPart);
      }
      continue;
    }

    const lowerTag = tagName.toLowerCase();
    if (fullToken.startsWith('</')) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName.toLowerCase() === lowerTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const el = new MockElement(lowerTag, ownerDocument);
    const attrs = parseAttributes(attrPart || '');
    for (const [k, v] of attrs.entries()) {
      el.setAttribute(k, v);
    }
    parent.appendChild(el);

    const selfClosing = /\/\s*>$/.test(fullToken) || VOID_TAGS.has(lowerTag);
    if (!selfClosing) {
      stack.push(el);
    }
  }
}

class MockDocument {
  constructor(htmlText) {
    this.readyState = 'complete';
    this.activeElement = null;
    this.listeners = new Map();
    this._idMap = new Map();
    this._onAnchorDownload = null;
    this.body = new MockElement('body', this);

    const bodyMatch = String(htmlText || '').match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const bodyHtml = bodyMatch ? bodyMatch[1] : String(htmlText || '');
    parseHtmlInto(bodyHtml, this.body, this);
  }

  _registerId(id, el) {
    if (id) {
      this._idMap.set(id, el);
    }
  }

  _unregisterId(id, el) {
    if (id && this._idMap.get(id) === el) {
      this._idMap.delete(id);
    }
  }

  getElementById(id) {
    return this._idMap.get(String(id)) || null;
  }

  querySelector(selector) {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }

  createElement(tag) {
    return new MockElement(tag, this);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, []);
    }
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    const list = this.listeners.get(event.type) || [];
    for (const fn of list.slice()) {
      fn.call(this, event);
    }
  }

  execCommand() {
    return false;
  }
}

function createMemoryStorage(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, val) {
      store.set(key, String(val));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    _dump() {
      return Object.fromEntries(store.entries());
    }
  };
}

/**
 * 在完全隔離的 node:vm 沙盒內載入真實 index.html 與四支前端腳本
 * （順序：js/templates.js → js/store.js → js/ui.js → js/app.js）。
 */
function createBrowserSandbox(options = {}) {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const doc = new MockDocument(indexHtml);
  const localStorage = options.localStorage || createMemoryStorage();

  const consoleErrors = [];
  const consoleWarnings = [];
  const confirmCalls = [];
  const printCalls = [];
  const downloads = [];
  const clipboardWrites = [];
  const blobRegistry = new Map();
  let blobSeq = 0;

  let confirmResult = true;

  class MockBlob {
    constructor(parts, opts = {}) {
      this.parts = parts;
      this.type = opts.type || '';
      this.text = (parts || []).map((p) => String(p)).join('');
      this.size = Buffer.byteLength(this.text, 'utf8');
    }
  }

  class MockFileReader {
    constructor() {
      this.result = null;
      this.onload = null;
      this.onerror = null;
    }

    readAsText(file) {
      if (file && file._forceError) {
        if (typeof this.onerror === 'function') {
          this.onerror(new Error('Simulated FileReader error'));
        }
        return;
      }
      this.result = file && typeof file.content === 'string' ? file.content : '';
      if (typeof this.onload === 'function') {
        this.onload({ target: this });
      }
    }
  }

  // 保留原生 new URL(...) 解析能力，同時掛載 createObjectURL / revokeObjectURL
  class SandboxURL extends URL {
    static createObjectURL(blob) {
      blobSeq += 1;
      const url = `blob:campus-handover/${blobSeq}`;
      blobRegistry.set(url, blob);
      return url;
    }

    static revokeObjectURL(url) {
      blobRegistry.delete(url);
    }
  }

  doc._onAnchorDownload = ({ download, href }) => {
    const blob = blobRegistry.get(href);
    downloads.push({
      filename: download,
      href,
      mimeType: blob ? blob.type : '',
      content: blob ? blob.text : ''
    });
  };

  const pendingTimers = [];
  const sandbox = {
    document: doc,
    localStorage,
    URL: SandboxURL,
    Blob: MockBlob,
    FileReader: MockFileReader,
    navigator: {
      clipboard: {
        writeText(text) {
          clipboardWrites.push(String(text));
          return Promise.resolve();
        }
      }
    },
    confirm(msg) {
      confirmCalls.push(String(msg));
      return confirmResult;
    },
    print() {
      printCalls.push(Date.now());
    },
    setTimeout(fn, delay) {
      const id = pendingTimers.length + 1;
      pendingTimers.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const entry = pendingTimers.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    console: {
      log() {},
      info() {},
      warn(...args) {
        consoleWarnings.push(args.join(' '));
      },
      error(...args) {
        consoleErrors.push(args.join(' '));
      }
    }
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);

  const scriptFiles = ['js/templates.js', 'js/store.js', 'js/ui.js', 'js/app.js'];
  for (const relPath of scriptFiles) {
    const code = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
    vm.runInContext(code, sandbox, { filename: relPath });
  }

  return {
    window: sandbox,
    document: doc,
    localStorage,
    consoleErrors,
    consoleWarnings,
    confirmCalls,
    printCalls,
    downloads,
    clipboardWrites,
    setConfirmResult(val) {
      confirmResult = Boolean(val);
    }
  };
}

// ============================================================================
// 1. 靜態伺服器與安全測試 (server.mjs)
// ============================================================================

test('E2E [伺服器] 靜態資源回傳 200、正確 Content-Type 與安全標頭', async () => {
  const harness = await createHttpHarness();
  try {
    const targets = [
      { path: '/', contentType: 'text/html; charset=utf-8', snippet: '校園交接通' },
      { path: '/styles/main.css', contentType: 'text/css; charset=utf-8', snippet: '@media print' },
      { path: '/js/templates.js', contentType: 'application/javascript; charset=utf-8', snippet: 'HandoverTemplates' },
      { path: '/js/store.js', contentType: 'application/javascript; charset=utf-8', snippet: 'HandoverStore' },
      { path: '/js/ui.js', contentType: 'application/javascript; charset=utf-8', snippet: 'HandoverUI' },
      { path: '/js/app.js', contentType: 'application/javascript; charset=utf-8', snippet: 'initApp' }
    ];

    for (const item of targets) {
      const res = await harness.request('GET', item.path);
      assert.equal(res.statusCode, 200, `預期 GET ${item.path} 回傳 200`);
      assert.equal(res.headers['content-type'], item.contentType, `${item.path} Content-Type 錯誤`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${item.path} 缺少 nosniff`);
      assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN', `${item.path} 缺少 X-Frame-Options`);
      assert.equal(res.headers['referrer-policy'], 'no-referrer', `${item.path} 缺少 Referrer-Policy`);
      assert.ok(res.body.includes(item.snippet), `${item.path} 回傳內容缺少預期字串 ${item.snippet}`);
    }

    // HEAD 請求應回傳 200、含 Content-Length 且 body 為空
    const headRes = await harness.request('HEAD', '/');
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers['content-type'], 'text/html; charset=utf-8');
    assert.ok(Number(headRes.headers['content-length']) > 0);
    assert.equal(headRes.bodyLength, 0);
  } finally {
    await harness.close();
  }
});

test('E2E [伺服器] 不存在檔案回傳 404、不允許的 HTTP 方法回傳 405', async () => {
  const harness = await createHttpHarness();
  try {
    const res404 = await harness.request('GET', '/not-found.xyz');
    assert.equal(res404.statusCode, 404);
    assert.equal(res404.headers['x-content-type-options'], 'nosniff');

    const res405 = await harness.request('POST', '/');
    assert.equal(res405.statusCode, 405);
    assert.equal(res405.headers['x-content-type-options'], 'nosniff');

    // 無 index.html 之子目錄應回傳 403（防止目錄列表洩漏）
    const resDir = await harness.request('GET', '/js');
    assert.equal(resDir.statusCode, 403);
  } finally {
    await harness.close();
  }
});

test('E2E [伺服器安全] 嚴格阻擋 Path Traversal、隱藏檔與 Windows NTFS ADS 攻擊', async () => {
  const harness = await createHttpHarness();
  try {
    const blockedPaths = [
      '/../secret',
      '/%2e%2e/secret',
      '/%2e%2e%5csecret',
      '/.git/config',
      '/.env',
      '/index.html::$DATA',
      '/C:/Windows/win.ini'
    ];

    for (const attackPath of blockedPaths) {
      const res = await harness.request('GET', attackPath);
      assert.equal(res.statusCode, 403, `預期攻擊路徑 ${attackPath} 應回傳 403，實際為 ${res.statusCode}`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }

    // 畸形 URL 編碼與 Null Byte 應回傳 400
    const badEncodingRes = await harness.request('GET', '/%E0%A4%A');
    assert.equal(badEncodingRes.statusCode, 400);

    const nullByteRes = await harness.request('GET', '/index.html%00.txt');
    assert.equal(nullByteRes.statusCode, 400);
  } finally {
    await harness.close();
  }
});

// ============================================================================
// 2. HTML 結構、離線 file:// 與零 CDN 驗證 (index.html + styles/main.css)
// ============================================================================

test('E2E [HTML/CSS 結構] 驗證 script 載入順序、file:// 相容、零外部 CDN 與 @media print', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const mainCss = fs.readFileSync(path.join(ROOT_DIR, 'styles/main.css'), 'utf8');

  // 1) 擷取所有 <script> 標籤，確認順序與屬性
  const scriptTags = Array.from(indexHtml.matchAll(/<script\b([^>]*)>/gi)).map((m) => m[1]);
  assert.equal(scriptTags.length, 4, 'index.html 應精確載入 4 支核心腳本');

  const expectedOrder = ['js/templates.js', 'js/store.js', 'js/ui.js', 'js/app.js'];
  const actualOrder = scriptTags.map((attrs) => {
    assert.doesNotMatch(attrs, /\btype\s*=\s*["']?module["']?/i, '不得使用 type="module" 以確保雙擊 file:// 可執行');
    assert.match(attrs, /\bdefer\b/i, '腳本應使用 defer 屬性');
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    assert.ok(srcMatch, '每個 <script> 都必須指定 src');
    return srcMatch[1];
  });
  assert.deepEqual(actualOrder, expectedOrder, 'script 載入順序必須為 templates -> store -> ui -> app');

  // 2) 零外部 CDN 驗證（排除任何 http:// 或 https:// 外部樣式、腳本、字型資源）
  const externalHtmlRefs = indexHtml.match(/(?:src|href)\s*=\s*["']\s*https?:\/\//gi);
  assert.equal(externalHtmlRefs, null, `index.html 不應包含外部 CDN 連結：${externalHtmlRefs}`);

  const externalCssRefs = mainCss.match(/(?:@import|url\s*\()\s*["']?\s*https?:\/\//gi);
  assert.equal(externalCssRefs, null, `styles/main.css 不應包含外部 CDN 字型或樣式：${externalCssRefs}`);

  // 3) 驗證 @media print 樣式與關鍵列印規則存在
  assert.match(mainCss, /@media\s+print\s*\{/, 'styles/main.css 必須包含 @media print 規則');
  assert.match(mainCss, /\.no-print\s*\{[^}]*display:\s*none\s*!important/s, '列印時須隱藏 .no-print 操作列');
  assert.match(mainCss, /#panel-summary[\s\S]*display:\s*block\s*!important/, '列印時須強制顯示 #panel-summary 簽收清冊');
});

test('E2E [DOM 完整性] js/app.js 與 js/ui.js 參照的所有元素 ID 在 index.html 100% 存在', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const appCode = fs.readFileSync(path.join(ROOT_DIR, 'js/app.js'), 'utf8');
  const uiCode = fs.readFileSync(path.join(ROOT_DIR, 'js/ui.js'), 'utf8');

  const htmlIds = new Set(
    Array.from(indexHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)).map((m) => m[1])
  );
  assert.ok(htmlIds.size > 30, 'index.html 應包含完整介面元素 ID');

  // 掃描 js/app.js 所有靜態 getElementById('...')
  const appLiteralIds = Array.from(appCode.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)).map(
    (m) => m[1]
  );
  assert.ok(appLiteralIds.length > 0, '應能掃描到 js/app.js 的 getElementById 參照');

  // 掃描 js/ui.js 所有靜態 getElementById('...') 與 setText('...', ...)
  const uiLiteralIds = [
    ...Array.from(uiCode.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1]),
    ...Array.from(uiCode.matchAll(/setText\(\s*['"]([^'"]+)['"]/g)).map((m) => m[1])
  ];

  // 同時驗證程式中動態組裝的 ID（meta-*、modal-*、panel-*、template-grid）
  const dynamicIds = [
    'meta-schoolName',
    'meta-academicYear',
    'meta-roleName',
    'meta-outgoingPerson',
    'meta-incomingPerson',
    'meta-handoverDate',
    'meta-notes',
    'modal-templates',
    'modal-task',
    'onboarding-template-grid',
    'modal-template-grid',
    'panel-tasks',
    'panel-calendar',
    'panel-assets',
    'panel-contacts',
    'panel-summary'
  ];

  const allReferencedIds = new Set([...appLiteralIds, ...uiLiteralIds, ...dynamicIds]);
  const missingIds = Array.from(allReferencedIds).filter((id) => !htmlIds.has(id));
  assert.deepEqual(missingIds, [], `以下 ID 在 index.html 中遺漏：${missingIds.join(', ')}`);
});

// ============================================================================
// 3. 隔離瀏覽器沙盒 (node:vm) 完整端對端使用者旅程整合測試
// ============================================================================

test('E2E [使用者旅程 3a-3b] 空白初始引導、一鍵套用幼兒園與教務處範本、保留使用者基本資料', () => {
  const env = createBrowserSandbox();
  const { document, window, localStorage } = env;

  // 3a. 驗證零 console.error 且模組全部掛載成功
  assert.deepEqual(env.consoleErrors, [], `初始化不應有 console.error：${env.consoleErrors.join('; ')}`);
  assert.ok(window.HandoverTemplates, 'window.HandoverTemplates 應已掛載');
  assert.ok(window.HandoverStore, 'window.HandoverStore 應已掛載');
  assert.ok(window.HandoverUI, 'window.HandoverUI 應已掛載');

  // 驗證初始進入空白引導狀態
  assert.equal(document.getElementById('onboarding-section').hidden, false, '首次空白開啟應顯示快速開始引導');
  assert.equal(document.getElementById('stat-total').textContent, '0');
  assert.equal(document.getElementById('stat-progress-percent').textContent, '0');
  assert.equal(document.getElementById('stat-assets-progress').textContent, '0 / 0 項已點交');

  const onboardingBtns = document
    .getElementById('onboarding-template-grid')
    .querySelectorAll('[data-action="apply-template"]');
  assert.equal(onboardingBtns.length, 6, '引導區應渲染 6 套校園範本按鈕');

  const modalBtns = document
    .getElementById('modal-template-grid')
    .querySelectorAll('[data-action="apply-template"]');
  assert.equal(modalBtns.length, 6, '範本彈窗應渲染 6 套校園範本按鈕');

  // 3b-1. 一鍵套用「幼兒園－教保與行政」範本
  const kgBtn = onboardingBtns.find((b) => b.getAttribute('data-template-id') === 'kindergarten-all');
  assert.ok(kgBtn, '應找到幼兒園範本套用按鈕');
  kgBtn.click();

  assert.equal(env.confirmCalls.length, 0, '空白狀態初次套用範本不應彈出覆蓋確認');
  assert.equal(document.getElementById('onboarding-section').hidden, true, '套用範本後應自動收起空白引導');
  assert.match(document.getElementById('current-template-badge').textContent, /幼兒園－教保與行政/);
  assert.equal(document.getElementById('current-template-badge').hidden, false);

  const kgTemplate = window.HandoverTemplates.getTemplateById('kindergarten-all');
  assert.equal(document.getElementById('stat-total').textContent, String(kgTemplate.tasks.length));
  assert.equal(document.getElementById('stat-todo').textContent, String(kgTemplate.tasks.length));
  assert.equal(document.getElementById('stat-done').textContent, '0');
  assert.equal(
    document.getElementById('stat-assets-progress').textContent,
    `0 / ${kgTemplate.assets.length} 項已點交`
  );
  assert.match(document.getElementById('task-list').innerHTML, /過敏/);
  assert.match(document.getElementById('task-list').innerHTML, /餵藥/);
  assert.match(document.getElementById('task-list').innerHTML, /接送授權卡/);
  assert.ok(localStorage.getItem('campus_handover_assistant_v1'), '套用範本後應自動存檔至 localStorage');

  // 填寫基本資料後，再切換套用「國小／國中－教務處」範本，驗證確認對話框與基本資料保留
  const schoolInput = document.getElementById('meta-schoolName');
  schoolInput.value = '幸福國民小學';
  schoolInput.dispatchEvent({ type: 'input' });

  const outgoingInput = document.getElementById('meta-outgoingPerson');
  outgoingInput.value = '王明華主任';
  outgoingInput.dispatchEvent({ type: 'input' });

  const incomingInput = document.getElementById('meta-incomingPerson');
  incomingInput.value = '林怡君組長';
  incomingInput.dispatchEvent({ type: 'input' });

  // 開啟範本彈窗並點選「國小／國中－教務處」
  document.getElementById('btn-open-templates').click();
  assert.equal(document.getElementById('modal-templates').hidden, false);

  const academicBtn = document
    .getElementById('modal-template-grid')
    .querySelector('[data-template-id="elementary-academic"]');
  assert.ok(academicBtn, '應找到教務處範本套用按鈕');
  academicBtn.click();

  assert.equal(env.confirmCalls.length, 1, '已有資料時切換範本應跳出防誤蓋確認視窗');
  assert.equal(document.getElementById('modal-templates').hidden, true, '套用後應自動關閉範本彈窗');
  assert.match(document.getElementById('current-template-badge').textContent, /國小／國中－教務處/);
  assert.equal(document.getElementById('meta-schoolName').value, '幸福國民小學', '切換範本應保留學校名稱');
  assert.equal(document.getElementById('meta-outgoingPerson').value, '王明華主任', '切換範本應保留移交人');
  assert.equal(document.getElementById('meta-incomingPerson').value, '林怡君組長', '切換範本應保留接任人');
  assert.match(document.getElementById('task-list').innerHTML, /教科書評選/);
  assert.match(document.getElementById('task-list').innerHTML, /排課表/);
  assert.deepEqual(env.consoleErrors, []);
});

test('E2E [使用者旅程 3c] XSS 注入防禦、狀態循環切換、關鍵字搜尋與多條件篩選', () => {
  const env = createBrowserSandbox();
  const { document } = env;

  // 先套用教務處範本（共 6 項，高優先 4 項）
  document
    .getElementById('onboarding-template-grid')
    .querySelector('[data-template-id="elementary-academic"]')
    .click();

  const initialTotal = Number(document.getElementById('stat-total').textContent);
  const initialHighPending = Number(document.getElementById('stat-high-pending').textContent);

  // 開啟新增交接項目彈窗並輸入 XSS 攻擊向量
  document.getElementById('btn-add-task').click();
  assert.equal(document.getElementById('modal-task').hidden, false);

  const xssTitle = '學籍測試 <img src=x onerror=alert(1)>';
  const xssLocation = '共用槽"><script>alert(2)</script>';
  const xssDetail = '說明 <svg onload=alert(3)> & \'引號\'';

  document.getElementById('task-title').value = xssTitle;
  document.getElementById('task-category').value = '系統帳號';
  document.getElementById('task-priority').value = 'high';
  document.getElementById('task-status').value = 'todo';
  document.getElementById('task-location').value = xssLocation;
  document.getElementById('task-detail').value = xssDetail;

  document.getElementById('form-task').dispatchEvent({ type: 'submit' });
  assert.equal(document.getElementById('modal-task').hidden, true, '送出後應關閉新增彈窗');

  // 統計數據應即時更新
  assert.equal(document.getElementById('stat-total').textContent, String(initialTotal + 1));
  assert.equal(document.getElementById('stat-high-pending').textContent, String(initialHighPending + 1));

  // 驗證渲染出的 HTML（清單與 A4 簽收單）皆 100% 轉義，絕無未轉義的危險標籤
  const taskListHtml = document.getElementById('task-list').innerHTML;
  const printSheetHtml = document.getElementById('print-sheet').innerHTML;

  for (const [label, html] of [
    ['task-list', taskListHtml],
    ['print-sheet', printSheetHtml]
  ]) {
    assert.doesNotMatch(html, /<img\b/i, `${label} 不得出現未轉義的 <img> 標籤`);
    assert.doesNotMatch(html, /<script\b/i, `${label} 不得出現未轉義的 <script> 標籤`);
    assert.doesNotMatch(html, /<svg\b/i, `${label} 不得出現未轉義的 <svg> 標籤`);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), `${label} 應包含轉義後的 img 字串`);
    assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'), `${label} 應包含轉義後的 script 字串`);
    assert.ok(html.includes('&lt;svg onload=alert(3)&gt;'), `${label} 應包含轉義後的 svg 字串`);
  }

  // 循環切換剛新增項目的狀態：todo -> doing -> done
  const cycleBtns = document.getElementById('task-list').querySelectorAll('[data-action="cycle-task"]');
  const newTaskCycleBtn = cycleBtns[cycleBtns.length - 1];
  assert.ok(newTaskCycleBtn, '應找到新增項目的狀態切換按鈕');
  const newTaskId = newTaskCycleBtn.getAttribute('data-id');

  // 第一次點擊：todo -> doing
  newTaskCycleBtn.click();
  assert.equal(document.getElementById('stat-doing').textContent, '1');
  assert.equal(document.getElementById('stat-done').textContent, '0');

  // 第二次點擊：doing -> done（注意 renderAll 會重繪 DOM，須重新查詢同 data-id 按鈕）
  const btnAfterDoing = document
    .getElementById('task-list')
    .querySelectorAll('[data-action="cycle-task"]')
    .find((b) => b.getAttribute('data-id') === newTaskId);
  assert.ok(btnAfterDoing);
  btnAfterDoing.click();

  assert.equal(document.getElementById('stat-doing').textContent, '0');
  assert.equal(document.getElementById('stat-done').textContent, '1');
  assert.equal(
    document.getElementById('stat-high-pending').textContent,
    String(initialHighPending),
    '高優先項目完成後，必做急件未完成數應減少 1'
  );
  assert.equal(
    document.getElementById('stat-progress-percent').textContent,
    String(Math.round((1 / (initialTotal + 1)) * 100))
  );

  // 測試搜尋關鍵字（大小寫不敏感）
  const keywordInput = document.getElementById('filter-keyword');
  keywordInput.value = 'ONERROR';
  keywordInput.dispatchEvent({ type: 'input' });
  assert.match(document.getElementById('tasks-filter-hint').textContent, /顯示 1 項/);
  assert.equal(
    document.getElementById('task-list').querySelectorAll('[data-action="cycle-task"]').length,
    1
  );

  // 疊加狀態篩選（todo），該項目已完成應回傳 0 筆並呈現空篩選提示
  const statusSelect = document.getElementById('filter-status');
  statusSelect.value = 'todo';
  statusSelect.dispatchEvent({ type: 'change' });
  assert.match(document.getElementById('tasks-filter-hint').textContent, /顯示 0 項/);
  assert.match(document.getElementById('task-list').innerHTML, /找不到符合條件的交接項目/);

  // 清除篩選應恢復顯示全部項目
  document.getElementById('btn-reset-filters').click();
  assert.equal(
    document.getElementById('task-list').querySelectorAll('[data-action="cycle-task"]').length,
    initialTotal + 1
  );
  assert.deepEqual(env.consoleErrors, []);
});

test('E2E [使用者旅程 3d] 系統網址安全過濾：拒絕 javascript: 連結、允許 https:// 且附 noopener noreferrer', () => {
  const env = createBrowserSandbox();
  const { document } = env;

  // 切換至「系統與物品清點」分頁
  document.getElementById('tab-btn-assets').click();
  assert.equal(document.getElementById('panel-assets').hidden, false);
  assert.equal(document.getElementById('panel-tasks').hidden, true);

  // 1) 新增惡意 javascript:alert(1) 項目
  document.getElementById('asset-type').value = '系統';
  document.getElementById('asset-name').value = '惡意協定測試系統';
  document.getElementById('asset-accessOrPlace').value = 'javascript:alert(1)';
  document.getElementById('asset-handoffNote').value = '不應被渲染為超連結';
  document.getElementById('form-add-asset').dispatchEvent({ type: 'submit' });

  // 2) 新增合法 https://edu.gov.tw 項目
  document.getElementById('asset-type').value = '系統';
  document.getElementById('asset-name').value = '教育部全球資訊網';
  document.getElementById('asset-accessOrPlace').value = 'https://edu.gov.tw';
  document.getElementById('asset-handoffNote').value = '向資訊組申請移轉權限';
  document.getElementById('form-add-asset').dispatchEvent({ type: 'submit' });

  const assetListEl = document.getElementById('asset-list');
  const assetHtml = assetListEl.innerHTML;

  // 確認絕無 javascript: 超連結
  assert.doesNotMatch(assetHtml, /href\s*=\s*["']?\s*javascript:/i, '絕不可將 javascript: 渲染成 <a> 連結');
  assert.ok(assetHtml.includes('javascript:alert(1)'), '非 http(s) 字串應以純文字安全顯示');

  // 確認合法 https:// 產生具 rel="noopener noreferrer" 與 target="_blank" 的安全 <a> 連結
  const links = assetListEl.querySelectorAll('a');
  assert.equal(links.length, 1, '兩筆資料中應僅有合法 https:// 產生 1 個 <a> 連結');
  assert.equal(links[0].getAttribute('href'), 'https://edu.gov.tw');
  assert.equal(links[0].getAttribute('target'), '_blank');
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');

  // 點交打勾應更新儀表板點交進度
  const toggleBtn = assetListEl.querySelector('[data-action="toggle-asset"]');
  assert.ok(toggleBtn);
  toggleBtn.click();
  assert.equal(document.getElementById('stat-assets-progress').textContent, '1 / 2 項已點交');
  assert.deepEqual(env.consoleErrors, []);
});

test('E2E [使用者旅程 3e] JSON 匯出與匯入還原、A4 簽收清冊、列印、Markdown 摘要與重載持久化', async () => {
  const env = createBrowserSandbox();
  const { document, localStorage } = env;

  // 準備一組包含完整資訊的交接資料（套用幼兒園範本 + 填寫基本資料 + 完成一項任務 + 點交一項物品）
  document
    .getElementById('onboarding-template-grid')
    .querySelector('[data-template-id="kindergarten-all"]')
    .click();

  document.getElementById('meta-schoolName').value = '快樂附設幼兒園';
  document.getElementById('meta-schoolName').dispatchEvent({ type: 'input' });
  document.getElementById('meta-academicYear').value = '115學年度';
  document.getElementById('meta-academicYear').dispatchEvent({ type: 'input' });
  document.getElementById('meta-outgoingPerson').value = '張美玲園長';
  document.getElementById('meta-outgoingPerson').dispatchEvent({ type: 'input' });
  document.getElementById('meta-incomingPerson').value = '陳雅婷老師';
  document.getElementById('meta-incomingPerson').dispatchEvent({ type: 'input' });
  document.getElementById('meta-handoverDate').value = '2026-07-31';
  document.getElementById('meta-handoverDate').dispatchEvent({ type: 'input' });

  // 將第一筆任務推進到 done（點 2 次），並勾選第一筆物品
  const firstTaskId = document
    .getElementById('task-list')
    .querySelector('[data-action="cycle-task"]')
    .getAttribute('data-id');
  document.getElementById('task-list').querySelector('[data-action="cycle-task"]').click();
  document
    .getElementById('task-list')
    .querySelectorAll('[data-action="cycle-task"]')
    .find((b) => b.getAttribute('data-id') === firstTaskId)
    .click();
  document.getElementById('asset-list').querySelector('[data-action="toggle-asset"]').click();

  assert.equal(document.getElementById('stat-done').textContent, '1');
  assert.equal(document.getElementById('stat-assets-progress').textContent, '1 / 4 項已點交');

  // 1) 匯出 JSON 備份檔
  document.getElementById('btn-export-json').click();
  assert.equal(env.downloads.length, 1);
  const exported = env.downloads[0];
  assert.match(exported.filename, /\.json$/);
  assert.match(exported.mimeType, /application\/json/);

  const exportedParsed = JSON.parse(exported.content);
  assert.equal(exportedParsed.meta.schoolName, '快樂附設幼兒園');
  assert.equal(exportedParsed.tasks[0].status, 'done');
  assert.equal(exportedParsed.assets[0].checked, true);

  // 2) 清空目前資料夾
  document.getElementById('btn-reset-empty').click();
  assert.equal(document.getElementById('stat-total').textContent, '0');
  assert.equal(document.getElementById('onboarding-section').hidden, false);

  // 3) 測試防呆：匯入超過 5MB 檔案或畸形 JSON 應被攔截並顯示錯誤 toast
  const importInput = document.getElementById('input-import-file');
  importInput.files = [{ size: 6 * 1024 * 1024, content: '{}' }];
  importInput.dispatchEvent({ type: 'change' });
  assert.equal(document.getElementById('stat-total').textContent, '0');
  assert.match(document.getElementById('toast-container').textContent, /超過 5MB/);

  importInput.files = [{ size: 12, content: '{ broken json' }];
  importInput.dispatchEvent({ type: 'change' });
  assert.equal(document.getElementById('stat-total').textContent, '0');
  assert.match(document.getElementById('toast-container').textContent, /匯入失敗/);

  // 4) 匯入剛才匯出的合法 JSON 備份檔，驗證完整還原
  importInput.files = [{ size: Buffer.byteLength(exported.content, 'utf8'), content: exported.content }];
  importInput.dispatchEvent({ type: 'change' });

  assert.equal(document.getElementById('onboarding-section').hidden, true);
  assert.equal(document.getElementById('meta-schoolName').value, '快樂附設幼兒園');
  assert.equal(document.getElementById('meta-outgoingPerson').value, '張美玲園長');
  assert.equal(document.getElementById('meta-incomingPerson').value, '陳雅婷老師');
  assert.equal(document.getElementById('stat-total').textContent, '6');
  assert.equal(document.getElementById('stat-done').textContent, '1');
  assert.equal(document.getElementById('stat-assets-progress').textContent, '1 / 4 項已點交');

  // 5) 驗證 A4 正式簽收清冊 HTML（含三方簽章欄與基本資料）
  const printHtml = document.getElementById('print-sheet').innerHTML;
  assert.match(printHtml, /快樂附設幼兒園/);
  assert.match(printHtml, /115學年度 業務交接清冊與簽收單/);
  assert.match(printHtml, /張美玲園長/);
  assert.match(printHtml, /陳雅婷老師/);
  assert.match(printHtml, /移交人簽章/);
  assert.match(printHtml, /接任人簽章/);
  assert.match(printHtml, /監交人／主管簽章/);
  assert.match(printHtml, /☑ 已點交/);

  // 觸發列印按鈕應呼叫 window.print()
  document.getElementById('btn-print-quick').click();
  document.getElementById('btn-print-sheet').click();
  assert.equal(env.printCalls.length, 2);

  // 6) 複製與下載 Markdown 摘要
  document.getElementById('btn-copy-markdown').click();
  await Promise.resolve(); // 等待 clipboard Promise 解析
  assert.equal(env.clipboardWrites.length, 1);

  const md = env.clipboardWrites[0];
  assert.match(md, /# 校園業務交接清冊摘要/);
  assert.match(md, /快樂附設幼兒園/);
  assert.match(md, /張美玲園長/);
  assert.match(md, /陳雅婷老師/);
  assert.match(md, /## 三、交接清冊/);
  assert.match(md, /## 四、系統與物品清點/);
  assert.match(md, /## 五、學年行事曆提醒/);
  assert.match(md, /## 六、重要聯絡窗口/);
  assert.match(md, /## 七、正式交接簽收欄/);
  assert.match(md, /\| 移交人（張美玲園長）/);
  assert.match(md, /\| 接任人（陳雅婷老師）/);
  assert.match(md, /\| 監交人（單位主管）/);

  document.getElementById('btn-download-markdown').click();
  assert.equal(env.downloads.length, 2);
  assert.match(env.downloads[1].filename, /\.md$/);
  assert.equal(env.downloads[1].content, md);

  // 7) 模擬重新整理瀏覽器頁面：使用同一份 localStorage 建立新沙盒，驗證狀態自動還原
  const reloadedEnv = createBrowserSandbox({ localStorage });
  assert.deepEqual(reloadedEnv.consoleErrors, []);
  assert.equal(reloadedEnv.document.getElementById('onboarding-section').hidden, true);
  assert.equal(reloadedEnv.document.getElementById('meta-schoolName').value, '快樂附設幼兒園');
  assert.equal(reloadedEnv.document.getElementById('stat-total').textContent, '6');
  assert.equal(reloadedEnv.document.getElementById('stat-done').textContent, '1');
  assert.equal(reloadedEnv.document.getElementById('stat-assets-progress').textContent, '1 / 4 項已點交');
});

test('E2E [互動完整性] 行事曆排序增刪、聯絡窗口增刪、項目編輯刪除與彈窗 Escape 關閉', () => {
  const env = createBrowserSandbox();
  const { document } = env;

  // 1) 基本資料收合／展開切換
  const btnToggleMeta = document.getElementById('btn-toggle-meta');
  const metaBody = document.getElementById('meta-form-body');
  assert.equal(metaBody.hidden, false);
  btnToggleMeta.click();
  assert.equal(metaBody.hidden, true);
  assert.equal(btnToggleMeta.getAttribute('aria-expanded'), 'false');
  btnToggleMeta.click();
  assert.equal(metaBody.hidden, false);
  assert.equal(btnToggleMeta.getAttribute('aria-expanded'), 'true');

  // 2) 分頁二：學年行事曆新增（3 月與 8 月）應自動排成 8 月在前、3 月在後
  document.getElementById('tab-btn-calendar').click();
  assert.equal(document.getElementById('panel-calendar').hidden, false);

  document.getElementById('cal-month').value = '3';
  document.getElementById('cal-title').value = '下學期校外教學';
  document.getElementById('cal-note').value = '需提早投保';
  document.getElementById('form-add-calendar').dispatchEvent({ type: 'submit' });

  document.getElementById('cal-month').value = '8';
  document.getElementById('cal-title').value = '開學教室消毒';
  document.getElementById('cal-note').value = '開學前一週完成';
  document.getElementById('form-add-calendar').dispatchEvent({ type: 'submit' });

  const monthBadges = document
    .getElementById('calendar-list')
    .querySelectorAll('.month-badge-num')
    .map((el) => el.textContent);
  assert.deepEqual(monthBadges, ['8', '3'], '行事曆應依台灣學年度 8 月～7 月順序渲染');
  assert.equal(document.getElementById('badge-calendar').textContent, '2');

  // 刪除一筆行事曆
  document.getElementById('calendar-list').querySelector('[data-action="delete-calendar"]').click();
  assert.equal(document.getElementById('badge-calendar').textContent, '1');

  // 3) 分頁四：聯絡窗口新增與刪除（含 XSS 轉義檢查）
  document.getElementById('tab-btn-contacts').click();
  assert.equal(document.getElementById('panel-contacts').hidden, false);

  document.getElementById('contact-name').value = '陳師傅 <b>測試</b>';
  document.getElementById('contact-org').value = '永安水電行';
  document.getElementById('contact-phone').value = '0912-000-111';
  document.getElementById('contact-note').value = '冷氣急修';
  document.getElementById('form-add-contact').dispatchEvent({ type: 'submit' });

  assert.equal(document.getElementById('badge-contacts').textContent, '1');
  const contactHtml = document.getElementById('contact-list').innerHTML;
  assert.doesNotMatch(contactHtml, /<b>測試<\/b>/);
  assert.ok(contactHtml.includes('&lt;b&gt;測試&lt;/b&gt;'));

  document.getElementById('contact-list').querySelector('[data-action="delete-contact"]').click();
  assert.equal(document.getElementById('badge-contacts').textContent, '0');

  // 4) 交接項目新增 -> 編輯 -> 刪除，以及 Escape 關閉彈窗
  document.getElementById('tab-btn-tasks').click();
  document.getElementById('btn-add-task').click();
  assert.equal(document.getElementById('modal-task').hidden, false);
  document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(document.getElementById('modal-task').hidden, true, '按 Escape 應關閉開啟中的彈窗');

  document.getElementById('btn-add-task').click();
  document.getElementById('task-title').value = '原始交接標題';
  document.getElementById('form-task').dispatchEvent({ type: 'submit' });
  assert.equal(document.getElementById('stat-total').textContent, '1');

  document.getElementById('task-list').querySelector('[data-action="edit-task"]').click();
  assert.equal(document.getElementById('modal-task').hidden, false);
  assert.equal(document.getElementById('task-title').value, '原始交接標題');
  document.getElementById('task-title').value = '更新後交接標題';
  document.getElementById('form-task').dispatchEvent({ type: 'submit' });
  assert.match(document.getElementById('task-list').innerHTML, /更新後交接標題/);

  document.getElementById('task-list').querySelector('[data-action="delete-task"]').click();
  assert.equal(document.getElementById('stat-total').textContent, '0');
  assert.deepEqual(env.consoleErrors, []);
});


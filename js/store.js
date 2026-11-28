/**
 * 校園交接通 — 核心資料管理與純函式層
 * Dual-Mode：瀏覽器自動掛載 window.HandoverStore；Node.js 透過 module.exports 匯出。
 * 所有資料更新皆採不可變模式（回傳新物件），不直接修改傳入的 state。
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.HandoverStore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var STORAGE_KEY = 'campus_handover_assistant_v1';
  var SCHEMA_VERSION = 1;

  var VALID_CATEGORIES = ['系統帳號', '實體物品', '文件檔案', '例行業務', '特殊提醒'];
  var VALID_STATUSES = ['todo', 'doing', 'done'];
  var VALID_PRIORITIES = ['high', 'normal', 'low'];
  var VALID_ASSET_TYPES = ['系統', '物品'];

  var STATUS_LABELS = {
    todo: '待處理',
    doing: '交接中',
    done: '已完成'
  };

  var PRIORITY_LABELS = {
    high: '必做急件',
    normal: '一般事項',
    low: '參考資訊'
  };

  var NEXT_STATUS_MAP = {
    todo: 'doing',
    doing: 'done',
    done: 'todo'
  };

  var idCounter = 0;

  /**
   * 產生保證不重複的項目識別碼
   * @param {string} prefix
   * @returns {string}
   */
  function generateId(prefix) {
    idCounter += 1;
    var randomPart = Math.random().toString(36).slice(2, 7);
    return (prefix || 'item') + '_' + Date.now().toString(36) + '_' + idCounter + '_' + randomPart;
  }

  /**
   * 安全從對照表查詢自有屬性（避免命中原型鏈上的 toString / constructor 等屬性）
   */
  function lookupOwn(map, key, fallback) {
    if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key)) {
      return map[key];
    }
    return fallback;
  }

  /**
   * 安全將原始型別轉為字串（僅接受 string / number / boolean，物件與函式一律回傳空字串，
   * 避免 {"toString": null, "valueOf": null} 拋出 TypeError 或產生 "[object Object]"）
   */
  function toSafeString(value) {
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    return '';
  }

  /**
   * 判斷是否為純物件（排除 null 與陣列）
   */
  function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /**
   * 取得目前 ISO 時間字串
   */
  function nowIso() {
    return new Date().toISOString();
  }

  /**
   * 確保陣列內所有項目 id 皆唯一（若遇重複 id 自動重新指派新 id）
   */
  function dedupeIds(items, prefix) {
    var seen = new Set();
    return items.map(function (item) {
      var id = item.id;
      if (!id || seen.has(id)) {
        id = generateId(prefix);
        seen.add(id);
        return Object.assign({}, item, { id: id });
      }
      seen.add(id);
      return item;
    });
  }

  /**
   * 清洗 Markdown 表格儲存格文字（移除管線符號與換行，避免破壞表格排版）
   */
  function sanitizeTableCell(str) {
    return toSafeString(str).replace(/[|\r\n]+/g, ' ').trim();
  }

  /**
   * 跳脫 HTML 特殊字元，防止 XSS 注入
   * @param {*} str
   * @returns {string}
   */
  function escapeHtml(str) {
    var safe = toSafeString(str);
    if (!safe) {
      return '';
    }
    return safe
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * 正規化單筆交接任務欄位
   */
  function normalizeTask(raw) {
    var src = isPlainObject(raw) ? raw : {};
    var category = VALID_CATEGORIES.indexOf(src.category) !== -1 ? src.category : '例行業務';
    var priority = VALID_PRIORITIES.indexOf(src.priority) !== -1 ? src.priority : 'normal';
    var status = VALID_STATUSES.indexOf(src.status) !== -1 ? src.status : 'todo';
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('task'),
      title: toSafeString(src.title).trim(),
      category: category,
      priority: priority,
      status: status,
      location: toSafeString(src.location).trim(),
      detail: toSafeString(src.detail).trim()
    };
  }

  /**
   * 正規化單筆學年行事曆欄位
   */
  function normalizeCalendarItem(raw) {
    var src = isPlainObject(raw) ? raw : {};
    var parsedMonth = parseInt(src.month, 10);
    var month = !Number.isNaN(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : 8;
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('cal'),
      month: month,
      title: toSafeString(src.title).trim(),
      note: toSafeString(src.note).trim()
    };
  }

  /**
   * 正規化單筆系統／物品清點欄位
   */
  function normalizeAsset(raw) {
    var src = isPlainObject(raw) ? raw : {};
    var type = VALID_ASSET_TYPES.indexOf(src.type) !== -1 ? src.type : '物品';
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('asset'),
      type: type,
      name: toSafeString(src.name).trim(),
      accessOrPlace: toSafeString(src.accessOrPlace).trim(),
      handoffNote: toSafeString(src.handoffNote).trim(),
      checked: Boolean(src.checked)
    };
  }

  /**
   * 正規化單筆聯絡窗口欄位
   */
  function normalizeContact(raw) {
    var src = isPlainObject(raw) ? raw : {};
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('contact'),
      name: toSafeString(src.name).trim(),
      org: toSafeString(src.org).trim(),
      phone: toSafeString(src.phone).trim(),
      note: toSafeString(src.note).trim()
    };
  }

  /**
   * 正規化基本資料 meta 欄位（採白名單防止多餘或惡意鍵污染）
   */
  function normalizeMeta(raw, fallback) {
    var base = fallback || {
      schoolName: '',
      academicYear: '115學年度',
      roleName: '',
      outgoingPerson: '',
      incomingPerson: '',
      handoverDate: '',
      notes: ''
    };
    var src = isPlainObject(raw) ? raw : {};
    return {
      schoolName: src.schoolName !== undefined ? toSafeString(src.schoolName) : base.schoolName,
      academicYear: src.academicYear !== undefined ? toSafeString(src.academicYear) : base.academicYear,
      roleName: src.roleName !== undefined ? toSafeString(src.roleName) : base.roleName,
      outgoingPerson: src.outgoingPerson !== undefined ? toSafeString(src.outgoingPerson) : base.outgoingPerson,
      incomingPerson: src.incomingPerson !== undefined ? toSafeString(src.incomingPerson) : base.incomingPerson,
      handoverDate: src.handoverDate !== undefined ? toSafeString(src.handoverDate) : base.handoverDate,
      notes: src.notes !== undefined ? toSafeString(src.notes) : base.notes
    };
  }

  /**
   * 依台灣學年度順序（8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7 月）排序行事曆
   * @param {Array} calendar
   * @returns {Array} 新排序陣列（不修改原陣列）
   */
  function sortCalendarByAcademicYear(calendar) {
    if (!Array.isArray(calendar)) {
      return [];
    }
    function weight(month) {
      var m = parseInt(month, 10);
      if (Number.isNaN(m) || m < 1 || m > 12) {
        return 99;
      }
      return m >= 8 ? m - 8 : m + 4;
    }
    return calendar.slice().sort(function (a, b) {
      return weight(a && a.month) - weight(b && b.month);
    });
  }

  /**
   * 建立空白交接狀態物件
   * @returns {object}
   */
  function createEmptyState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      templateId: null,
      updatedAt: nowIso(),
      meta: {
        schoolName: '',
        academicYear: '115學年度',
        roleName: '',
        outgoingPerson: '',
        incomingPerson: '',
        handoverDate: '',
        notes: ''
      },
      tasks: [],
      calendar: [],
      assets: [],
      contacts: []
    };
  }

  /**
   * 依校園範本產生完整交接狀態（自動補上唯一 id 並套用覆寫基本資料）
   * @param {object} template
   * @param {object} [metaOverrides]
   * @returns {object}
   */
  function createStateFromTemplate(template, metaOverrides) {
    var empty = createEmptyState();
    if (!isPlainObject(template)) {
      return updateMeta(empty, metaOverrides);
    }

    var withDefaultMeta = normalizeMeta(template.defaultMeta, empty.meta);
    var mergedMeta = normalizeMeta(metaOverrides, withDefaultMeta);

    var tasks = Array.isArray(template.tasks)
      ? template.tasks.map(function (t) {
          var item = normalizeTask(t);
          item.id = generateId('task');
          return item;
        })
      : [];

    var calendar = Array.isArray(template.calendar)
      ? sortCalendarByAcademicYear(
          template.calendar.map(function (c) {
            var item = normalizeCalendarItem(c);
            item.id = generateId('cal');
            return item;
          })
        )
      : [];

    var assets = Array.isArray(template.assets)
      ? template.assets.map(function (a) {
          var item = normalizeAsset(a);
          item.id = generateId('asset');
          return item;
        })
      : [];

    var contacts = Array.isArray(template.contacts)
      ? template.contacts.map(function (c) {
          var item = normalizeContact(c);
          item.id = generateId('contact');
          return item;
        })
      : [];

    return {
      schemaVersion: SCHEMA_VERSION,
      templateId: typeof template.id === 'string' && template.id ? template.id : null,
      updatedAt: nowIso(),
      meta: mergedMeta,
      tasks: tasks,
      calendar: calendar,
      assets: assets,
      contacts: contacts
    };
  }

  /**
   * 更新交接基本資料
   */
  function updateMeta(state, patch) {
    var base = isPlainObject(state) ? state : createEmptyState();
    if (!isPlainObject(patch)) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      meta: normalizeMeta(patch, base.meta)
    });
  }

  /**
   * 新增一筆交接清冊項目
   */
  function addTask(state, taskInput) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var normalized = normalizeTask(taskInput);
    if (!normalized.title) {
      return base;
    }
    normalized.id = generateId('task');
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      tasks: (Array.isArray(base.tasks) ? base.tasks : []).concat([normalized])
    });
  }

  /**
   * 更新指定交接項目
   */
  function updateTask(state, taskId, patch) {
    var base = isPlainObject(state) ? state : createEmptyState();
    if (!Array.isArray(base.tasks) || !isPlainObject(patch)) {
      return base;
    }
    var found = false;
    var nextTasks = base.tasks.map(function (task) {
      if (task.id !== taskId) {
        return task;
      }
      found = true;
      var merged = Object.assign({}, task, patch, { id: task.id });
      var normalized = normalizeTask(merged);
      if (!normalized.title) {
        normalized.title = task.title;
      }
      return normalized;
    });
    if (!found) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      tasks: nextTasks
    });
  }

  /**
   * 刪除指定交接項目
   */
  function deleteTask(state, taskId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var list = Array.isArray(base.tasks) ? base.tasks : [];
    var nextTasks = list.filter(function (task) {
      return task.id !== taskId;
    });
    if (nextTasks.length === list.length) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      tasks: nextTasks
    });
  }

  /**
   * 循環切換交接項目狀態：todo -> doing -> done -> todo
   */
  function cycleTaskStatus(state, taskId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    if (!Array.isArray(base.tasks)) {
      return base;
    }
    var found = false;
    var nextTasks = base.tasks.map(function (task) {
      if (task.id !== taskId) {
        return task;
      }
      found = true;
      var nextStatus = lookupOwn(NEXT_STATUS_MAP, task.status, 'todo');
      return Object.assign({}, task, { status: nextStatus });
    });
    if (!found) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      tasks: nextTasks
    });
  }

  /**
   * 依關鍵字與多條件篩選交接清冊項目
   * 關鍵字大小寫不敏感，比對 title、location、detail
   */
  function filterTasks(tasks, filters) {
    if (!Array.isArray(tasks)) {
      return [];
    }
    var f = isPlainObject(filters) ? filters : {};
    var keyword = toSafeString(f.keyword).trim().toLowerCase();
    var category = toSafeString(f.category).trim();
    var status = toSafeString(f.status).trim();
    var priority = toSafeString(f.priority).trim();

    return tasks.filter(function (task) {
      if (!task) {
        return false;
      }
      if (category && category !== 'all' && task.category !== category) {
        return false;
      }
      if (status && status !== 'all' && task.status !== status) {
        return false;
      }
      if (priority && priority !== 'all' && task.priority !== priority) {
        return false;
      }
      if (keyword) {
        var haystack = (
          toSafeString(task.title) +
          ' ' +
          toSafeString(task.location) +
          ' ' +
          toSafeString(task.detail)
        ).toLowerCase();
        if (haystack.indexOf(keyword) === -1) {
          return false;
        }
      }
      return true;
    });
  }

  /**
   * 計算交接進度儀表板統計數據
   */
  function computeStats(state) {
    var tasks = isPlainObject(state) && Array.isArray(state.tasks) ? state.tasks : [];
    var assets = isPlainObject(state) && Array.isArray(state.assets) ? state.assets : [];

    var total = tasks.length;
    var todo = 0;
    var doing = 0;
    var done = 0;
    var highPending = 0;

    for (var i = 0; i < tasks.length; i += 1) {
      var task = tasks[i];
      if (!task) continue;
      if (task.status === 'done') {
        done += 1;
      } else if (task.status === 'doing') {
        doing += 1;
      } else {
        todo += 1;
      }
      if (task.priority === 'high' && task.status !== 'done') {
        highPending += 1;
      }
    }

    var assetsTotal = assets.length;
    var assetsChecked = 0;
    for (var j = 0; j < assets.length; j += 1) {
      if (assets[j] && assets[j].checked) {
        assetsChecked += 1;
      }
    }

    var progressPercent = total === 0 ? 0 : Math.round((done / total) * 100);

    return {
      total: total,
      todo: todo,
      doing: doing,
      done: done,
      highPending: highPending,
      progressPercent: progressPercent,
      assetsTotal: assetsTotal,
      assetsChecked: assetsChecked
    };
  }

  /**
   * 新增學年行事曆提醒（並自動依學年度 8 月～7 月排序）
   */
  function addCalendarItem(state, item) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var normalized = normalizeCalendarItem(item);
    if (!normalized.title) {
      return base;
    }
    normalized.id = generateId('cal');
    var list = (Array.isArray(base.calendar) ? base.calendar : []).concat([normalized]);
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      calendar: sortCalendarByAcademicYear(list)
    });
  }

  /**
   * 刪除指定學年行事曆提醒
   */
  function deleteCalendarItem(state, itemId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var list = Array.isArray(base.calendar) ? base.calendar : [];
    var next = list.filter(function (c) {
      return c.id !== itemId;
    });
    if (next.length === list.length) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      calendar: next
    });
  }

  /**
   * 新增系統帳號或實體物品清點項目
   */
  function addAsset(state, asset) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var normalized = normalizeAsset(asset);
    if (!normalized.name) {
      return base;
    }
    normalized.id = generateId('asset');
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      assets: (Array.isArray(base.assets) ? base.assets : []).concat([normalized])
    });
  }

  /**
   * 切換系統／物品點交勾選狀態
   */
  function toggleAssetChecked(state, assetId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    if (!Array.isArray(base.assets)) {
      return base;
    }
    var found = false;
    var next = base.assets.map(function (asset) {
      if (asset.id !== assetId) {
        return asset;
      }
      found = true;
      return Object.assign({}, asset, { checked: !asset.checked });
    });
    if (!found) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      assets: next
    });
  }

  /**
   * 刪除指定系統／物品清點項目
   */
  function deleteAsset(state, assetId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var list = Array.isArray(base.assets) ? base.assets : [];
    var next = list.filter(function (a) {
      return a.id !== assetId;
    });
    if (next.length === list.length) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      assets: next
    });
  }

  /**
   * 新增重要聯絡窗口
   */
  function addContact(state, contact) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var normalized = normalizeContact(contact);
    if (!normalized.name) {
      return base;
    }
    normalized.id = generateId('contact');
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      contacts: (Array.isArray(base.contacts) ? base.contacts : []).concat([normalized])
    });
  }

  /**
   * 刪除指定聯絡窗口
   */
  function deleteContact(state, contactId) {
    var base = isPlainObject(state) ? state : createEmptyState();
    var list = Array.isArray(base.contacts) ? base.contacts : [];
    var next = list.filter(function (c) {
      return c.id !== contactId;
    });
    if (next.length === list.length) {
      return base;
    }
    return Object.assign({}, base, {
      updatedAt: nowIso(),
      contacts: next
    });
  }

  /**
   * 將交接狀態匯出為格式化 JSON 字串
   */
  function exportStateToJson(state) {
    var target = isPlainObject(state) ? state : createEmptyState();
    return JSON.stringify(target, null, 2);
  }

  /**
   * 解析並嚴格驗證匯入的交接 JSON 檔案
   * @param {string} jsonString
   * @returns {{ ok: true, state: object } | { ok: false, error: string }}
   */
  function importStateFromJson(jsonString) {
    if (typeof jsonString !== 'string' || !jsonString.trim()) {
      return {
        ok: false,
        error: '檔案內容是空的，請重新選擇有效的交接備份檔（.json）。'
      };
    }

    var parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch (err) {
      return {
        ok: false,
        error: '檔案格式錯誤，這不是有效的 JSON 交接備份檔，請確認沒有誤選其他檔案。'
      };
    }

    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        error: '交接檔結構不正確，無法辨識為校園交接資料。'
      };
    }

    if (parsed.schemaVersion !== undefined) {
      if (
        typeof parsed.schemaVersion !== 'number' ||
        !Number.isInteger(parsed.schemaVersion) ||
        parsed.schemaVersion < 1 ||
        parsed.schemaVersion > SCHEMA_VERSION
      ) {
        return {
          ok: false,
          error: '這份交接檔的版本過新或格式不相容，請更新系統後再匯入。'
        };
      }
    }

    if (!isPlainObject(parsed.meta) || !Array.isArray(parsed.tasks)) {
      return {
        ok: false,
        error: '交接檔缺少必要欄位（基本資料或交接清冊），無法還原資料。'
      };
    }

    if (parsed.calendar !== undefined && !Array.isArray(parsed.calendar)) {
      return {
        ok: false,
        error: '交接檔中的「學年行事曆」格式異常，無法匯入。'
      };
    }
    if (parsed.assets !== undefined && !Array.isArray(parsed.assets)) {
      return {
        ok: false,
        error: '交接檔中的「系統與物品清點」格式異常，無法匯入。'
      };
    }
    if (parsed.contacts !== undefined && !Array.isArray(parsed.contacts)) {
      return {
        ok: false,
        error: '交接檔中的「重要聯絡窗口」格式異常，無法匯入。'
      };
    }

    try {
      var cleanTasks = dedupeIds(
        parsed.tasks
          .map(normalizeTask)
          .filter(function (t) {
            return t.title.length > 0;
          }),
        'task'
      );

      var cleanCalendar = dedupeIds(
        sortCalendarByAcademicYear(
          (parsed.calendar || [])
            .map(normalizeCalendarItem)
            .filter(function (c) {
              return c.title.length > 0;
            })
        ),
        'cal'
      );

      var cleanAssets = dedupeIds(
        (parsed.assets || [])
          .map(normalizeAsset)
          .filter(function (a) {
            return a.name.length > 0;
          }),
        'asset'
      );

      var cleanContacts = dedupeIds(
        (parsed.contacts || [])
          .map(normalizeContact)
          .filter(function (c) {
            return c.name.length > 0;
          }),
        'contact'
      );

      var cleanState = {
        schemaVersion: SCHEMA_VERSION,
        templateId: typeof parsed.templateId === 'string' && parsed.templateId ? parsed.templateId : null,
        updatedAt:
          typeof parsed.updatedAt === 'string' && !Number.isNaN(Date.parse(parsed.updatedAt))
            ? parsed.updatedAt
            : nowIso(),
        meta: normalizeMeta(parsed.meta),
        tasks: cleanTasks,
        calendar: cleanCalendar,
        assets: cleanAssets,
        contacts: cleanContacts
      };

      return {
        ok: true,
        state: cleanState
      };
    } catch (normalizeErr) {
      return {
        ok: false,
        error: '交接檔內容格式異常，無法安全還原資料，請確認檔案是否損毀。'
      };
    }
  }

  /**
   * 產生結構化中文 Markdown 交接摘要（可供貼到文件、Email 或列印歸檔）
   */
  function generateMarkdownSummary(state) {
    var safe = isPlainObject(state) ? state : createEmptyState();
    var meta = normalizeMeta(safe.meta);
    var stats = computeStats(safe);
    var tasks = Array.isArray(safe.tasks) ? safe.tasks : [];
    var assets = Array.isArray(safe.assets) ? safe.assets : [];
    var calendar = sortCalendarByAcademicYear(Array.isArray(safe.calendar) ? safe.calendar : []);
    var contacts = Array.isArray(safe.contacts) ? safe.contacts : [];

    var lines = [];
    var titleSchool = meta.schoolName || '（未填寫學校名稱）';
    var titleRole = meta.roleName || '（未填寫職務／處室）';

    lines.push('# 校園業務交接清冊摘要');
    lines.push('');
    lines.push('## 一、基本交接資料');
    lines.push('- **學校名稱**：' + titleSchool);
    lines.push('- **學年度**：' + (meta.academicYear || '（未填寫）'));
    lines.push('- **交接職務／處室**：' + titleRole);
    lines.push('- **移交人**：' + (meta.outgoingPerson || '（未填寫）'));
    lines.push('- **接任人**：' + (meta.incomingPerson || '（未填寫）'));
    lines.push('- **預計交接日期**：' + (meta.handoverDate || '（未填寫）'));
    if (meta.notes) {
      lines.push('- **整體交接備註**：' + meta.notes);
    }
    lines.push('');

    lines.push('## 二、交接進度總覽');
    lines.push(
      '- **整體完成率**：' +
        stats.progressPercent +
        '%（已完成 ' +
        stats.done +
        '／總計 ' +
        stats.total +
        ' 項）'
    );
    lines.push(
      '- **狀態分布**：待處理 ' +
        stats.todo +
        ' 項｜交接中 ' +
        stats.doing +
        ' 項｜已完成 ' +
        stats.done +
        ' 項｜必做急件未完成 ' +
        stats.highPending +
        ' 項'
    );
    lines.push(
      '- **系統與物品點交**：已點交 ' + stats.assetsChecked + '／總計 ' + stats.assetsTotal + ' 項'
    );
    lines.push('');

    lines.push('## 三、交接清冊');
    if (tasks.length === 0) {
      lines.push('_尚無交接項目_');
    } else {
      for (var i = 0; i < tasks.length; i += 1) {
        var t = tasks[i];
        var box = t.status === 'done' ? '[x]' : '[ ]';
        var stLabel = lookupOwn(STATUS_LABELS, t.status, '待處理');
        var prLabel = lookupOwn(PRIORITY_LABELS, t.priority, '一般事項');
        lines.push(
          '- ' +
            box +
            ' **[' +
            t.category +
            '｜' +
            prLabel +
            '｜' +
            stLabel +
            ']** ' +
            t.title
        );
        if (t.location) {
          lines.push('  - 存放位置／管道：' + t.location);
        }
        if (t.detail) {
          lines.push('  - 說明與注意事項：' + t.detail);
        }
      }
    }
    lines.push('');

    lines.push('## 四、系統與物品清點');
    if (assets.length === 0) {
      lines.push('_尚無系統或物品清點紀錄_');
    } else {
      for (var j = 0; j < assets.length; j += 1) {
        var a = assets[j];
        var checkedMark = a.checked ? '[x]' : '[ ]';
        lines.push('- ' + checkedMark + ' **[' + a.type + ']** ' + a.name);
        if (a.accessOrPlace) {
          lines.push('  - 網址／存放位置：' + a.accessOrPlace);
        }
        if (a.handoffNote) {
          lines.push('  - 交接方式：' + a.handoffNote);
        }
      }
    }
    lines.push('');

    lines.push('## 五、學年行事曆提醒（8 月～7 月）');
    if (calendar.length === 0) {
      lines.push('_尚無學年行事曆提醒_');
    } else {
      for (var k = 0; k < calendar.length; k += 1) {
        var c = calendar[k];
        var noteText = c.note ? ' — ' + c.note : '';
        lines.push('- **' + c.month + ' 月**：' + c.title + noteText);
      }
    }
    lines.push('');

    lines.push('## 六、重要聯絡窗口');
    if (contacts.length === 0) {
      lines.push('_尚無聯絡窗口紀錄_');
    } else {
      for (var m = 0; m < contacts.length; m += 1) {
        var ct = contacts[m];
        var parts = [ct.name];
        if (ct.org) parts.push('（' + ct.org + '）');
        if (ct.phone) parts.push('電話：' + ct.phone);
        if (ct.note) parts.push('備註：' + ct.note);
        lines.push('- ' + parts.join('｜'));
      }
    }
    lines.push('');

    lines.push('## 七、正式交接簽收欄');
    lines.push('');
    lines.push('| 角色 | 簽名／蓋章 | 日期 |');
    lines.push('|---|---|---|');
    lines.push('| 移交人（' + (sanitizeTableCell(meta.outgoingPerson) || '　　　') + '） |  |  |');
    lines.push('| 接任人（' + (sanitizeTableCell(meta.incomingPerson) || '　　　') + '） |  |  |');
    lines.push('| 監交人（單位主管） |  |  |');
    lines.push('');

    return lines.join('\n');
  }

  /**
   * 取得預設瀏覽器 localStorage（安全捕捉隱私模式 SecurityError）
   */
  function resolveStorage(customStorage) {
    if (customStorage) {
      return customStorage;
    }
    try {
      if (root && root.localStorage) {
        return root.localStorage;
      }
    } catch (err) {
      return null;
    }
    return null;
  }

  /**
   * 安全從 storage 讀取交接狀態（遇損毀資料或禁用 storage 回傳 null）
   */
  function loadFromStorage(storage) {
    var target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') {
      return null;
    }
    try {
      var raw = target.getItem(STORAGE_KEY);
      if (!raw) {
        return null;
      }
      var result = importStateFromJson(raw);
      return result.ok ? result.state : null;
    } catch (err) {
      return null;
    }
  }

  /**
   * 安全將交接狀態寫入 storage（遇空間不足或隱私模式禁用回傳 false）
   */
  function saveToStorage(state, storage) {
    var target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') {
      return false;
    }
    try {
      var json = exportStateToJson(state);
      target.setItem(STORAGE_KEY, json);
      return true;
    } catch (err) {
      return false;
    }
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION,
    escapeHtml: escapeHtml,
    createEmptyState: createEmptyState,
    createStateFromTemplate: createStateFromTemplate,
    updateMeta: updateMeta,
    addTask: addTask,
    updateTask: updateTask,
    deleteTask: deleteTask,
    cycleTaskStatus: cycleTaskStatus,
    filterTasks: filterTasks,
    computeStats: computeStats,
    sortCalendarByAcademicYear: sortCalendarByAcademicYear,
    addCalendarItem: addCalendarItem,
    deleteCalendarItem: deleteCalendarItem,
    addAsset: addAsset,
    toggleAssetChecked: toggleAssetChecked,
    deleteAsset: deleteAsset,
    addContact: addContact,
    deleteContact: deleteContact,
    exportStateToJson: exportStateToJson,
    importStateFromJson: importStateFromJson,
    generateMarkdownSummary: generateMarkdownSummary,
    loadFromStorage: loadFromStorage,
    saveToStorage: saveToStorage
  };
});

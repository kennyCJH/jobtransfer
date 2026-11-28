'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const Templates = require('../js/templates.js');
const Store = require('../js/store.js');

// ============================================================
// 1. 校園範本模組 (HandoverTemplates) 測試
// ============================================================
test('HandoverTemplates 應匯出符合規格的常數與標籤對照', () => {
  assert.deepEqual(Templates.CATEGORIES, [
    '系統帳號',
    '實體物品',
    '文件檔案',
    '例行業務',
    '特殊提醒'
  ]);
  assert.deepEqual(Templates.STATUSES, ['todo', 'doing', 'done']);
  assert.deepEqual(Templates.STATUS_LABELS, {
    todo: '待處理',
    doing: '交接中',
    done: '已完成'
  });
  assert.deepEqual(Templates.PRIORITIES, ['high', 'normal', 'low']);
  assert.deepEqual(Templates.PRIORITY_LABELS, {
    high: '必做急件',
    normal: '一般事項',
    low: '參考資訊'
  });
});

test('TEMPLATES 應包含 6 套結構完整的台灣國中小與幼兒園實務範本', () => {
  assert.ok(Array.isArray(Templates.TEMPLATES));
  assert.equal(Templates.TEMPLATES.length, 6);

  const ids = new Set();
  let k12Count = 0;
  let preschoolCount = 0;

  for (const tpl of Templates.TEMPLATES) {
    assert.ok(typeof tpl.id === 'string' && tpl.id.length > 0);
    assert.ok(!ids.has(tpl.id), `範本 id 重複：${tpl.id}`);
    ids.add(tpl.id);

    assert.ok(typeof tpl.icon === 'string' && tpl.icon.length > 0);
    assert.ok(typeof tpl.name === 'string' && tpl.name.length > 0);
    assert.ok(tpl.stage === '國中小' || tpl.stage === '幼兒園');
    if (tpl.stage === '國中小') k12Count += 1;
    if (tpl.stage === '幼兒園') preschoolCount += 1;

    assert.ok(typeof tpl.summary === 'string' && tpl.summary.length > 0);
    assert.ok(tpl.defaultMeta && typeof tpl.defaultMeta.roleName === 'string');
    assert.ok(typeof tpl.defaultMeta.notes === 'string');

    assert.ok(Array.isArray(tpl.tasks) && tpl.tasks.length >= 5, `${tpl.id} 至少需 5 項交接任務`);
    for (const task of tpl.tasks) {
      assert.ok(typeof task.title === 'string' && task.title.length > 0);
      assert.ok(Templates.CATEGORIES.includes(task.category), `無效分類：${task.category}`);
      assert.ok(Templates.PRIORITIES.includes(task.priority), `無效優先級：${task.priority}`);
      assert.ok(Templates.STATUSES.includes(task.status), `無效狀態：${task.status}`);
      assert.equal(typeof task.location, 'string');
      assert.equal(typeof task.detail, 'string');
    }

    assert.ok(Array.isArray(tpl.calendar) && tpl.calendar.length >= 4, `${tpl.id} 至少需 4 項行事曆提醒`);
    for (const cal of tpl.calendar) {
      assert.ok(Number.isInteger(cal.month) && cal.month >= 1 && cal.month <= 12);
      assert.ok(typeof cal.title === 'string' && cal.title.length > 0);
      assert.equal(typeof cal.note, 'string');
    }

    assert.ok(Array.isArray(tpl.assets) && tpl.assets.length >= 4, `${tpl.id} 至少需 4 項系統與物品`);
    for (const asset of tpl.assets) {
      assert.ok(asset.type === '系統' || asset.type === '物品');
      assert.ok(typeof asset.name === 'string' && asset.name.length > 0);
      assert.equal(typeof asset.accessOrPlace, 'string');
      assert.equal(typeof asset.handoffNote, 'string');
      assert.equal(asset.checked, false);
    }

    assert.ok(Array.isArray(tpl.contacts) && tpl.contacts.length >= 3, `${tpl.id} 至少需 3 筆聯絡窗口`);
    for (const contact of tpl.contacts) {
      assert.ok(typeof contact.name === 'string' && contact.name.length > 0);
      assert.equal(typeof contact.org, 'string');
      assert.equal(typeof contact.phone, 'string');
      assert.equal(typeof contact.note, 'string');
    }
  }

  assert.equal(k12Count, 5);
  assert.equal(preschoolCount, 1);

  // 驗證幼兒園範本包含實務核心項目
  const kindergarten = Templates.TEMPLATES.find((t) => t.stage === '幼兒園');
  const fullText = JSON.stringify(kindergarten);
  assert.match(fullText, /過敏/);
  assert.match(fullText, /用藥|餵藥/);
  assert.match(fullText, /接送/);
  assert.match(fullText, /幼生/);
});

test('getTemplateById 應依 id 回傳對應範本，找不到則回傳 null', () => {
  const academic = Templates.getTemplateById('elementary-academic');
  assert.ok(academic);
  assert.equal(academic.id, 'elementary-academic');

  assert.equal(Templates.getTemplateById('not-exist-id'), null);
  assert.equal(Templates.getTemplateById(''), null);
  assert.equal(Templates.getTemplateById(null), null);
  assert.equal(Templates.getTemplateById(undefined), null);
});

// ============================================================
// 2. 狀態建立與基本資料 (createEmptyState / createStateFromTemplate / updateMeta)
// ============================================================
test('createEmptyState 應建立符合介面合約的空白狀態', () => {
  assert.equal(Store.STORAGE_KEY, 'campus_handover_assistant_v1');
  assert.equal(Store.SCHEMA_VERSION, 1);

  const state = Store.createEmptyState();
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.templateId, null);
  assert.ok(typeof state.updatedAt === 'string' && !Number.isNaN(Date.parse(state.updatedAt)));
  assert.deepEqual(state.meta, {
    schoolName: '',
    academicYear: '115學年度',
    roleName: '',
    outgoingPerson: '',
    incomingPerson: '',
    handoverDate: '',
    notes: ''
  });
  assert.deepEqual(state.tasks, []);
  assert.deepEqual(state.calendar, []);
  assert.deepEqual(state.assets, []);
  assert.deepEqual(state.contacts, []);
});

test('createStateFromTemplate 應自動補上唯一 id、套用 metaOverrides 且不污染原範本', () => {
  const tpl = Templates.getTemplateById('elementary-academic');
  const state = Store.createStateFromTemplate(tpl, {
    schoolName: '快樂國小',
    outgoingPerson: '陳老師',
    incomingPerson: '林老師'
  });

  assert.equal(state.schemaVersion, 1);
  assert.equal(state.templateId, 'elementary-academic');
  assert.equal(state.meta.schoolName, '快樂國小');
  assert.equal(state.meta.roleName, tpl.defaultMeta.roleName);
  assert.equal(state.meta.outgoingPerson, '陳老師');
  assert.equal(state.meta.incomingPerson, '林老師');

  // 檢查全部項目皆有唯一 id
  const allIds = [
    ...state.tasks.map((x) => x.id),
    ...state.calendar.map((x) => x.id),
    ...state.assets.map((x) => x.id),
    ...state.contacts.map((x) => x.id)
  ];
  assert.equal(allIds.length, new Set(allIds).size);
  for (const id of allIds) {
    assert.ok(typeof id === 'string' && id.length > 0);
  }

  // 修改新 state 不應影響原始範本
  state.tasks[0].title = '已修改標題';
  const freshTpl = Templates.getTemplateById('elementary-academic');
  assert.notEqual(freshTpl.tasks[0].title, '已修改標題');
});

test('updateMeta 應回傳新狀態且不突變原狀態', () => {
  const state = Store.createEmptyState();
  const next = Store.updateMeta(state, {
    schoolName: '陽光國中',
    handoverDate: '2026-07-31'
  });

  assert.notEqual(next, state);
  assert.equal(state.meta.schoolName, '');
  assert.equal(next.meta.schoolName, '陽光國中');
  assert.equal(next.meta.handoverDate, '2026-07-31');
  assert.equal(next.meta.academicYear, '115學年度');
});

// ============================================================
// 3. 交接清冊 CRUD 與狀態循環
// ============================================================
test('addTask / updateTask / deleteTask / cycleTaskStatus 應正確運作並維持不可變性', () => {
  const s0 = Store.createEmptyState();

  // 空白標題不應新增
  const sIgnored = Store.addTask(s0, { title: '   ' });
  assert.equal(sIgnored.tasks.length, 0);

  // 新增任務（含預設值補齊）
  const s1 = Store.addTask(s0, {
    title: '校務系統權限移交',
    category: '系統帳號',
    priority: 'high',
    location: '教務處共用雲端',
    detail: '請資訊組協助開通新承辦人帳號'
  });
  assert.equal(s0.tasks.length, 0);
  assert.equal(s1.tasks.length, 1);
  const taskId = s1.tasks[0].id;
  assert.equal(s1.tasks[0].status, 'todo');

  // 更新任務
  const s2 = Store.updateTask(s1, taskId, {
    title: '校務行政系統權限移交（含學籍）',
    priority: 'normal'
  });
  assert.equal(s1.tasks[0].priority, 'high');
  assert.equal(s2.tasks[0].title, '校務行政系統權限移交（含學籍）');
  assert.equal(s2.tasks[0].priority, 'normal');

  // 狀態循環 todo -> doing -> done -> todo
  const s3 = Store.cycleTaskStatus(s2, taskId);
  assert.equal(s3.tasks[0].status, 'doing');
  const s4 = Store.cycleTaskStatus(s3, taskId);
  assert.equal(s4.tasks[0].status, 'done');
  const s5 = Store.cycleTaskStatus(s4, taskId);
  assert.equal(s5.tasks[0].status, 'todo');

  // 刪除任務
  const s6 = Store.deleteTask(s5, taskId);
  assert.equal(s5.tasks.length, 1);
  assert.equal(s6.tasks.length, 0);
});

// ============================================================
// 4. 關鍵字與多條件篩選 (filterTasks)
// ============================================================
test('filterTasks 應支援關鍵字（title/location/detail 大小寫不敏感）與多條件組合篩選', () => {
  const tasks = [
    {
      id: 't1',
      title: '全國特教通報網 IEP 移交',
      category: '系統帳號',
      priority: 'high',
      status: 'todo',
      location: '輔導處上鎖鐵櫃 A1',
      detail: '需由校長核章變更管理員'
    },
    {
      id: 't2',
      title: '教室鑰匙點交',
      category: '實體物品',
      priority: 'high',
      status: 'done',
      location: '總務處鑰匙箱',
      detail: '共 3 把備用鑰匙'
    },
    {
      id: 't3',
      title: '班費結算清冊',
      category: '文件檔案',
      priority: 'normal',
      status: 'doing',
      location: 'Google Drive 班務資料夾',
      detail: '含收據掃描檔與餘額交接'
    }
  ];

  // 大小寫不敏感搜尋 title
  assert.deepEqual(
    Store.filterTasks(tasks, { keyword: 'iep' }).map((t) => t.id),
    ['t1']
  );

  // 搜尋 location
  assert.deepEqual(
    Store.filterTasks(tasks, { keyword: 'google drive' }).map((t) => t.id),
    ['t3']
  );

  // 搜尋 detail
  assert.deepEqual(
    Store.filterTasks(tasks, { keyword: '備用鑰匙' }).map((t) => t.id),
    ['t2']
  );

  // 多條件交集
  assert.deepEqual(
    Store.filterTasks(tasks, { priority: 'high', status: 'todo' }).map((t) => t.id),
    ['t1']
  );

  // all 或空篩選應回傳全部
  assert.equal(
    Store.filterTasks(tasks, { keyword: '', category: 'all', status: 'all', priority: 'all' }).length,
    3
  );
});

// ============================================================
// 5. 進度統計 (computeStats)
// ============================================================
test('computeStats 應正確計算各項統計數據與百分比', () => {
  const empty = Store.createEmptyState();
  assert.deepEqual(Store.computeStats(empty), {
    total: 0,
    todo: 0,
    doing: 0,
    done: 0,
    highPending: 0,
    progressPercent: 0,
    assetsTotal: 0,
    assetsChecked: 0
  });

  const state = {
    ...empty,
    tasks: [
      { id: '1', title: 'A', category: '系統帳號', priority: 'high', status: 'todo', location: '', detail: '' },
      { id: '2', title: 'B', category: '實體物品', priority: 'high', status: 'doing', location: '', detail: '' },
      { id: '3', title: 'C', category: '文件檔案', priority: 'high', status: 'done', location: '', detail: '' },
      { id: '4', title: 'D', category: '例行業務', priority: 'normal', status: 'done', location: '', detail: '' }
    ],
    assets: [
      { id: 'a1', type: '系統', name: '公文系統', accessOrPlace: '', handoffNote: '', checked: true },
      { id: 'a2', type: '物品', name: '職章', accessOrPlace: '', handoffNote: '', checked: false },
      { id: 'a3', type: '物品', name: '鑰匙', accessOrPlace: '', handoffNote: '', checked: true }
    ]
  };

  assert.deepEqual(Store.computeStats(state), {
    total: 4,
    todo: 1,
    doing: 1,
    done: 2,
    highPending: 2,
    progressPercent: 50,
    assetsTotal: 3,
    assetsChecked: 2
  });
});

// ============================================================
// 6. 學年行事曆排序與增刪
// ============================================================
test('sortCalendarByAcademicYear 應依 8 月至 7 月學年度順序排序且不突變原陣列', () => {
  const raw = [
    { id: 'c1', month: 1, title: '寒假開始', note: '' },
    { id: 'c2', month: 8, title: '開學籌備', note: '' },
    { id: 'c3', month: 7, title: '學年結案', note: '' },
    { id: 'c4', month: 12, title: '期末考籌備', note: '' },
    { id: 'c5', month: 9, title: '學校日', note: '' },
    { id: 'c6', month: 2, title: '下學期開學', note: '' }
  ];

  const sorted = Store.sortCalendarByAcademicYear(raw);
  assert.deepEqual(
    sorted.map((x) => x.month),
    [8, 9, 12, 1, 2, 7]
  );
  // 原陣列順序不被改變
  assert.equal(raw[0].month, 1);
});

test('addCalendarItem 與 deleteCalendarItem 應自動維持學年度排序', () => {
  let state = Store.createEmptyState();
  state = Store.addCalendarItem(state, { month: 3, title: '新生報到通知', note: '寄發入學通知單' });
  state = Store.addCalendarItem(state, { month: 8, title: '編班與課表公告', note: '8月中旬前' });
  state = Store.addCalendarItem(state, { month: 11, title: '期中評量', note: '' });

  assert.deepEqual(
    state.calendar.map((c) => c.month),
    [8, 11, 3]
  );

  const targetId = state.calendar[1].id;
  const afterDel = Store.deleteCalendarItem(state, targetId);
  assert.deepEqual(
    afterDel.calendar.map((c) => c.month),
    [8, 3]
  );
});

// ============================================================
// 7. 系統與物品清點 & 聯絡窗口 CRUD
// ============================================================
test('addAsset / toggleAssetChecked / deleteAsset 應正確運作', () => {
  let state = Store.createEmptyState();
  state = Store.addAsset(state, {
    type: '物品',
    name: '教室大門鑰匙與冷氣卡',
    accessOrPlace: '辦公桌第一層抽屜',
    handoffNote: '請當面核對編號'
  });
  assert.equal(state.assets.length, 1);
  assert.equal(state.assets[0].checked, false);

  const assetId = state.assets[0].id;
  const checkedState = Store.toggleAssetChecked(state, assetId);
  assert.equal(state.assets[0].checked, false);
  assert.equal(checkedState.assets[0].checked, true);

  const deletedState = Store.deleteAsset(checkedState, assetId);
  assert.equal(deletedState.assets.length, 0);
});

test('addContact / deleteContact 應正確運作', () => {
  let state = Store.createEmptyState();
  state = Store.addContact(state, {
    name: '王師傅',
    org: '永安水電行',
    phone: '0912-345-678',
    note: '校園燈管與冷氣緊急叫修'
  });
  assert.equal(state.contacts.length, 1);
  assert.equal(state.contacts[0].name, '王師傅');

  const next = Store.deleteContact(state, state.contacts[0].id);
  assert.equal(next.contacts.length, 0);
});

// ============================================================
// 8. JSON 匯出與畸形資料防呆匯入
// ============================================================
test('exportStateToJson 與 importStateFromJson 應能完整往返還原資料', () => {
  const tpl = Templates.getTemplateById('kindergarten-all');
  let state = Store.createStateFromTemplate(tpl, {
    schoolName: '幸福附幼',
    outgoingPerson: '張園長',
    incomingPerson: '李老師'
  });
  state = Store.cycleTaskStatus(state, state.tasks[0].id);
  state = Store.toggleAssetChecked(state, state.assets[0].id);

  const json = Store.exportStateToJson(state);
  const parsed = Store.importStateFromJson(json);

  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.meta.schoolName, '幸福附幼');
  assert.equal(parsed.state.tasks[0].status, 'doing');
  assert.equal(parsed.state.assets[0].checked, true);
  assert.equal(parsed.state.tasks.length, state.tasks.length);
});

test('importStateFromJson 遇到畸形資料應回傳友善中文錯誤而非拋出例外', () => {
  const badInputs = [
    '',
    '   ',
    null,
    '{ invalid json',
    '[]',
    '"just a string"',
    '12345',
    JSON.stringify({ schemaVersion: 1 }), // 缺少 meta 與 tasks
    JSON.stringify({ schemaVersion: 1, meta: {}, tasks: 'not-array' }),
    JSON.stringify({ schemaVersion: 1, meta: {}, tasks: [], calendar: 'bad' }),
    JSON.stringify({ schemaVersion: 99, meta: {}, tasks: [] }) // 不支援的未來版本
  ];

  for (const input of badInputs) {
    const res = Store.importStateFromJson(input);
    assert.equal(res.ok, false, `預期匯入失敗：${String(input)}`);
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
  }
});

// ============================================================
// 9. XSS 安全跳脫 (escapeHtml)
// ============================================================
test('escapeHtml 應安全轉義所有危險 HTML 字元並處理空值與非字串', () => {
  assert.equal(
    Store.escapeHtml('<script>alert("xss" & \'test\')</script>'),
    '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39;)&lt;/script&gt;'
  );
  assert.equal(Store.escapeHtml(null), '');
  assert.equal(Store.escapeHtml(undefined), '');
  assert.equal(Store.escapeHtml(12345), '12345');
  assert.equal(Store.escapeHtml('純中文文字'), '純中文文字');
});

// ============================================================
// 10. Markdown 交接摘要 (generateMarkdownSummary)
// ============================================================
test('generateMarkdownSummary 應產生包含基本資料、進度、清單、行事曆、聯絡人與簽收欄的中文摘要', () => {
  const tpl = Templates.getTemplateById('homeroom-teacher');
  const state = Store.createStateFromTemplate(tpl, {
    schoolName: '希望國小',
    academicYear: '115學年度',
    outgoingPerson: '王導師',
    incomingPerson: '周導師',
    handoverDate: '2026-07-31'
  });

  const md = Store.generateMarkdownSummary(state);
  assert.equal(typeof md, 'string');
  assert.match(md, /希望國小/);
  assert.match(md, /115學年度/);
  assert.match(md, /王導師/);
  assert.match(md, /周導師/);
  assert.match(md, /交接清冊/);
  assert.match(md, /系統與物品/);
  assert.match(md, /行事曆/);
  assert.match(md, /聯絡窗口/);
  assert.match(md, /移交人/);
  assert.match(md, /接任人/);
  assert.match(md, /監交人/);
});

// ============================================================
// 11. Storage 讀寫與容錯 (loadFromStorage / saveToStorage)
// ============================================================
test('saveToStorage 與 loadFromStorage 應正常存取並對損毀資料與禁用 storage 容錯', () => {
  const memory = new Map();
  const mockStorage = {
    getItem(k) {
      return memory.has(k) ? memory.get(k) : null;
    },
    setItem(k, v) {
      memory.set(k, String(v));
    }
  };

  // 空 storage 回傳 null
  assert.equal(Store.loadFromStorage(mockStorage), null);

  // 正常寫入與讀回
  const state = Store.updateMeta(Store.createEmptyState(), { schoolName: '測試國小' });
  assert.equal(Store.saveToStorage(state, mockStorage), true);
  assert.ok(memory.has(Store.STORAGE_KEY));

  const loaded = Store.loadFromStorage(mockStorage);
  assert.ok(loaded);
  assert.equal(loaded.meta.schoolName, '測試國小');

  // 損毀 JSON 容錯
  memory.set(Store.STORAGE_KEY, '{ broken json');
  assert.equal(Store.loadFromStorage(mockStorage), null);

  // 結構不合法資料容錯
  memory.set(Store.STORAGE_KEY, JSON.stringify({ foo: 'bar' }));
  assert.equal(Store.loadFromStorage(mockStorage), null);

  // 模擬隱私模式 / 空間不足拋錯容錯
  const brokenStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    }
  };
  assert.equal(Store.loadFromStorage(brokenStorage), null);
  assert.equal(Store.saveToStorage(state, brokenStorage), false);
});

// ============================================================
// 12. 匯入正規化防原型污染與 Dual-Mode 瀏覽器全域掛載驗證
// ============================================================
test('importStateFromJson 應正規化異常項目欄位並防範原型污染', () => {
  const payload = JSON.stringify({
    schemaVersion: 1,
    meta: { schoolName: '安心國小', __proto__: { polluted: true } },
    tasks: [
      { title: '未給 id 與非法狀態的項目', category: '不存在分類', priority: 'urgent', status: 'weird' },
      { title: '   ' } // 空白標題應自動略過
    ],
    calendar: [{ month: 99, title: '異常月份修正為 8 月' }],
    assets: [{ type: '未知類型', name: '備用鑰匙', checked: 1 }],
    contacts: [{ name: '總務主任', phone: '02-12345678' }]
  });

  const res = Store.importStateFromJson(payload);
  assert.equal(res.ok, true);
  assert.equal(({}).polluted, undefined);
  assert.equal(res.state.tasks.length, 1);
  assert.ok(res.state.tasks[0].id.length > 0);
  assert.equal(res.state.tasks[0].category, '例行業務');
  assert.equal(res.state.tasks[0].priority, 'normal');
  assert.equal(res.state.tasks[0].status, 'todo');
  assert.equal(res.state.calendar[0].month, 8);
  assert.equal(res.state.assets[0].type, '物品');
  assert.equal(res.state.assets[0].checked, true);
});

test('Dual-Mode IIFE 在純瀏覽器 window 環境（無 module）應正確掛載全域物件', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const templatesCode = fs.readFileSync(path.join(__dirname, '../js/templates.js'), 'utf8');
  const storeCode = fs.readFileSync(path.join(__dirname, '../js/store.js'), 'utf8');

  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  vm.runInContext(templatesCode, sandbox);
  vm.runInContext(storeCode, sandbox);

  assert.ok(sandbox.HandoverTemplates);
  assert.equal(sandbox.HandoverTemplates.TEMPLATES.length, 6);
  assert.ok(sandbox.HandoverStore);

  const tpl = sandbox.HandoverTemplates.getTemplateById('kindergarten-all');
  const state = sandbox.HandoverStore.createStateFromTemplate(tpl, { schoolName: '星光幼兒園' });
  assert.equal(state.meta.schoolName, '星光幼兒園');
  assert.ok(state.tasks.length >= 5);
});

// ============================================================
// 13. 審查回饋回歸測試（H-1 安全字串轉換、重複 ID 去重、原型鏈防護與文案）
// ============================================================
test('[H-1 回歸] 畸形物件欄位（含 toString/valueOf 為 null）不可導致 TypeError 或 [object Object]', () => {
  const maliciousPayload = JSON.stringify({
    schemaVersion: 1,
    meta: {
      schoolName: { toString: null, valueOf: null },
      outgoingPerson: { nested: 'obj' }
    },
    tasks: [
      { id: 't1', title: { toString: null, valueOf: null }, location: { a: 1 } },
      { id: 't2', title: '正常交接事項', detail: { toString: null, valueOf: null }, location: { x: 2 } }
    ],
    calendar: [{ id: 'c1', month: 9, title: '開學日', note: { toString: null, valueOf: null } }],
    assets: [{ id: 'a1', type: '物品', name: '教室鑰匙', accessOrPlace: { toString: null, valueOf: null } }],
    contacts: [{ id: 'ct1', name: '總務處', phone: { toString: null, valueOf: null } }]
  });

  const res = Store.importStateFromJson(maliciousPayload);
  assert.equal(res.ok, true);
  assert.equal(res.state.meta.schoolName, '');
  assert.equal(res.state.meta.outgoingPerson, '');
  assert.equal(res.state.tasks.length, 1);
  assert.equal(res.state.tasks[0].title, '正常交接事項');
  assert.equal(res.state.tasks[0].location, '');
  assert.equal(res.state.tasks[0].detail, '');
  assert.equal(res.state.calendar[0].note, '');
  assert.equal(res.state.assets[0].accessOrPlace, '');
  assert.equal(res.state.contacts[0].phone, '');

  // escapeHtml 面對惡意物件與一般物件也應安全回傳空字串
  assert.equal(Store.escapeHtml({ toString: null, valueOf: null }), '');
  assert.equal(Store.escapeHtml({ foo: 'bar' }), '');
  assert.equal(Store.escapeHtml(true), 'true');
});

test('[Low 回歸] importStateFromJson 應自動去重重複的項目 id', () => {
  const payload = JSON.stringify({
    schemaVersion: 1,
    meta: { schoolName: '測試國小' },
    tasks: [
      { id: 'dup-id', title: '任務一' },
      { id: 'dup-id', title: '任務二' }
    ],
    calendar: [
      { id: 'cal-dup', month: 8, title: '行事曆一' },
      { id: 'cal-dup', month: 9, title: '行事曆二' }
    ],
    assets: [
      { id: 'asset-dup', type: '物品', name: '物品一' },
      { id: 'asset-dup', type: '物品', name: '物品二' }
    ],
    contacts: [
      { id: 'ct-dup', name: '聯絡人一' },
      { id: 'ct-dup', name: '聯絡人二' }
    ]
  });

  const res = Store.importStateFromJson(payload);
  assert.equal(res.ok, true);
  assert.equal(new Set(res.state.tasks.map((x) => x.id)).size, 2);
  assert.equal(new Set(res.state.calendar.map((x) => x.id)).size, 2);
  assert.equal(new Set(res.state.assets.map((x) => x.id)).size, 2);
  assert.equal(new Set(res.state.contacts.map((x) => x.id)).size, 2);
});

test('[Low 回歸] 標籤查表不應命中原型鏈且 Markdown 簽收欄應清洗管線與換行', () => {
  const state = {
    ...Store.createEmptyState(),
    meta: {
      ...Store.createEmptyState().meta,
      schoolName: '平安國小',
      outgoingPerson: '張老師|教務\n主任',
      incomingPerson: '李老師\r\n|新任'
    },
    tasks: [
      {
        id: 'proto-task',
        title: '原型鏈測試項目',
        category: '例行業務',
        priority: 'constructor',
        status: 'toString',
        location: '',
        detail: ''
      }
    ]
  };

  // cycleTaskStatus 不應將 toString 函數指派成 status
  const cycled = Store.cycleTaskStatus(state, 'proto-task');
  assert.equal(cycled.tasks[0].status, 'todo');

  // generateMarkdownSummary 不應印出 function 原始碼，且簽收列不得含多餘管線或斷行
  const md = Store.generateMarkdownSummary(state);
  assert.doesNotMatch(md, /function\s+toString|function\s+Object/i);
  assert.match(md, /待處理/);
  assert.match(md, /一般事項/);

  const signLines = md.split('\n').filter((line) => line.startsWith('| 移交人') || line.startsWith('| 接任人'));
  assert.equal(signLines.length, 2);
  for (const line of signLines) {
    // 合法 3 欄 Markdown 表格列應剛好有 4 個 '|'
    assert.equal((line.match(/\|/g) || []).length, 4, `表格列遭破壞：${line}`);
  }
});

test('[Low 回歸] 輔導處範本應已更名且修正重複詞錯字', () => {
  const counseling = Templates.getTemplateById('elementary-counseling');
  assert.equal(counseling.name, '國小／國中－輔導處');
  const allText = JSON.stringify(Templates.TEMPLATES);
  assert.doesNotMatch(allText, /輔導室|輔導處\/室/);
  const text = JSON.stringify(counseling);
  assert.doesNotMatch(text, /高關懷關懷排程/);
  assert.match(text, /期末個案結案檢討與寒假高關懷學生關懷排程/);
});

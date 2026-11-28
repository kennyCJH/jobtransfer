/* ==========================================================================
   校園交接通 v2.1 — 前端 REST API 封裝層（含 GitHub Pages 靜態公開版引擎）(js/api.js)
   零外部依賴：
   1. 本機／校內伺服器模式（node server.mjs）：走真實 REST API + HttpOnly Cookie + CSRF。
   2. GitHub Pages／純靜態託管模式：自動偵測並切換為瀏覽器 localStorage 引擎，
      完整提供蘭潭國小 7 大處室、6 組示範帳號、雙重身份 RBAC、交接編輯、核閱與 A4 列印。
   ========================================================================== */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.HandoverAPI = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';

  var unauthorizedHandler = null;
  var staticModeForced = false;
  var STATIC_DB_KEY = 'campus_handover_static_v21_db';
  var STATIC_SESSION_KEY = 'campus_handover_static_v21_session';

  var ROLES = {
    ADMIN: 'admin',
    PRINCIPAL: 'principal',
    DIRECTOR: 'director',
    SECTION_CHIEF: 'section_chief',
    TEACHER: 'teacher'
  };

  var ROLE_LABELS = {
    admin: '系統管理者',
    principal: '校長',
    director: '主任',
    section_chief: '組長',
    teacher: '教師'
  };

  var MAX_IDENTITIES_PER_USER = 2;

  var DEPARTMENTS_SEED = [
    { id: 'dept-principal', code: 'principal', name: '校長室', icon: '🏛️', stage: '國小', order: 1 },
    { id: 'dept-academic', code: 'academic', name: '教務處', icon: '🏫', stage: '國小', order: 2 },
    { id: 'dept-student', code: 'student', name: '學務處', icon: '🎒', stage: '國小', order: 3 },
    { id: 'dept-general', code: 'general', name: '總務處', icon: '🔧', stage: '國小', order: 4 },
    { id: 'dept-counseling', code: 'counseling', name: '輔導處', icon: '💛', stage: '國小', order: 5 },
    { id: 'dept-kindergarten', code: 'kindergarten', name: '附設幼兒園', icon: '🧸', stage: '幼兒園', order: 6 },
    { id: 'dept-homeroom', code: 'homeroom', name: '班級導師', icon: '👩‍🏫', stage: '國小', order: 7 }
  ];

  var DEPT_TO_TEMPLATE_ID = {
    'dept-academic': 'elementary-academic',
    'dept-student': 'elementary-student-affairs',
    'dept-general': 'elementary-general-affairs',
    'dept-counseling': 'elementary-counseling',
    'dept-kindergarten': 'kindergarten-all',
    'dept-homeroom': 'homeroom-teacher'
  };

  var DEMO_ACCOUNTS_HINT = [
    {
      username: 'admin',
      displayName: '系統管理員',
      passwordHint: 'admin123',
      roleSummary: '系統管理者（全校最高系統權限、帳號權限設定與處組維護）'
    },
    {
      username: 'principal',
      displayName: '蘭潭國小校長',
      passwordHint: 'school123',
      roleSummary: '校長（全校 7 大處室〔含校長室〕進度總覽、查看與監交核閱）'
    },
    {
      username: 'director_acad',
      displayName: '教務主任',
      passwordHint: 'school123',
      roleSummary: '教務處主任（管轄教務處全體 6 職：主任／教學研究／課程發展／教學資源／數位學習／輔導團副召）'
    },
    {
      username: 'director_kinder',
      displayName: '附設幼兒園主任',
      passwordHint: 'school123',
      roleSummary: '附設幼兒園主任（管轄附設幼兒園全體 2 職：附設幼兒園主任、教保組長）'
    },
    {
      username: 'chief_dual',
      displayName: '雙重身份組長（交接示範）',
      passwordHint: 'school123',
      roleSummary: '雙重身份組長（同時具備：教務處－教學研究組長 ＋ 輔導處－輔導組長）'
    },
    {
      username: 'teacher_kinder',
      displayName: '附設幼兒園教保組長',
      passwordHint: 'school123',
      roleSummary: '附設幼兒園教保組長（僅限檢視與編輯：附設幼兒園－教保組長）'
    }
  ];

  var PRINCIPAL_PRESET = {
    tasks: [
      {
        title: '校長交接印信、法定移交清冊與校務總帳會同監交點清',
        category: '特殊提醒',
        priority: 'high',
        status: 'todo',
        location: '校長室／總務處文書組與主計室',
        detail: '依公務人員交代條例備妥校長移交清冊，含印信關防、校產總表、銀行專戶餘額、未結案件與預算執行表。'
      },
      {
        title: '學校中長程校務發展計畫與特色課程願景移交',
        category: '文件檔案',
        priority: 'high',
        status: 'todo',
        location: '校長室雲端專卷／校務發展委員會紀錄',
        detail: '彙整蘭潭國小中長程發展計畫、校訂特色課程方向、雙語／數位學習等重大計畫進度。'
      },
      {
        title: '家長會、志工團、校友會與社區窗口引介',
        category: '特殊提醒',
        priority: 'high',
        status: 'todo',
        location: '校長室重要人脈聯絡簿',
        detail: '整理家長會長與常委名單、獎助學金捐助人脈及社區合作夥伴窗口。'
      }
    ],
    calendar: [
      { month: 8, title: '新學年度校長交接、行政團隊布達與開學校務會議', note: '確認各處室與附設幼兒園年度工作計畫。' },
      { month: 9, title: '家長代表大會暨家長會長改選交接', note: '協同輔導處與總務處辦理家長委員會成立。' },
      { month: 11, title: '校慶運動會與社區貴賓邀請統籌', note: '核定校慶活動流程與表揚名單。' },
      { month: 6, title: '畢業典禮、各處室業務交接監交與校務會議', note: '總覽全校各處組交接進度並完成校長監交核閱。' }
    ],
    assets: [
      {
        type: '系統',
        name: '電子公文系統（校長核決／自然人憑證）',
        accessOrPlace: '校內公文系統入口（切勿記錄明文 PIN 碼）',
        handoffNote: '由總務處文書組協助變更校長決行權限並更新憑證綁定。',
        checked: false
      },
      {
        type: '物品',
        name: '校長職章、官章簽名章與校長室保密櫃鑰匙',
        accessOrPlace: '校長室上鎖辦公抽屜與保密鐵櫃',
        handoffNote: '會同監交人與總務處文書組逐項清點並登載用印移交紀錄。',
        checked: false
      }
    ],
    contacts: [
      { name: '嘉義市政府教育處對口科室', org: '嘉義市政府教育處', phone: '（請補上校內常用專線）', note: '校務重大通報、校長會議與專案補助聯繫' },
      { name: '家長會長暨家長會總幹事', org: '蘭潭國小家長會', phone: '（請補上聯絡電話）', note: '校務支持、校慶與畢業典禮協辦窗口' }
    ]
  };

  var UNITS_BLUEPRINT = [
    { id: 'unit-principal-office', departmentId: 'dept-principal', name: '校長', description: '綜理全校校務、中長程校務發展計畫、印信與校產總帳移交、家長會與社區窗口及各處室監交統籌', roleName: '校長室－校長', notes: '交接重點：校長法定移交清冊、中長程校務發展計畫與督導各處室完成 115 學年度交接。' },
    { id: 'unit-acad-director', departmentId: 'dept-academic', name: '教務主任', description: '綜理教務處業務、校訂課程與教學計畫核定、教師甄選與全校課務督導', roleName: '教務處－教務主任', notes: '交接重點：115 學年度教務處整體工作計畫、課程計畫備查進度與跨處室協調窗口。' },
    { id: 'unit-acad-teaching', departmentId: 'dept-academic', name: '教學研究組長', description: '排課配課、代課鐘點、教學研究、領域社群、公開觀課與學習扶助業務', roleName: '教務處－教學研究組長', notes: '交接重點：下學期課表草稿、代課鐘點表、定期評量試卷彌封規範與學習扶助經費核銷。' },
    { id: 'unit-acad-curriculum', departmentId: 'dept-academic', name: '課程發展組長', description: '校訂課程發展、課發會運作、課程計畫撰寫備查、教科書評選與學力品質', roleName: '教務處－課程發展組長', notes: '交接重點：115 學年度學校課程計畫備查版本、課發會會議紀錄與教科書版本清冊。' },
    { id: 'unit-acad-resource', departmentId: 'dept-academic', name: '教學資源組長', description: '圖書室經營與閱讀推動、學籍註冊編班、專科教室與教學資源設備管理', roleName: '教務處－教學資源組長', notes: '交接重點：校務行政系統學籍與圖書系統權限、新生報到編班清冊與專科教室教具清點。' },
    { id: 'unit-acad-digital', departmentId: 'dept-academic', name: '數位學習組長', description: '生生用平板與 MDM 載具管理、數位學習精進方案、校園網路資訊系統維運', roleName: '教務處－數位學習組長', notes: '交接重點：平板與充電車清冊、MDM 管理權限與資訊委外廠商窗口。' },
    { id: 'unit-acad-advisory', departmentId: 'dept-academic', name: '輔導團副召', description: '嘉義市國教輔導團業務聯繫、到校輔導／公開研習規劃、跨校資源與經費核銷', roleName: '教務處－輔導團副召', notes: '交接重點：國教輔導團年度行事曆、研習承辦流程與團員公假核銷規範。' },
    { id: 'unit-stud-director', departmentId: 'dept-student', name: '學務主任', description: '綜理學務處年度計畫、校園危機處理、學生品格與大型全校活動統籌', roleName: '學務處－學務主任', notes: '交接重點：學務處年度工作計畫、校安緊急應變通報鏈與大型活動統籌。' },
    { id: 'unit-stud-discipline', departmentId: 'dept-student', name: '生教組長', description: '生活教育、交通導護輪值、愛心志工聯繫、校安通報、防霸凌與學生出缺席', roleName: '學務處－生教組長', notes: '交接重點：教育部校安通報帳號移交、交通導護排班表與導護裝備清點。' },
    { id: 'unit-stud-food', departmentId: 'dept-student', name: '食育組長', description: '營養午餐規劃、食農／食育課程推動、午餐補助審查、校園食材登錄與衛生查核', roleName: '學務處－食育組長', notes: '交接重點：校園食材登錄平台權限、營養午餐合約與弱勢學生午餐補助清冊。' },
    { id: 'unit-stud-pe', departmentId: 'dept-student', name: '體育組長', description: '校隊組訓與對外賽事報名、運動會競賽規程、體適能檢測、運動場地與器材管理', roleName: '學務處－體育組長', notes: '交接重點：體育器材室鑰匙與盤點、校隊教練聯絡方式與體適能上傳系統權限。' },
    { id: 'unit-stud-health', departmentId: 'dept-student', name: '衛生組長', description: '傳染病防疫通報、健康促進學校、掃區分配、資源回收環保教育與健康中心聯繫', roleName: '學務處－衛生組長', notes: '交接重點：傳染病停課通報 SOP、全校外掃區分配圖與健康促進計畫核銷。' },
    { id: 'unit-stud-activity', departmentId: 'dept-student', name: '訓育組長', description: '課後社團、校慶與兒童節活動、畢業旅行／校外教學平安保險、自治市與模範生', roleName: '學務處－訓育組長', notes: '交接重點：課後社團收退費清冊、校外教學招標與年度典禮腳本。' },
    { id: 'unit-gen-director', departmentId: 'dept-general', name: '總務主任', description: '綜理總務處業務、校舍工程營繕、預算採購監督、校園防災與財產總管', roleName: '總務處－總務主任', notes: '交接重點：進行中校舍工程契約、預算進度與校園防災計畫。' },
    { id: 'unit-gen-affairs', departmentId: 'dept-general', name: '事務組長', description: '全校財產盤點、公用鑰匙、採購招標、校園水電冷氣修繕、保全合約與場地租借', roleName: '總務處－事務組長', notes: '交接重點：帳物相符財產清冊、全校備用鑰匙箱與各項例行維護合約。' },
    { id: 'unit-gen-docs', departmentId: 'dept-general', name: '文書組長', description: '電子公文收發與檔案管理、校印與職章關防保管、校務會議紀錄與法規彙整', roleName: '總務處－文書組長', notes: '交接重點：電子公文收發權限、學校印信關防點交與檔案室歸檔清冊。' },
    { id: 'unit-gen-cashier', departmentId: 'dept-general', name: '出納組長', description: '教職員薪資與鐘點費發放、零用金結帳、註冊與代收代辦費收繳、銀行支票與收據管理', roleName: '總務處－出納組長', notes: '交接重點：零用金現金務必會同監交人當面點清、空白收據結存點交。' },
    { id: 'unit-couns-director', departmentId: 'dept-counseling', name: '輔導主任', description: '綜理輔導處年度計畫、三級預防個案督導、特教行政統籌與親師合作', roleName: '輔導處－輔導主任', notes: '高度保密提醒：督導個案與性平／兒保案件請依保密規定當面交接。' },
    { id: 'unit-couns-guidance', departmentId: 'dept-counseling', name: '輔導組長', description: '高關懷認輔追蹤、保密個案紀錄移交、兒保性平通報、親職講座與生命家庭教育', roleName: '輔導處－輔導組長', notes: '高度保密提醒：個案輔導紀錄限當面點交上鎖保密櫃，嚴禁公開群組傳輸。' },
    { id: 'unit-couns-data', departmentId: 'dept-counseling', name: '資料組長', description: '輔導 B 卡歸檔、心理測驗工具、親職與家庭教育宣導、愛心志工聯繫與輔導統計資料', roleName: '輔導處－資料組長', notes: '交接重點：輔導 B 卡清點、心理測驗工具與常模清冊。' },
    { id: 'unit-couns-special', departmentId: 'dept-counseling', name: '特教組長', description: '全國特教通報網、特教鑑定安置與轉銜、IEP 個別化教育計畫、資源班排課、特教助理員核銷與無障礙輔具', roleName: '輔導處－特教組長', notes: '交接重點：全國特教通報網權限移轉、特教生 IEP 與轉銜名冊及無障礙輔具盤點。' },
    { id: 'unit-kinder-director', departmentId: 'dept-kindergarten', name: '附設幼兒園主任', description: '綜理附設幼兒園園務、全國幼生系統與補助申報、招生作業、基礎評鑑與跨處室協調', roleName: '附設幼兒園－附設幼兒園主任', notes: '交接重點：全國幼生管理系統權限、招生抽籤作業與基礎評鑑專卷。' },
    { id: 'unit-kinder-care', departmentId: 'dept-kindergarten', name: '教保組長', description: '統籌班級教保課程、幼生過敏與委託餵藥清冊、家長接送授權卡、餐點留樣與教具消毒', roleName: '附設幼兒園－教保組長', notes: '幼生安全第一！務必逐班核對幼生過敏原、託藥委託書、接送授權卡與餐點留樣規範。' },
    { id: 'unit-home-class', departmentId: 'dept-homeroom', name: '班級導師（交接示範）', description: '班級班務交接、班費結算、學生特殊體質與過敏、家長群組與教室鑰匙冷氣卡', roleName: '班級導師', notes: '交接重點：學生過敏備忘、班費明細單據、家長聯繫群組與教室鑰匙冷氣卡。' }
  ];

  var staticMemoryFallback = { db: null, sessionUserId: null };
  var staticIdCounter = 0;

  function isFileProtocol() {
    return Boolean(root.location && root.location.protocol === 'file:');
  }

  function isGitHubPagesOrStaticQuery() {
    if (!root.location) return false;
    var host = String(root.location.hostname || '').toLowerCase();
    var search = String(root.location.search || '').toLowerCase();
    if (host.endsWith('.github.io') || host === 'github.io') return true;
    if (search.indexOf('mode=static') !== -1 || search.indexOf('demo=1') !== -1) return true;
    return false;
  }

  function isStaticDemoMode() {
    return staticModeForced || isGitHubPagesOrStaticQuery();
  }

  function setUnauthorizedHandler(fn) {
    unauthorizedHandler = typeof fn === 'function' ? fn : null;
  }

  function encodePart(val) {
    return encodeURIComponent(String(val || ''));
  }

  function createApiError(message, status, payload) {
    var err = new Error(message || '操作失敗，請稍後再試。');
    err.status = status || 0;
    err.payload = payload || null;
    return err;
  }

  function toSafeStr(val) {
    if (typeof val === 'string') return val;
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    return '';
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function nextStaticId(prefix) {
    staticIdCounter += 1;
    return (prefix || 'id') + '_st_' + Date.now().toString(36) + '_' + staticIdCounter;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function sortCalendar(list) {
    var weight = function (m) {
      var n = Number(m) || 8;
      return n >= 8 ? n - 8 : n + 4;
    };
    return (list || []).slice().sort(function (a, b) {
      return weight(a.month) - weight(b.month);
    });
  }

  function getPresetForDept(deptId) {
    var tpl = null;
    if (deptId === 'dept-principal') {
      tpl = PRINCIPAL_PRESET;
    } else if (root.HandoverTemplates && typeof root.HandoverTemplates.getTemplateById === 'function') {
      var tplId = Object.prototype.hasOwnProperty.call(DEPT_TO_TEMPLATE_ID, deptId) ? DEPT_TO_TEMPLATE_ID[deptId] : null;
      tpl = tplId ? root.HandoverTemplates.getTemplateById(tplId) : null;
    }
    if (!tpl) {
      return { tasks: [], calendar: [], assets: [], contacts: [] };
    }
    return {
      tasks: (tpl.tasks || []).map(function (t) {
        return {
          id: nextStaticId('task'),
          title: toSafeStr(t.title),
          category: toSafeStr(t.category) || '例行業務',
          priority: toSafeStr(t.priority) || 'normal',
          status: toSafeStr(t.status) || 'todo',
          location: toSafeStr(t.location),
          detail: toSafeStr(t.detail)
        };
      }),
      calendar: sortCalendar(
        (tpl.calendar || []).map(function (c) {
          return {
            id: nextStaticId('cal'),
            month: Number(c.month) || 8,
            title: toSafeStr(c.title),
            note: toSafeStr(c.note)
          };
        })
      ),
      assets: (tpl.assets || []).map(function (a) {
        return {
          id: nextStaticId('asset'),
          type: toSafeStr(a.type) || '物品',
          name: toSafeStr(a.name),
          accessOrPlace: toSafeStr(a.accessOrPlace),
          handoffNote: toSafeStr(a.handoffNote),
          checked: Boolean(a.checked)
        };
      }),
      contacts: (tpl.contacts || []).map(function (ct) {
        return {
          id: nextStaticId('contact'),
          name: toSafeStr(ct.name),
          org: toSafeStr(ct.org),
          phone: toSafeStr(ct.phone),
          note: toSafeStr(ct.note)
        };
      })
    };
  }

  function createInitialStaticDb() {
    var now = nowIso();
    var units = UNITS_BLUEPRINT.map(function (bp) {
      var preset = getPresetForDept(bp.departmentId);
      return {
        id: bp.id,
        departmentId: bp.departmentId,
        name: bp.name,
        description: bp.description,
        templateKey: DEPT_TO_TEMPLATE_ID[bp.departmentId] || bp.departmentId,
        meta: {
          roleName: bp.roleName,
          outgoingUserId: null,
          incomingUserId: null,
          outgoingPerson: '',
          incomingPerson: '',
          handoverDate: '',
          notes: bp.notes,
          reviewStatus: 'pending',
          reviewNote: '',
          reviewedBy: '',
          reviewedAt: ''
        },
        tasks: preset.tasks,
        calendar: preset.calendar,
        assets: preset.assets,
        contacts: preset.contacts,
        attachments: [],
        updatedAt: now
      };
    });

    var users = [
      { id: 'user-admin', username: 'admin', displayName: '系統管理員', demoSecret: 'admin123', active: true, identities: [{ role: ROLES.ADMIN, departmentId: null, unitId: null }], createdAt: now, updatedAt: now },
      { id: 'user-principal', username: 'principal', displayName: '蘭潭國小校長', demoSecret: 'school123', active: true, identities: [{ role: ROLES.PRINCIPAL, departmentId: null, unitId: null }], createdAt: now, updatedAt: now },
      { id: 'user-director-acad', username: 'director_acad', displayName: '教務主任', demoSecret: 'school123', active: true, identities: [{ role: ROLES.DIRECTOR, departmentId: 'dept-academic', unitId: null }], createdAt: now, updatedAt: now },
      { id: 'user-director-kinder', username: 'director_kinder', displayName: '附設幼兒園主任', demoSecret: 'school123', active: true, identities: [{ role: ROLES.DIRECTOR, departmentId: 'dept-kindergarten', unitId: null }], createdAt: now, updatedAt: now },
      {
        id: 'user-chief-dual',
        username: 'chief_dual',
        displayName: '雙重身份組長（交接示範）',
        demoSecret: 'school123',
        active: true,
        identities: [
          { role: ROLES.SECTION_CHIEF, departmentId: 'dept-academic', unitId: 'unit-acad-teaching' },
          { role: ROLES.SECTION_CHIEF, departmentId: 'dept-counseling', unitId: 'unit-couns-guidance' }
        ],
        createdAt: now,
        updatedAt: now
      },
      {
        id: 'user-teacher-kinder',
        username: 'teacher_kinder',
        displayName: '附設幼兒園教保組長',
        demoSecret: 'school123',
        active: true,
        identities: [{ role: ROLES.SECTION_CHIEF, departmentId: 'dept-kindergarten', unitId: 'unit-kinder-care' }],
        createdAt: now,
        updatedAt: now
      }
    ];

    return {
      schemaVersion: 2,
      school: {
        name: '臺灣嘉義市蘭潭國民小學（暨附設幼兒園）',
        academicYear: '115學年度',
        updatedAt: now
      },
      departments: deepClone(DEPARTMENTS_SEED),
      units: units,
      users: users
    };
  }

  function loadStaticDb() {
    try {
      if (root.localStorage) {
        var raw = root.localStorage.getItem(STATIC_DB_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.departments) && Array.isArray(parsed.units) && Array.isArray(parsed.users)) {
            staticMemoryFallback.db = parsed;
            return parsed;
          }
        }
      }
    } catch (_err) {
      // localStorage 不可用時改用記憶體
    }
    if (!staticMemoryFallback.db) {
      staticMemoryFallback.db = createInitialStaticDb();
      saveStaticDb(staticMemoryFallback.db);
    }
    return staticMemoryFallback.db;
  }

  function saveStaticDb(db) {
    staticMemoryFallback.db = db;
    try {
      if (root.localStorage) {
        root.localStorage.setItem(STATIC_DB_KEY, JSON.stringify(db));
      }
    } catch (_err) {
      // 忽略配額或隱私模式例外，保留記憶體資料
    }
  }

  function getStaticSessionUserId() {
    try {
      if (root.localStorage) {
        var uid = root.localStorage.getItem(STATIC_SESSION_KEY);
        if (uid) return uid;
      }
    } catch (_err) {
      // ignore
    }
    return staticMemoryFallback.sessionUserId;
  }

  function setStaticSessionUserId(userId) {
    staticMemoryFallback.sessionUserId = userId || null;
    try {
      if (root.localStorage) {
        if (userId) root.localStorage.setItem(STATIC_SESSION_KEY, userId);
        else root.localStorage.removeItem(STATIC_SESSION_KEY);
      }
    } catch (_err) {
      // ignore
    }
  }

  // ---- Static RBAC helpers（對齊 server/rbac.mjs 規則） ----
  function getIdentities(user) {
    return user && Array.isArray(user.identities) ? user.identities : [];
  }

  function hasRole(user, role) {
    return getIdentities(user).some(function (id) {
      return id && id.role === role;
    });
  }

  function canManageSystem(user) {
    return Boolean(user && user.active && hasRole(user, ROLES.ADMIN));
  }

  function canViewSchoolOverview(user) {
    return Boolean(user && user.active && (hasRole(user, ROLES.ADMIN) || hasRole(user, ROLES.PRINCIPAL)));
  }

  function isHandoverAssignee(user, unit) {
    if (!user || !unit || !unit.meta) return false;
    return unit.meta.outgoingUserId === user.id || unit.meta.incomingUserId === user.id;
  }

  function canViewUnit(user, unit) {
    if (!user || !user.active || !unit) return false;
    if (canViewSchoolOverview(user)) return true;
    if (isHandoverAssignee(user, unit)) return true;
    return getIdentities(user).some(function (id) {
      if (!id) return false;
      if (id.role === ROLES.DIRECTOR) return id.departmentId === unit.departmentId;
      if (id.role === ROLES.SECTION_CHIEF || id.role === ROLES.TEACHER) return id.unitId === unit.id;
      return false;
    });
  }

  function canEditUnit(user, unit) {
    return canViewUnit(user, unit);
  }

  function canReviewUnit(user, unit) {
    if (!user || !user.active || !unit) return false;
    if (canViewSchoolOverview(user)) return true;
    return getIdentities(user).some(function (id) {
      return id && id.role === ROLES.DIRECTOR && id.departmentId === unit.departmentId;
    });
  }

  function sanitizeUser(u) {
    if (!u) return null;
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      active: Boolean(u.active),
      identities: deepClone(getIdentities(u)),
      createdAt: u.createdAt || '',
      updatedAt: u.updatedAt || ''
    };
  }

  function computeUnitStats(unit) {
    if (root.HandoverStore && typeof root.HandoverStore.computeStats === 'function') {
      return root.HandoverStore.computeStats(unit);
    }
    var tasks = Array.isArray(unit && unit.tasks) ? unit.tasks : [];
    var total = tasks.length;
    var done = tasks.filter(function (t) { return t.status === 'done'; }).length;
    var doing = tasks.filter(function (t) { return t.status === 'doing'; }).length;
    var todo = tasks.filter(function (t) { return t.status === 'todo'; }).length;
    var highPending = tasks.filter(function (t) { return t.priority === 'high' && t.status !== 'done'; }).length;
    var assets = Array.isArray(unit && unit.assets) ? unit.assets : [];
    var assetsChecked = assets.filter(function (a) { return a.checked; }).length;
    return {
      totalTasks: total,
      doneTasks: done,
      doingTasks: doing,
      todoTasks: todo,
      highPriorityPending: highPending,
      completionRate: total > 0 ? Math.round((done / total) * 100) : 0,
      totalAssets: assets.length,
      checkedAssets: assetsChecked,
      totalCalendar: Array.isArray(unit && unit.calendar) ? unit.calendar.length : 0,
      totalContacts: Array.isArray(unit && unit.contacts) ? unit.contacts.length : 0
    };
  }

  function getStaticCurrentUser(db) {
    var uid = getStaticSessionUserId();
    if (!uid) return null;
    var user = db.users.find(function (u) {
      return u.id === uid && u.active;
    });
    if (!user) {
      setStaticSessionUserId(null);
      return null;
    }
    return user;
  }

  function requireStaticAuth(db) {
    var user = getStaticCurrentUser(db);
    if (!user) {
      if (unauthorizedHandler) unauthorizedHandler('尚未登入或登入已逾時，請重新登入。');
      throw createApiError('尚未登入或登入已逾時，請重新登入。', 401);
    }
    return user;
  }

  function findUnitOrThrow(db, unitId) {
    var unit = db.units.find(function (u) {
      return u.id === unitId;
    });
    if (!unit) throw createApiError('找不到指定的組別或班級。', 404);
    return unit;
  }

  function decodeBase64ToUtf8(b64) {
    try {
      if (typeof root.atob === 'function') {
        var bin = root.atob(String(b64 || ''));
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        if (typeof TextDecoder === 'function') {
          return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        }
        return bin;
      }
      if (typeof Buffer === 'function') {
        return Buffer.from(String(b64 || ''), 'base64').toString('utf8');
      }
    } catch (_err) {
      return '';
    }
    return '';
  }

  function staticParseTextToTasks(filename, contentBase64) {
    var lower = String(filename || '').toLowerCase();
    var textExts = ['.txt', '.md', '.csv', '.tsv', '.json', '.html', '.htm'];
    var isText = textExts.some(function (ext) { return lower.endsWith(ext); });
    if (!isText) {
      return {
        filename: filename,
        parserType: 'fallback',
        warnings: ['靜態公開版無法於瀏覽器端解析二進位 Office/PDF，已為您產生交接項目草稿（完整多格式解析請使用校內主機版 node server.mjs）。'],
        suggestedTasks: [
          {
            title: '移交參考檔案：' + filename,
            category: '文件檔案',
            priority: 'normal',
            status: 'todo',
            location: '請補充實體或雲端檔案位置',
            detail: '此項目由靜態公開版依上傳檔名自動建立，可自行補充承辦說明。'
          }
        ]
      };
    }

    var text = decodeBase64ToUtf8(contentBase64);
    var lines = text
      .split(/\r?\n/)
      .map(function (l) { return l.replace(/<[^>]+>/g, ' ').replace(/^[\s\-*•\d.)、]+/, '').trim(); })
      .filter(function (l) { return l.length >= 2; })
      .slice(0, 50);

    var suggested = lines.map(function (line) {
      var priority = /急|必做|保密|過敏|印信|零用金|截止|期限/.test(line) ? 'high' : 'normal';
      var category = /系統|帳號|平台|權限|密碼/.test(line)
        ? '系統帳號'
        : /鑰匙|印章|器材|清冊|物品/.test(line)
          ? '實體物品'
          : /保密|注意|提醒|過敏/.test(line)
            ? '特殊提醒'
            : '文件檔案';
      return {
        title: line.slice(0, 120),
        category: category,
        priority: priority,
        status: 'todo',
        location: filename,
        detail: '自「' + filename + '」解析建立之交接項目。'
      };
    });

    if (suggested.length === 0) {
      suggested.push({
        title: '移交文件：' + filename,
        category: '文件檔案',
        priority: 'normal',
        status: 'todo',
        location: filename,
        detail: '檔案內容較簡短，請補充交接說明。'
      });
    }

    return {
      filename: filename,
      parserType: 'text',
      warnings: [],
      suggestedTasks: suggested
    };
  }

  function handleStaticRequest(action, args) {
    return Promise.resolve().then(function () {
      var db = loadStaticDb();
      var user, unit, idx, now, item;

      if (action === 'getMe') {
        user = getStaticCurrentUser(db);
        return {
          authenticated: Boolean(user),
          user: user ? sanitizeUser(user) : null,
          school: deepClone(db.school),
          demoHints: deepClone(DEMO_ACCOUNTS_HINT),
          roles: ROLES,
          roleLabels: ROLE_LABELS,
          maxIdentities: MAX_IDENTITIES_PER_USER,
          staticDemoMode: true
        };
      }

      if (action === 'login') {
        var uname = toSafeStr(args.username).trim().toLowerCase();
        var pwd = toSafeStr(args.password);
        if (!uname || !pwd) throw createApiError('請輸入帳號與密碼。', 400);
        user = db.users.find(function (u) {
          return u.username.toLowerCase() === uname;
        });
        if (!user || !user.active || user.demoSecret !== pwd) {
          throw createApiError('帳號或密碼錯誤，或帳號已停用。', 401);
        }
        setStaticSessionUserId(user.id);
        return { ok: true, user: sanitizeUser(user), staticDemoMode: true };
      }

      if (action === 'logout') {
        setStaticSessionUserId(null);
        return { ok: true };
      }

      if (action === 'changePassword') {
        user = requireStaticAuth(db);
        var oldPwd = toSafeStr(args.oldPassword);
        var newPwd = toSafeStr(args.newPassword);
        if (user.demoSecret !== oldPwd) throw createApiError('舊密碼不正確。', 400);
        if (newPwd.length < 6) throw createApiError('新密碼長度至少需 6 個字元。', 400);
        user.demoSecret = newPwd;
        user.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, message: '密碼已於目前瀏覽器更新。' };
      }

      // 以下皆需登入
      user = requireStaticAuth(db);

      if (action === 'getWorkspace') {
        var visibleUnits = db.units.filter(function (u) { return canViewUnit(user, u); });
        var visibleDeptIds = {};
        visibleUnits.forEach(function (u) { visibleDeptIds[u.departmentId] = true; });
        var isAdmin = canManageSystem(user);
        var visibleDepts = db.departments.filter(function (d) {
          return isAdmin || canViewSchoolOverview(user) || Boolean(visibleDeptIds[d.id]);
        });
        var unitsSummary = visibleUnits.map(function (u) {
          var meta = u.meta || {};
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
            stats: computeUnitStats(u),
            permissions: {
              canEdit: canEditUnit(user, u),
              canReview: canReviewUnit(user, u)
            },
            updatedAt: u.updatedAt || ''
          };
        });
        var usersDirectory = db.users.map(function (u) {
          var row = { id: u.id, username: u.username, displayName: u.displayName, active: Boolean(u.active) };
          if (isAdmin) row.identities = deepClone(getIdentities(u));
          return row;
        });
        return {
          ok: true,
          user: sanitizeUser(user),
          school: deepClone(db.school),
          departments: deepClone(visibleDepts),
          unitsSummary: unitsSummary,
          usersDirectory: usersDirectory,
          permissions: {
            canManageSystem: isAdmin,
            canViewSchoolOverview: canViewSchoolOverview(user)
          },
          roles: ROLES,
          roleLabels: ROLE_LABELS,
          staticDemoMode: true
        };
      }

      if (action === 'getUnit') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canViewUnit(user, unit)) throw createApiError('權限不足：您無法查看此處組的交接資料。', 403);
        return {
          ok: true,
          unit: deepClone(unit),
          stats: computeUnitStats(unit),
          permissions: { canEdit: canEditUnit(user, unit), canReview: canReviewUnit(user, unit) }
        };
      }

      if (action === 'updateUnitMeta') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足：您無法編輯此處組。', 403);
        var patch = args.patch || {};
        ['roleName', 'outgoingPerson', 'incomingPerson', 'handoverDate', 'notes'].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(patch, k)) unit.meta[k] = toSafeStr(patch[k]);
        });
        ['outgoingUserId', 'incomingUserId'].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(patch, k)) unit.meta[k] = patch[k] ? toSafeStr(patch[k]) : null;
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'updateUnitReview') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canReviewUnit(user, unit)) throw createApiError('權限不足：僅校長、系統管理者或所屬處室主任可核閱。', 403);
        var rv = args.payload || {};
        var st = toSafeStr(rv.reviewStatus);
        if (st !== 'pending' && st !== 'reviewed' && st !== 'needs_revision') {
          throw createApiError('無效的核閱狀態。', 400);
        }
        unit.meta.reviewStatus = st;
        unit.meta.reviewNote = toSafeStr(rv.reviewNote);
        unit.meta.reviewedBy = user.displayName;
        unit.meta.reviewedAt = nowIso();
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'addTask') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var ti = args.taskInput || {};
        var title = toSafeStr(ti.title).trim();
        if (!title) throw createApiError('交接項目名稱不可為空。', 400);
        unit.tasks.unshift({
          id: nextStaticId('task'),
          title: title,
          category: toSafeStr(ti.category) || '例行業務',
          priority: toSafeStr(ti.priority) || 'normal',
          status: toSafeStr(ti.status) || 'todo',
          location: toSafeStr(ti.location),
          detail: toSafeStr(ti.detail)
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'addTasksBatch') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var list = Array.isArray(args.tasks) ? args.tasks : [];
        var added = 0;
        list.forEach(function (t) {
          var tt = toSafeStr(t && t.title).trim();
          if (!tt) return;
          unit.tasks.push({
            id: nextStaticId('task'),
            title: tt,
            category: toSafeStr(t.category) || '文件檔案',
            priority: toSafeStr(t.priority) || 'normal',
            status: toSafeStr(t.status) || 'todo',
            location: toSafeStr(t.location),
            detail: toSafeStr(t.detail)
          });
          added += 1;
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, addedCount: added, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'parseUnitFile') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var pl = args.payload || {};
        var pr = staticParseTextToTasks(toSafeStr(pl.filename) || 'uploaded.txt', pl.contentBase64);
        return { ok: true, parseResult: pr, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'deleteAttachment') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        unit.attachments = (unit.attachments || []).filter(function (a) { return a.id !== args.attachmentId; });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'updateTask') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        item = unit.tasks.find(function (t) { return t.id === args.taskId; });
        if (!item) throw createApiError('找不到指定的交接項目。', 404);
        var tp = args.patch || {};
        ['title', 'category', 'priority', 'status', 'location', 'detail'].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(tp, k)) item[k] = toSafeStr(tp[k]);
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'cycleTask') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        item = unit.tasks.find(function (t) { return t.id === args.taskId; });
        if (!item) throw createApiError('找不到指定的交接項目。', 404);
        var nextMap = { todo: 'doing', doing: 'done', done: 'todo' };
        item.status = nextMap[item.status] || 'todo';
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'deleteTask') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        unit.tasks = unit.tasks.filter(function (t) { return t.id !== args.taskId; });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'addCalendar') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var ci = args.item || {};
        var cTitle = toSafeStr(ci.title).trim();
        if (!cTitle) throw createApiError('行事曆事項名稱不可為空。', 400);
        unit.calendar.push({
          id: nextStaticId('cal'),
          month: Number(ci.month) || 8,
          title: cTitle,
          note: toSafeStr(ci.note)
        });
        unit.calendar = sortCalendar(unit.calendar);
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'deleteCalendar') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        unit.calendar = unit.calendar.filter(function (c) { return c.id !== args.itemId; });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'addAsset') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var ai = args.asset || {};
        var aName = toSafeStr(ai.name).trim();
        if (!aName) throw createApiError('系統／物品名稱不可為空。', 400);
        unit.assets.push({
          id: nextStaticId('asset'),
          type: toSafeStr(ai.type) || '物品',
          name: aName,
          accessOrPlace: toSafeStr(ai.accessOrPlace),
          handoffNote: toSafeStr(ai.handoffNote),
          checked: Boolean(ai.checked)
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'toggleAsset') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        item = unit.assets.find(function (a) { return a.id === args.assetId; });
        if (!item) throw createApiError('找不到指定清點項目。', 404);
        item.checked = !item.checked;
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'deleteAsset') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        unit.assets = unit.assets.filter(function (a) { return a.id !== args.assetId; });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'addContact') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var co = args.contact || {};
        var coName = toSafeStr(co.name).trim();
        if (!coName) throw createApiError('聯絡人姓名不可為空。', 400);
        unit.contacts.push({
          id: nextStaticId('contact'),
          name: coName,
          org: toSafeStr(co.org),
          phone: toSafeStr(co.phone),
          note: toSafeStr(co.note)
        });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'deleteContact') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        unit.contacts = unit.contacts.filter(function (c) { return c.id !== args.contactId; });
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'exportUnit') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canViewUnit(user, unit)) throw createApiError('權限不足。', 403);
        return {
          schemaVersion: 1,
          templateId: unit.templateKey || null,
          updatedAt: unit.updatedAt || nowIso(),
          meta: {
            schoolName: db.school.name || '',
            academicYear: db.school.academicYear || '115學年度',
            roleName: (unit.meta && unit.meta.roleName) || unit.name,
            outgoingPerson: (unit.meta && unit.meta.outgoingPerson) || '',
            incomingPerson: (unit.meta && unit.meta.incomingPerson) || '',
            handoverDate: (unit.meta && unit.meta.handoverDate) || '',
            notes: (unit.meta && unit.meta.notes) || ''
          },
          tasks: deepClone(unit.tasks || []),
          calendar: deepClone(unit.calendar || []),
          assets: deepClone(unit.assets || []),
          contacts: deepClone(unit.contacts || [])
        };
      }

      if (action === 'importUnit') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        var imported = null;
        if (root.HandoverStore && typeof root.HandoverStore.importStateFromJson === 'function') {
          var res = root.HandoverStore.importStateFromJson(args.jsonString);
          if (!res || !res.ok) throw createApiError((res && res.error) || '匯入 JSON 格式無效。', 400);
          imported = res.state;
        } else {
          try {
            imported = JSON.parse(args.jsonString);
          } catch (_e) {
            throw createApiError('匯入檔案不是有效的 JSON 格式。', 400);
          }
        }
        if (imported.meta) {
          ['roleName', 'outgoingPerson', 'incomingPerson', 'handoverDate', 'notes'].forEach(function (k) {
            if (imported.meta[k] !== undefined) unit.meta[k] = toSafeStr(imported.meta[k]);
          });
        }
        unit.tasks = Array.isArray(imported.tasks) ? deepClone(imported.tasks) : [];
        unit.calendar = sortCalendar(Array.isArray(imported.calendar) ? deepClone(imported.calendar) : []);
        unit.assets = Array.isArray(imported.assets) ? deepClone(imported.assets) : [];
        unit.contacts = Array.isArray(imported.contacts) ? deepClone(imported.contacts) : [];
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      if (action === 'applyUnitPreset') {
        unit = findUnitOrThrow(db, args.unitId);
        if (!canEditUnit(user, unit)) throw createApiError('權限不足。', 403);
        if (args.clear) {
          unit.tasks = [];
          unit.calendar = [];
          unit.assets = [];
          unit.contacts = [];
        } else {
          var preset = getPresetForDept(args.departmentId || unit.departmentId);
          unit.tasks = preset.tasks;
          unit.calendar = preset.calendar;
          unit.assets = preset.assets;
          unit.contacts = preset.contacts;
        }
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit), stats: computeUnitStats(unit) };
      }

      // ---- 系統管理者專屬 ----
      if (!canManageSystem(user)) {
        throw createApiError('權限不足：僅系統管理者可執行此管理功能。', 403);
      }

      if (action === 'updateSchool') {
        var sp = args.patch || {};
        if (sp.name !== undefined) db.school.name = toSafeStr(sp.name).trim() || db.school.name;
        if (sp.academicYear !== undefined) db.school.academicYear = toSafeStr(sp.academicYear).trim() || db.school.academicYear;
        db.school.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, school: deepClone(db.school) };
      }

      if (action === 'listUsers') {
        return { ok: true, users: db.users.map(sanitizeUser) };
      }

      if (action === 'createUser') {
        var cp = args.payload || {};
        var newUname = toSafeStr(cp.username).trim();
        var newDname = toSafeStr(cp.displayName).trim();
        var newPwd2 = toSafeStr(cp.password);
        if (!newUname || !newDname || newPwd2.length < 6) {
          throw createApiError('請填寫帳號、顯示姓名與至少 6 碼密碼。', 400);
        }
        if (db.users.some(function (u) { return u.username.toLowerCase() === newUname.toLowerCase(); })) {
          throw createApiError('帳號「' + newUname + '」已存在。', 400);
        }
        now = nowIso();
        var created = {
          id: nextStaticId('user'),
          username: newUname,
          displayName: newDname,
          demoSecret: newPwd2,
          active: cp.active !== false,
          identities: Array.isArray(cp.identities) ? deepClone(cp.identities).slice(0, MAX_IDENTITIES_PER_USER) : [],
          createdAt: now,
          updatedAt: now
        };
        db.users.push(created);
        saveStaticDb(db);
        return { ok: true, user: sanitizeUser(created) };
      }

      if (action === 'updateUser') {
        var target = db.users.find(function (u) { return u.id === args.userId; });
        if (!target) throw createApiError('找不到指定帳號。', 404);
        var up = args.payload || {};
        var nextActive = up.active !== undefined ? Boolean(up.active) : target.active;
        var nextIds = Array.isArray(up.identities) ? deepClone(up.identities).slice(0, MAX_IDENTITIES_PER_USER) : target.identities;
        var stillHasAdmin = db.users.some(function (u) {
          var act = u.id === target.id ? nextActive : u.active;
          var ids = u.id === target.id ? nextIds : u.identities;
          return act && (ids || []).some(function (i) { return i && i.role === ROLES.ADMIN; });
        });
        if (!stillHasAdmin) throw createApiError('系統至少須保留一位啟用中的系統管理者。', 400);
        if (up.displayName !== undefined) target.displayName = toSafeStr(up.displayName).trim() || target.displayName;
        target.active = nextActive;
        target.identities = nextIds;
        target.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, user: sanitizeUser(target) };
      }

      if (action === 'resetUserPassword') {
        var rTarget = db.users.find(function (u) { return u.id === args.userId; });
        if (!rTarget) throw createApiError('找不到指定帳號。', 404);
        var np = toSafeStr(args.newPassword);
        if (np.length < 6) throw createApiError('新密碼長度至少需 6 個字元。', 400);
        rTarget.demoSecret = np;
        rTarget.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, message: '已重設該帳號密碼。' };
      }

      if (action === 'createUnit') {
        var cu = args.payload || {};
        var uName = toSafeStr(cu.name).trim();
        var deptId = toSafeStr(cu.departmentId);
        if (!uName || !db.departments.some(function (d) { return d.id === deptId; })) {
          throw createApiError('請選擇有效處室並填寫組別名稱。', 400);
        }
        var deptObj = db.departments.find(function (d) { return d.id === deptId; });
        var uPreset = cu.usePreset ? getPresetForDept(deptId) : { tasks: [], calendar: [], assets: [], contacts: [] };
        now = nowIso();
        var newUnit = {
          id: nextStaticId('unit'),
          departmentId: deptId,
          name: uName,
          description: toSafeStr(cu.description),
          templateKey: DEPT_TO_TEMPLATE_ID[deptId] || deptId,
          meta: {
            roleName: (deptObj ? deptObj.name + '－' : '') + uName,
            outgoingUserId: null,
            incomingUserId: null,
            outgoingPerson: '',
            incomingPerson: '',
            handoverDate: '',
            notes: '',
            reviewStatus: 'pending',
            reviewNote: '',
            reviewedBy: '',
            reviewedAt: ''
          },
          tasks: uPreset.tasks,
          calendar: uPreset.calendar,
          assets: uPreset.assets,
          contacts: uPreset.contacts,
          attachments: [],
          updatedAt: now
        };
        db.units.push(newUnit);
        saveStaticDb(db);
        return { ok: true, unit: deepClone(newUnit) };
      }

      if (action === 'updateUnitDefinition') {
        unit = findUnitOrThrow(db, args.unitId);
        var ud = args.payload || {};
        if (ud.departmentId && db.departments.some(function (d) { return d.id === ud.departmentId; })) {
          unit.departmentId = ud.departmentId;
        }
        if (ud.name !== undefined) unit.name = toSafeStr(ud.name).trim() || unit.name;
        if (ud.description !== undefined) unit.description = toSafeStr(ud.description);
        unit.updatedAt = nowIso();
        saveStaticDb(db);
        return { ok: true, unit: deepClone(unit) };
      }

      if (action === 'deleteUnit') {
        idx = db.units.findIndex(function (u) { return u.id === args.unitId; });
        if (idx === -1) throw createApiError('找不到指定的組別。', 404);
        db.units.splice(idx, 1);
        saveStaticDb(db);
        return { ok: true };
      }

      if (action === 'getSchoolBackup') {
        return {
          schemaVersion: 2,
          exportedAt: nowIso(),
          school: deepClone(db.school),
          departments: deepClone(db.departments),
          units: deepClone(db.units),
          users: db.users.map(sanitizeUser)
        };
      }

      if (action === 'restoreSchoolBackup') {
        var parsedBackup;
        try {
          parsedBackup = JSON.parse(args.jsonString);
        } catch (_e) {
          throw createApiError('備份檔不是有效的 JSON 格式。', 400);
        }
        if (!parsedBackup || !Array.isArray(parsedBackup.departments) || !Array.isArray(parsedBackup.units)) {
          throw createApiError('備份檔結構不完整。', 400);
        }
        if (parsedBackup.school) db.school = deepClone(parsedBackup.school);
        db.departments = deepClone(parsedBackup.departments);
        db.units = deepClone(parsedBackup.units);
        saveStaticDb(db);
        return {
          ok: true,
          school: deepClone(db.school),
          departmentCount: db.departments.length,
          unitCount: db.units.length
        };
      }

      throw createApiError('不支援的操作：' + action, 400);
    });
  }

  function request(method, url, body, options) {
    var opts = options || {};

    if (isFileProtocol()) {
      return Promise.reject(
        createApiError(
          '偵測到您直接雙擊開啟 HTML 檔（file://）。v2.0 多人權限版請先在專案資料夾執行「node server.mjs」，再用瀏覽器開啟「http://localhost:3000」。',
          0
        )
      );
    }

    var headers = {
      Accept: 'application/json',
      'X-Requested-With': 'CampusHandover'
    };

    var fetchOpts = {
      method: method,
      credentials: 'same-origin',
      headers: headers
    };

    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      fetchOpts.body = JSON.stringify(body);
    }

    return root.fetch(url, fetchOpts).then(
      function (res) {
        return res
          .text()
          .then(function (text) {
            var data = null;
            if (text) {
              try {
                data = JSON.parse(text);
              } catch (_err) {
                data = null;
              }
            }

            // 自訂網域靜態託管偵測：GET /api/auth/me 若回傳 404/405 且非後端 JSON，自動降級為靜態體驗模式
            if (
              opts.allowStaticFallback &&
              (res.status === 404 || res.status === 405) &&
              data === null
            ) {
              staticModeForced = true;
              return handleStaticRequest('getMe', {});
            }

            if (res.status === 401 && !opts.skipUnauthorizedHook && unauthorizedHandler) {
              unauthorizedHandler(
                (data && data.error) || '登入已逾時或已在其他裝置登出，請重新登入。'
              );
            }

            if (!res.ok) {
              var msg =
                (data && data.error) ||
                (res.status === 403
                  ? '您沒有權限執行此操作。'
                  : res.status === 404
                    ? '找不到指定的資料。'
                    : '伺服器回應錯誤（HTTP ' + res.status + '）。');
              throw createApiError(msg, res.status, data);
            }

            return data !== null ? data : { ok: true, rawText: text };
          });
      },
      function () {
        throw createApiError(
          '無法連線到校內伺服器，請確認「node server.mjs」是否已啟動。',
          0
        );
      }
    );
  }

  function dispatch(staticAction, staticArgs, serverFn) {
    if (isStaticDemoMode()) {
      return handleStaticRequest(staticAction, staticArgs || {});
    }
    return serverFn();
  }

  return {
    isFileProtocol: isFileProtocol,
    isStaticDemoMode: isStaticDemoMode,
    setUnauthorizedHandler: setUnauthorizedHandler,

    // 認證
    getMe: function () {
      return dispatch('getMe', {}, function () {
        return request('GET', '/api/auth/me', undefined, {
          skipUnauthorizedHook: true,
          allowStaticFallback: true
        });
      });
    },
    login: function (username, password) {
      return dispatch('login', { username: username, password: password }, function () {
        return request(
          'POST',
          '/api/auth/login',
          { username: username, password: password },
          { skipUnauthorizedHook: true }
        );
      });
    },
    logout: function () {
      return dispatch('logout', {}, function () {
        return request('POST', '/api/auth/logout', {}, { skipUnauthorizedHook: true });
      });
    },
    changePassword: function (oldPassword, newPassword) {
      return dispatch('changePassword', { oldPassword: oldPassword, newPassword: newPassword }, function () {
        return request('POST', '/api/auth/change-password', {
          oldPassword: oldPassword,
          newPassword: newPassword
        });
      });
    },

    // 工作台總覽
    getWorkspace: function () {
      return dispatch('getWorkspace', {}, function () {
        return request('GET', '/api/workspace');
      });
    },

    // 單一組別
    getUnit: function (unitId) {
      return dispatch('getUnit', { unitId: unitId }, function () {
        return request('GET', '/api/units/' + encodePart(unitId));
      });
    },
    updateUnitMeta: function (unitId, patch) {
      return dispatch('updateUnitMeta', { unitId: unitId, patch: patch }, function () {
        return request('PATCH', '/api/units/' + encodePart(unitId) + '/meta', patch);
      });
    },
    updateUnitReview: function (unitId, payload) {
      return dispatch('updateUnitReview', { unitId: unitId, payload: payload }, function () {
        return request('PATCH', '/api/units/' + encodePart(unitId) + '/review', payload);
      });
    },
    addTask: function (unitId, taskInput) {
      return dispatch('addTask', { unitId: unitId, taskInput: taskInput }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/tasks', taskInput);
      });
    },
    addTasksBatch: function (unitId, tasks) {
      return dispatch('addTasksBatch', { unitId: unitId, tasks: tasks }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/tasks/batch', {
          tasks: tasks
        });
      });
    },
    parseUnitFile: function (unitId, payload) {
      return dispatch('parseUnitFile', { unitId: unitId, payload: payload }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/files/parse', payload);
      });
    },
    getAttachmentDownloadUrl: function (unitId, attachmentId) {
      if (isStaticDemoMode()) return '#';
      return (
        '/api/units/' +
        encodePart(unitId) +
        '/attachments/' +
        encodePart(attachmentId) +
        '/download'
      );
    },
    deleteAttachment: function (unitId, attachmentId) {
      return dispatch('deleteAttachment', { unitId: unitId, attachmentId: attachmentId }, function () {
        return request(
          'DELETE',
          '/api/units/' + encodePart(unitId) + '/attachments/' + encodePart(attachmentId)
        );
      });
    },
    updateTask: function (unitId, taskId, patch) {
      return dispatch('updateTask', { unitId: unitId, taskId: taskId, patch: patch }, function () {
        return request(
          'PATCH',
          '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId),
          patch
        );
      });
    },
    cycleTask: function (unitId, taskId) {
      return dispatch('cycleTask', { unitId: unitId, taskId: taskId }, function () {
        return request(
          'POST',
          '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId) + '/cycle',
          {}
        );
      });
    },
    deleteTask: function (unitId, taskId) {
      return dispatch('deleteTask', { unitId: unitId, taskId: taskId }, function () {
        return request(
          'DELETE',
          '/api/units/' + encodePart(unitId) + '/tasks/' + encodePart(taskId)
        );
      });
    },
    addCalendar: function (unitId, item) {
      return dispatch('addCalendar', { unitId: unitId, item: item }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/calendar', item);
      });
    },
    deleteCalendar: function (unitId, itemId) {
      return dispatch('deleteCalendar', { unitId: unitId, itemId: itemId }, function () {
        return request(
          'DELETE',
          '/api/units/' + encodePart(unitId) + '/calendar/' + encodePart(itemId)
        );
      });
    },
    addAsset: function (unitId, asset) {
      return dispatch('addAsset', { unitId: unitId, asset: asset }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/assets', asset);
      });
    },
    toggleAsset: function (unitId, assetId) {
      return dispatch('toggleAsset', { unitId: unitId, assetId: assetId }, function () {
        return request(
          'POST',
          '/api/units/' + encodePart(unitId) + '/assets/' + encodePart(assetId) + '/toggle',
          {}
        );
      });
    },
    deleteAsset: function (unitId, assetId) {
      return dispatch('deleteAsset', { unitId: unitId, assetId: assetId }, function () {
        return request(
          'DELETE',
          '/api/units/' + encodePart(unitId) + '/assets/' + encodePart(assetId)
        );
      });
    },
    addContact: function (unitId, contact) {
      return dispatch('addContact', { unitId: unitId, contact: contact }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/contacts', contact);
      });
    },
    deleteContact: function (unitId, contactId) {
      return dispatch('deleteContact', { unitId: unitId, contactId: contactId }, function () {
        return request(
          'DELETE',
          '/api/units/' + encodePart(unitId) + '/contacts/' + encodePart(contactId)
        );
      });
    },
    exportUnit: function (unitId) {
      return dispatch('exportUnit', { unitId: unitId }, function () {
        return request('GET', '/api/units/' + encodePart(unitId) + '/export');
      });
    },
    importUnit: function (unitId, jsonString) {
      return dispatch('importUnit', { unitId: unitId, jsonString: jsonString }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/import', {
          jsonString: jsonString
        });
      });
    },
    applyUnitPreset: function (unitId, departmentId, clear) {
      return dispatch('applyUnitPreset', { unitId: unitId, departmentId: departmentId, clear: Boolean(clear) }, function () {
        return request('POST', '/api/units/' + encodePart(unitId) + '/preset', {
          departmentId: departmentId,
          clear: Boolean(clear)
        });
      });
    },

    // 系統管理者專屬 API
    updateSchool: function (patch) {
      return dispatch('updateSchool', { patch: patch }, function () {
        return request('PATCH', '/api/admin/school', patch);
      });
    },
    listUsers: function () {
      return dispatch('listUsers', {}, function () {
        return request('GET', '/api/admin/users');
      });
    },
    createUser: function (payload) {
      return dispatch('createUser', { payload: payload }, function () {
        return request('POST', '/api/admin/users', payload);
      });
    },
    updateUser: function (userId, payload) {
      return dispatch('updateUser', { userId: userId, payload: payload }, function () {
        return request('PATCH', '/api/admin/users/' + encodePart(userId), payload);
      });
    },
    resetUserPassword: function (userId, newPassword) {
      return dispatch('resetUserPassword', { userId: userId, newPassword: newPassword }, function () {
        return request(
          'POST',
          '/api/admin/users/' + encodePart(userId) + '/reset-password',
          { newPassword: newPassword }
        );
      });
    },
    createUnit: function (payload) {
      return dispatch('createUnit', { payload: payload }, function () {
        return request('POST', '/api/admin/units', payload);
      });
    },
    updateUnitDefinition: function (unitId, payload) {
      return dispatch('updateUnitDefinition', { unitId: unitId, payload: payload }, function () {
        return request('PATCH', '/api/admin/units/' + encodePart(unitId), payload);
      });
    },
    deleteUnit: function (unitId) {
      return dispatch('deleteUnit', { unitId: unitId }, function () {
        return request('DELETE', '/api/admin/units/' + encodePart(unitId));
      });
    },
    getSchoolBackup: function () {
      return dispatch('getSchoolBackup', {}, function () {
        return request('GET', '/api/admin/backup');
      });
    },
    restoreSchoolBackup: function (jsonString) {
      return dispatch('restoreSchoolBackup', { jsonString: jsonString }, function () {
        return request('POST', '/api/admin/restore', { jsonString: jsonString });
      });
    }
  };
});

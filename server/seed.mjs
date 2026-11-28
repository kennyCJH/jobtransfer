/**
 * 臺灣嘉義市蘭潭國民小學（暨附設幼兒園）115 學年度業務交接系統 — 初始架構與示範帳號
 * 依《臺灣嘉義市蘭潭國民小學 115 學年度兼任行政職務分配表》建置，
 * 並納入「校長室（校長）」、輔導處增設「特教組長」，以及附設幼兒園「附設幼兒園主任」與「教保組長」。
 * 注意：「輔導處」為蘭潭國小正式標準名稱。
 */
import { createRequire } from 'node:module';
import { hashPassword as defaultHashPassword } from './auth.mjs';
import { ROLES } from './rbac.mjs';

const require = createRequire(import.meta.url);
const Templates = require('../js/templates.js');

/** 蘭潭國小 7 大處室／單位架構 */
export const DEPARTMENTS_SEED = [
  { id: 'dept-principal', code: 'principal', name: '校長室', icon: '🏛️', stage: '國小', order: 1 },
  { id: 'dept-academic', code: 'academic', name: '教務處', icon: '🏫', stage: '國小', order: 2 },
  { id: 'dept-student', code: 'student', name: '學務處', icon: '🎒', stage: '國小', order: 3 },
  { id: 'dept-general', code: 'general', name: '總務處', icon: '🔧', stage: '國小', order: 4 },
  { id: 'dept-counseling', code: 'counseling', name: '輔導處', icon: '💛', stage: '國小', order: 5 },
  { id: 'dept-kindergarten', code: 'kindergarten', name: '附設幼兒園', icon: '🧸', stage: '幼兒園', order: 6 },
  { id: 'dept-homeroom', code: 'homeroom', name: '班級導師', icon: '👩‍🏫', stage: '國小', order: 7 }
];

/** 處室代號對應到 js/templates.js 的實務範本 id */
const DEPT_TO_TEMPLATE_ID = {
  'dept-academic': 'elementary-academic',
  'dept-student': 'elementary-student-affairs',
  'dept-general': 'elementary-general-affairs',
  'dept-counseling': 'elementary-counseling',
  'dept-kindergarten': 'kindergarten-all',
  'dept-homeroom': 'homeroom-teacher'
};

/** 校長室專屬台灣國小校務交接實務建議清單 */
const PRINCIPAL_PRESET = {
  tasks: [
    {
      title: '校長交接印信、法定移交清冊與校務總帳會同監交點清',
      category: '特殊提醒',
      priority: 'high',
      status: 'todo',
      location: '校長室／總務處文書組與主計室',
      detail: '依公務人員交代條例備妥校長移交清冊，含印信關防、校產總表、銀行專戶餘額、未結案件與預算執行表，會同教育處監交人點清簽署。'
    },
    {
      title: '學校中長程校務發展計畫與特色課程願景移交',
      category: '文件檔案',
      priority: 'high',
      status: 'todo',
      location: '校長室雲端專卷／校務發展委員會紀錄',
      detail: '彙整蘭潭國小中長程發展計畫、校訂特色課程方向、雙語／數位學習等重大競爭型計畫進度與檢核指標。'
    },
    {
      title: '重大校園營繕工程、耐震補強與資本門預算執行總覽',
      category: '例行業務',
      priority: 'high',
      status: 'todo',
      location: '校長室／總務處重大工程專卷',
      detail: '整理進行中工程契約、履約爭議或保固追蹤項目、跨年度保留款及補助款核銷期限。'
    },
    {
      title: '家長會、志工團、校友會、社區里長與宮廟／企業贊助窗口引介',
      category: '特殊提醒',
      priority: 'high',
      status: 'todo',
      location: '校長室重要人脈聯絡簿',
      detail: '整理家長會長與常委名單、教育基金會／獎助學金捐助人脈、社區合作夥伴及年度重要拜會時程。'
    },
    {
      title: '校務評鑑、危機處理專案與校內人事編制重要備忘',
      category: '文件檔案',
      priority: 'normal',
      status: 'todo',
      location: '校長室保密櫃／人事室協調紀錄',
      detail: '移交近期校務評鑑追蹤建議、行政團隊職務安排考量、高關懷校安／申訴未結案件與重要保密備忘。'
    }
  ],
  calendar: [
    { month: 8, title: '新學年度校長交接、行政團隊布達與開學校務會議', note: '確認各處室與附設幼兒園年度工作計畫核定與開學整備。' },
    { month: 9, title: '家長代表大會暨家長會長改選交接', note: '協同輔導處與總務處辦理家長委員會成立與年度經費協調。' },
    { month: 11, title: '校慶運動會與社區貴賓邀請統籌', note: '核定校慶活動流程、傑出校友與志工表揚名單。' },
    { month: 1, title: '第一學期校務檢討與年度預算結算督導', note: '督導各處室經費執行率與寒假工程修繕排程。' },
    { month: 5, title: '下學年度兼任行政職務徵詢與課務編排定案', note: '提早規劃各處室主任、組長與幼兒園職務銜接。' },
    { month: 6, title: '畢業典禮、各處室業務交接監交與校務會議', note: '透過本系統總覽全校各處組交接進度並完成校長監交核閱。' }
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
      type: '系統',
      name: '嘉義市政府教育處校務行政與重要通報平台',
      accessOrPlace: '教育處校務入口網',
      handoffNote: '移交校長層級核定與通報聯絡資訊（帳號密碼由承辦單位重設）。',
      checked: false
    },
    {
      type: '物品',
      name: '校長職章、官章簽名章與校長室鑰匙／保密櫃鑰匙',
      accessOrPlace: '校長室上鎖辦公抽屜與保密鐵櫃',
      handoffNote: '會同監交人與總務處文書組逐項清點並登載用印移交紀錄。',
      checked: false
    },
    {
      type: '物品',
      name: '校長室重要檔案專卷、校史獎盃清冊與公務平板',
      accessOrPlace: '校長室檔案櫃',
      handoffNote: '核對校產財產標籤並完成借用人移轉。',
      checked: false
    }
  ],
  contacts: [
    { name: '嘉義市政府教育處對口科室', org: '嘉義市政府教育處', phone: '（請補上校內常用專線）', note: '校務重大通報、校長會議與專案補助聯繫' },
    { name: '家長會長暨家長會總幹事', org: '蘭潭國小家長會', phone: '（請補上聯絡電話）', note: '校務支持、校慶與畢業典禮協辦窗口' },
    { name: '學區里長與社區發展協會', org: '蘭潭周邊社區窗口', phone: '（請補上聯絡電話）', note: '通學步道、社區共榮活動與防災聯繫' }
  ]
};

/** 公開給登入畫面展示的開箱示範帳號速查表（嚴格不含密碼雜湊） */
export const DEMO_ACCOUNTS_HINT = [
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

let seedIdSeq = 0;
function nextSeedId(prefix) {
  seedIdSeq += 1;
  return `${prefix}_seed_${Date.now().toString(36)}_${seedIdSeq}`;
}

function sortCalendarByAcademicYear(list) {
  const weight = (m) => (m >= 8 ? m - 8 : m + 4);
  return list.slice().sort((a, b) => weight(a.month) - weight(b.month));
}

function materializePreset(tpl) {
  if (!tpl) {
    return {
      tasks: [],
      calendar: [],
      assets: [],
      contacts: []
    };
  }

  return {
    tasks: (tpl.tasks || []).map((t) => ({
      id: nextSeedId('task'),
      title: t.title,
      category: t.category,
      priority: t.priority,
      status: t.status || 'todo',
      location: t.location || '',
      detail: t.detail || ''
    })),
    calendar: sortCalendarByAcademicYear(
      (tpl.calendar || []).map((c) => ({
        id: nextSeedId('cal'),
        month: c.month,
        title: c.title,
        note: c.note || ''
      }))
    ),
    assets: (tpl.assets || []).map((a) => ({
      id: nextSeedId('asset'),
      type: a.type,
      name: a.name,
      accessOrPlace: a.accessOrPlace || '',
      handoffNote: a.handoffNote || '',
      checked: Boolean(a.checked)
    })),
    contacts: (tpl.contacts || []).map((ct) => ({
      id: nextSeedId('contact'),
      name: ct.name,
      org: ct.org || '',
      phone: ct.phone || '',
      note: ct.note || ''
    }))
  };
}

/**
 * 依處室取得對應的台灣校園實務建議交接內容（皆自動補上全新唯一 id）
 * @param {string} departmentId
 * @returns {{ tasks: Array, calendar: Array, assets: Array, contacts: Array }}
 */
export function getPresetContentForDepartment(departmentId) {
  if (departmentId === 'dept-principal') {
    return materializePreset(PRINCIPAL_PRESET);
  }
  const templateId = Object.prototype.hasOwnProperty.call(DEPT_TO_TEMPLATE_ID, departmentId)
    ? DEPT_TO_TEMPLATE_ID[departmentId]
    : null;
  const tpl = templateId ? Templates.getTemplateById(templateId) : null;
  return materializePreset(tpl);
}

/**
 * 臺灣嘉義市蘭潭國民小學 115 學年度兼任行政職務 ＋ 校長室 ＋ 輔導處特教組 ＋ 附設幼兒園（主任、教保組長）＋ 班級導師
 * 共 24 個專屬交接單位
 */
const UNITS_BLUEPRINT = [
  // ================= 1. 校長室（1 職） =================
  {
    id: 'unit-principal-office',
    departmentId: 'dept-principal',
    name: '校長',
    description: '綜理全校校務、中長程校務發展計畫、印信與校產總帳移交、家長會與社區窗口及各處室監交統籌',
    roleName: '校長室－校長',
    notes: '交接重點：校長法定移交清冊、中長程校務發展計畫、進行中重大工程與預算、家長會與社區重要人脈，以及督導各處室完成 115 學年度交接。'
  },

  // ================= 2. 教務處（6 職） =================
  {
    id: 'unit-acad-director',
    departmentId: 'dept-academic',
    name: '教務主任',
    description: '綜理教務處業務、校訂課程與教學計畫核定、教師甄選與全校課務督導',
    roleName: '教務處－教務主任',
    notes: '交接重點：115 學年度教務處整體工作計畫、課程計畫備查進度、重大競爭型計畫經費與跨處室協調窗口。',
    extraTasks: [
      {
        title: '教務處年度計畫、經費分配與公文核章權限移交',
        category: '例行業務',
        priority: 'high',
        location: '教務處雲端資料夾／公文系統',
        detail: '盤點教務處各組年度補助經費執行率、尚未結案計畫與嘉義市政府教育處對口聯繫人。'
      }
    ]
  },
  {
    id: 'unit-acad-teaching',
    departmentId: 'dept-academic',
    name: '教學研究組長',
    description: '排課配課、代課鐘點、教學研究、領域社群、公開觀課與學習扶助業務',
    roleName: '教務處－教學研究組長',
    notes: '交接重點：下學期課表草稿、代課鐘點表、定期評量試卷彌封規範、領域教學研究會與學習扶助經費核銷。',
    extraTasks: [
      {
        title: '校內教師專業學習社群與公開授課紀錄移交',
        category: '文件檔案',
        priority: 'high',
        location: '教務處教學研究資料夾',
        detail: '彙整各領域觀議課排程、精進教學計畫成果與學習扶助篩選測驗帳號權限。'
      }
    ]
  },
  {
    id: 'unit-acad-curriculum',
    departmentId: 'dept-academic',
    name: '課程發展組長',
    description: '校訂課程發展、課發會運作、課程計畫撰寫備查、教科書評選與學力品質',
    roleName: '教務處－課程發展組長',
    notes: '交接重點：115 學年度學校課程計畫備查版本、課發會會議紀錄、跨領域彈性課程與教科書版本清冊。',
    extraTasks: [
      {
        title: '學校總體課程計畫與課發會歷屆會議紀錄點交',
        category: '文件檔案',
        priority: 'high',
        location: '教務處課程發展資料夾／嘉義市課程計畫平台',
        detail: '確認課程計畫備查審查意見回覆進度、教科書評選紀錄與校訂課程教材庫。'
      }
    ]
  },
  {
    id: 'unit-acad-resource',
    departmentId: 'dept-academic',
    name: '教學資源組長',
    description: '圖書室經營與閱讀推動、學籍註冊編班、專科教室與教學資源設備管理',
    roleName: '教務處－教學資源組長',
    notes: '交接重點：校務行政系統學籍與圖書系統權限、新生報到編班清冊、閱讀推動計畫與專科教室教具清點。',
    extraTasks: [
      {
        title: '圖書管理系統權限、閱讀推動計畫與教學設備清冊交接',
        category: '系統帳號',
        priority: 'high',
        location: '圖書室／校務行政系統',
        detail: '移交圖書流通管理權限、愛的書庫聯繫窗口、學籍卡片與專科教室鑰匙清點。'
      }
    ]
  },
  {
    id: 'unit-acad-digital',
    departmentId: 'dept-academic',
    name: '數位學習組長',
    description: '生生用平板與 MDM 載具管理、數位學習精進方案、校園網路資訊系統維運',
    roleName: '教務處－數位學習組長',
    notes: '交接重點：平板與充電車清冊、MDM／校務資訊管理權限、數位學習平台（因材網／均一）帳號與機房維運窗口。',
    extraTasks: [
      {
        title: '生生用平板載具、充電車與 MDM 管理平台權限點交',
        category: '系統帳號',
        priority: 'high',
        location: '資訊機房／數位學習載具清冊',
        detail: '核對全校行動載具數量與報修紀錄、移交管理員授權方式（勿留存明文密碼）及資訊委外廠商窗口。'
      }
    ]
  },
  {
    id: 'unit-acad-advisory',
    departmentId: 'dept-academic',
    name: '輔導團副召',
    description: '嘉義市國教輔導團業務聯繫、到校輔導／公開研習規劃、跨校資源與經費核銷',
    roleName: '教務處－輔導團副召',
    notes: '交接重點：國教輔導團年度行事曆、研習承辦流程、團員公假與代課費核銷規範及教育處對口聯繫方式。',
    extraTasks: [
      {
        title: '嘉義市國教輔導團年度計畫、研習核銷與聯絡窗口移交',
        category: '例行業務',
        priority: 'high',
        location: '教務處輔導團專案資料夾',
        detail: '整理輔導團年度工作計畫、全國教師在職進修網研習開課權限、講師鐘點與成果報告格式。'
      }
    ]
  },

  // ================= 3. 學務處（6 職） =================
  {
    id: 'unit-stud-director',
    departmentId: 'dept-student',
    name: '學務主任',
    description: '綜理學務處年度計畫、校園危機處理、學生品格與大型全校活動統籌',
    roleName: '學務處－學務主任',
    notes: '交接重點：學務處年度工作計畫、校安緊急應變通報鏈、大型活動經費統籌與家長會／志工團協調窗口。',
    extraTasks: [
      {
        title: '校園安全緊急應變通報流程與學務處年度計畫移交',
        category: '特殊提醒',
        priority: 'high',
        location: '學務處主任資料夾',
        detail: '確認校安緊急聯絡網、重大活動（校慶、畢業典禮）統籌時程與志工團負責人聯絡方式。'
      }
    ]
  },
  {
    id: 'unit-stud-discipline',
    departmentId: 'dept-student',
    name: '生教組長',
    description: '生活教育、交通導護輪值、愛心志工聯繫、校安通報、防霸凌與學生出缺席',
    roleName: '學務處－生教組長',
    notes: '交接重點：教育部校安通報帳號移交、上下學交通導護排班表、無線電對講機與反霸凌／防制藥物濫用專案資料。',
    extraTasks: [
      {
        title: '上下學交通導護排班、導護裝備與校安通報系統權限點交',
        category: '實體物品',
        priority: 'high',
        location: '學務處生教組／警衛室導護櫃',
        detail: '點交導護旗、反光背心、無線電對講機，並確認愛心交通志工隊聯絡名單與校安通報帳號變更。'
      }
    ]
  },
  {
    id: 'unit-stud-food',
    departmentId: 'dept-student',
    name: '食育組長',
    description: '營養午餐規劃、食農／食育課程推動、午餐補助審查、校園食材登錄與衛生查核',
    roleName: '學務處－食育組長',
    notes: '交接重點：校園食材登錄平台權限、營養午餐合約與廚房／團膳檢核紀錄、弱勢學生午餐補助清冊與食育教學計畫。',
    extraTasks: [
      {
        title: '校園食材登錄平台、午餐補助清冊與食育課程計畫移交',
        category: '例行業務',
        priority: 'high',
        location: '學務處食育組／校園食材登錄平台',
        detail: '交接午餐驗收標準與異常通報流程、弱勢午餐補助審查名冊、營養師／廚房聯繫窗口與食農教育經費。'
      }
    ]
  },
  {
    id: 'unit-stud-pe',
    departmentId: 'dept-student',
    name: '體育組長',
    description: '校隊組訓與對外賽事報名、運動會競賽規程、體適能檢測、運動場地與器材管理',
    roleName: '學務處－體育組長',
    notes: '交接重點：體育器材室鑰匙與器材盤點、各校隊教練聯絡方式與參賽補助核銷、體適能檢測上傳系統權限。',
    extraTasks: [
      {
        title: '體育器材室清冊、體適能上傳權限與校隊賽事經費交接',
        category: '實體物品',
        priority: 'high',
        location: '體育器材室／學務處體育組',
        detail: '逐項清點球類與田徑器材、點交器材室鑰匙、移交校隊外聘教練合約與運動會賽程檔案。'
      }
    ]
  },
  {
    id: 'unit-stud-health',
    departmentId: 'dept-student',
    name: '衛生組長',
    description: '傳染病防疫通報、健康促進學校、掃區分配、資源回收環保教育與健康中心聯繫',
    roleName: '學務處－衛生組長',
    notes: '交接重點：傳染病停課通報標準流程、全校掃具與外掃區分配圖、健康促進計畫核銷及與護理師協力業務。',
    extraTasks: [
      {
        title: '傳染病防疫通報流程、全校外掃區分配與健康促進計畫移交',
        category: '例行業務',
        priority: 'high',
        location: '學務處衛生組／健康中心',
        detail: '交接校內停課與清消通報 SOP、資源回收廠商聯繫方式、視力與口腔保健健康促進成果資料。'
      }
    ]
  },
  {
    id: 'unit-stud-activity',
    departmentId: 'dept-student',
    name: '訓育組長',
    description: '課後社團、校慶與兒童節活動、畢業旅行／校外教學平安保險、自治市與模範生',
    roleName: '學務處－訓育組長',
    notes: '交接重點：課後社團外聘師資查驗與收退費清冊、校外教學招標與平安保險流程、學生自治市與年度典禮腳本。',
    extraTasks: [
      {
        title: '課後社團開班收退費清冊與校外教學活動檔案移交',
        category: '文件檔案',
        priority: 'high',
        location: '學務處訓育組雲端資料夾',
        detail: '確認社團師資不適任查驗紀錄、社團報名系統權限、校慶與畢業典禮流程腳本。'
      }
    ]
  },

  // ================= 4. 總務處（4 職） =================
  {
    id: 'unit-gen-director',
    departmentId: 'dept-general',
    name: '總務主任',
    description: '綜理總務處業務、校舍工程營繕、預算採購監督、校園防災與財產總管',
    roleName: '總務處－總務主任',
    notes: '交接重點：進行中校舍修繕／工程契約、年度資本門與經常門預算進度、校園防災計畫與總務重要廠商名單。',
    extraTasks: [
      {
        title: '進行中校園工程契約、預算執行總表與防災計畫移交',
        category: '文件檔案',
        priority: 'high',
        location: '總務處主任室／工程專卷',
        detail: '盤點未驗收工程與保固期清單、年度消防／公安／水質定期檢驗排程與總務緊急維修廠商。'
      }
    ]
  },
  {
    id: 'unit-gen-affairs',
    departmentId: 'dept-general',
    name: '事務組長',
    description: '全校財產盤點、公用鑰匙、採購招標、校園水電冷氣修繕、保全合約與場地租借',
    roleName: '總務處－事務組長',
    notes: '交接重點：帳物相符逐項點交財產清冊、全校備用鑰匙箱、小額採購與招標流程、水電消防定期維護合約。',
    extraTasks: [
      {
        title: '全校備用鑰匙箱、財產清冊與水電冷氣維護合約點交',
        category: '實體物品',
        priority: 'high',
        location: '總務處事務組／鑰匙保管箱',
        detail: '會同監交人核對鑰匙編號清冊、財產系統管理權限、保全設定窗口及各項例行維護契約期限。'
      }
    ]
  },
  {
    id: 'unit-gen-docs',
    departmentId: 'dept-general',
    name: '文書組長',
    description: '電子公文收發與檔案管理、校印與職章關防保管、校務會議紀錄與法規彙整',
    roleName: '總務處－文書組長',
    notes: '交接重點：電子公文系統收發管理權限、學校印信關防點交、檔案室歸檔清冊與校務會議紀錄彙編。',
    extraTasks: [
      {
        title: '電子公文總收發權限、印信關防與檔案室清冊點交',
        category: '系統帳號',
        priority: 'high',
        location: '總務處文書組／印信保管櫃',
        detail: '確認自然人／機關憑證移交程序、點交學校大小印信並登載用印簿、核對逾期未歸檔公文清單。'
      }
    ]
  },
  {
    id: 'unit-gen-cashier',
    departmentId: 'dept-general',
    name: '出納組長',
    description: '教職員薪資與鐘點費發放、零用金結帳、註冊與代收代辦費收繳、銀行支票與收據管理',
    roleName: '總務處－出納組長',
    notes: '交接重點：零用金現金與未核銷單據務必會同監交人當面點清、出納系統與金融機構印鑑變更、空白收據結存點交。',
    extraTasks: [
      {
        title: '零用金現金盤點、空白收據結存與銀行印鑑變更清冊',
        category: '特殊提醒',
        priority: 'high',
        location: '總務處出納組保險箱／出納系統',
        detail: '務必由監交人會同清點零用金現金、未報銷單據、存摺支票簿與空白收據起訖號碼，並簽署出納移交清冊。'
      }
    ]
  },

  // ================= 5. 輔導處（4 職：含新增特教組） =================
  {
    id: 'unit-couns-director',
    departmentId: 'dept-counseling',
    name: '輔導主任',
    description: '綜理輔導處年度計畫、三級預防個案督導、特教行政統籌與親師合作',
    roleName: '輔導處－輔導主任',
    notes: '高度保密提醒：督導個案與性平／兒保案件請依保密規定當面交接，並移交專輔教師與特教跨專業團隊聯繫窗口。',
    extraTasks: [
      {
        title: '輔導處年度計畫、三級個案督導與保密專卷移交',
        category: '特殊提醒',
        priority: 'high',
        location: '輔導處主任室保密鐵櫃',
        detail: '當面說明進行中重大兒保／性平／高關懷案件追蹤進度、專兼輔教師督導安排與特教推行委員會運作。'
      }
    ]
  },
  {
    id: 'unit-couns-guidance',
    departmentId: 'dept-counseling',
    name: '輔導組長',
    description: '高關懷認輔追蹤、保密個案紀錄移交、兒保性平通報、親職講座與生命家庭教育',
    roleName: '輔導處－輔導組長',
    notes: '高度保密提醒：個案輔導紀錄與性平兒保資料限當面點交上鎖保密櫃，嚴禁透過公開群組傳輸。',
    extraTasks: [
      {
        title: '認輔學生名單、保密櫃鑰匙與家庭／親職教育經費核銷移交',
        category: '特殊提醒',
        priority: 'high',
        location: '輔導處保密鐵櫃／關懷 e 起來平台',
        detail: '當面點交上鎖個案卷宗與鑰匙、交接小團體輔導及親職講座合約與補助成果報告格式。'
      }
    ]
  },
  {
    id: 'unit-couns-data',
    departmentId: 'dept-counseling',
    name: '資料組長',
    description: '輔導 B 卡歸檔、心理測驗工具、親職與家庭教育宣導、愛心志工聯繫與輔導統計資料',
    roleName: '輔導處－資料組長',
    notes: '交接重點：全校輔導紀錄表（B 卡）清點與轉出入移轉紀錄、心理測驗工具與常模清冊、輔導刊物與親職活動檔案。',
    extraTasks: [
      {
        title: '輔導 B 卡清冊、心理測驗工具櫃與輔導專刊檔案移交',
        category: '文件檔案',
        priority: 'high',
        location: '輔導處資料組檔案櫃',
        detail: '核對各班 B 卡與轉出入學生資料移轉紀錄、點交心理測驗工具箱與輔導處公用影音設備。'
      }
    ]
  },
  {
    id: 'unit-couns-special',
    departmentId: 'dept-counseling',
    name: '特教組長',
    description: '全國特教通報網、特教鑑定安置與轉銜、IEP 個別化教育計畫、資源班排課、特教助理員核銷與無障礙輔具',
    roleName: '輔導處－特教組長',
    notes: '交接重點：全國特殊教育資訊網／特教通報網權限移轉、特教生鑑定安置與升學轉銜時程、IEP 會議紀錄、特教助理員經費核銷與特教輔具盤點。',
    extraTasks: [
      {
        title: '全國特教通報網權限、IEP 清冊、鑑定安置時程與特教助理員核銷移交',
        category: '系統帳號',
        priority: 'high',
        location: '輔導處特教組保密櫃／全國特教通報網',
        detail: '移交全國特教通報網管理權限（勿存明文密碼）、各年級特教生 IEP 與轉銜名冊、資源班課表、特教推行委員會紀錄、專業團隊服務申請與無障礙輔具清冊。'
      }
    ]
  },

  // ================= 6. 附設幼兒園（2 職） =================
  {
    id: 'unit-kinder-director',
    departmentId: 'dept-kindergarten',
    name: '附設幼兒園主任',
    description: '綜理附設幼兒園園務、全國幼生系統與補助申報、招生作業、基礎評鑑與跨處室協調',
    roleName: '附設幼兒園－附設幼兒園主任',
    notes: '交接重點：全國幼兒園幼生管理系統權限、嘉義市公立幼兒園招生簡章與抽籤作業、各項就學補助核銷與基礎評鑑專卷。',
    extraTasks: [
      {
        title: '全國幼生管理系統管理權限、招生作業與就學補助清冊移交',
        category: '系統帳號',
        priority: 'high',
        location: '附設幼兒園辦公室／全國幼兒園幼生管理系統',
        detail: '交接幼生學籍與補助申報時程、基礎評鑑檔案夾、附設幼兒園人事代理代課聯繫及與校本部總務／出納對口流程。'
      }
    ]
  },
  {
    id: 'unit-kinder-care',
    departmentId: 'dept-kindergarten',
    name: '教保組長',
    description: '統籌班級教保課程、幼生過敏與委託餵藥清冊、家長接送授權卡、餐點留樣與教具消毒',
    roleName: '附設幼兒園－教保組長',
    notes: '幼生安全第一！務必逐班核對幼生過敏原、託藥委託書作業、接送授權卡照片、每日餐點 125g 留樣 48 小時規範與教具消毒紀錄。',
    extraTasks: [
      {
        title: '全園幼生過敏／委託餵藥總表、接送授權卡與教保課程檔案交接',
        category: '特殊提醒',
        priority: 'high',
        location: '附設幼兒園教保組資料櫃／各班聯絡區',
        detail: '核對各班特殊體質與過敏幼生清冊、每日餐點留樣檢核表、主題教保課程資源、幼小銜接活動與教具消毒清點。'
      }
    ]
  },

  // ================= 7. 班級導師（可由系統管理者依各班增設） =================
  {
    id: 'unit-home-class',
    departmentId: 'dept-homeroom',
    name: '班級導師（交接示範）',
    description: '班級班務交接、班費結算、學生特殊體質與過敏、家長群組與教室鑰匙冷氣卡（管理者可依各班增設）',
    roleName: '班級導師',
    notes: '交接重點：學生食物／藥物過敏備忘、班費明細單據、家長聯繫群組交接與教室鑰匙冷氣卡。系統管理者可於「系統管理中心」自由新增各年級班別。'
  }
];

/**
 * 產生完整的蘭潭國小 115 學年度 v2.1 初始學校資料庫物件
 * @param {(plain: string) => string} [hashPasswordFn]
 */
export function createInitialDatabase(hashPasswordFn = defaultHashPassword) {
  const now = new Date().toISOString();
  const departments = DEPARTMENTS_SEED.map((d) => ({ ...d }));

  const units = UNITS_BLUEPRINT.map((bp) => {
    const preset = getPresetContentForDepartment(bp.departmentId);
    const templateKey = DEPT_TO_TEMPLATE_ID[bp.departmentId] || bp.departmentId;
    const roleSpecificTasks = Array.isArray(bp.extraTasks)
      ? bp.extraTasks.map((t) => ({
          id: nextSeedId('task'),
          title: t.title,
          category: t.category || '例行業務',
          priority: t.priority || 'high',
          status: t.status || 'todo',
          location: t.location || '',
          detail: t.detail || ''
        }))
      : [];

    return {
      id: bp.id,
      departmentId: bp.departmentId,
      name: bp.name,
      description: bp.description,
      templateKey,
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
      tasks: [...roleSpecificTasks, ...preset.tasks],
      calendar: preset.calendar,
      assets: preset.assets,
      contacts: preset.contacts,
      attachments: [],
      updatedAt: now
    };
  });

  const users = [
    {
      id: 'user-admin',
      username: 'admin',
      displayName: '系統管理員',
      passwordHash: hashPasswordFn('admin123'),
      active: true,
      identities: [{ role: ROLES.ADMIN, departmentId: null, unitId: null }],
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'user-principal',
      username: 'principal',
      displayName: '蘭潭國小校長',
      passwordHash: hashPasswordFn('school123'),
      active: true,
      identities: [{ role: ROLES.PRINCIPAL, departmentId: null, unitId: null }],
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'user-director-acad',
      username: 'director_acad',
      displayName: '教務主任',
      passwordHash: hashPasswordFn('school123'),
      active: true,
      identities: [{ role: ROLES.DIRECTOR, departmentId: 'dept-academic', unitId: null }],
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'user-director-kinder',
      username: 'director_kinder',
      displayName: '附設幼兒園主任',
      passwordHash: hashPasswordFn('school123'),
      active: true,
      identities: [{ role: ROLES.DIRECTOR, departmentId: 'dept-kindergarten', unitId: null }],
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'user-chief-dual',
      username: 'chief_dual',
      displayName: '雙重身份組長（交接示範）',
      passwordHash: hashPasswordFn('school123'),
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
      passwordHash: hashPasswordFn('school123'),
      active: true,
      identities: [
        { role: ROLES.SECTION_CHIEF, departmentId: 'dept-kindergarten', unitId: 'unit-kinder-care' }
      ],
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
    departments,
    units,
    users
  };
}

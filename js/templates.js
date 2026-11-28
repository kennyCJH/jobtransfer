/**
 * 校園交接通 — 台灣國中小・幼兒園實務交接範本模組
 * Dual-Mode：瀏覽器自動掛載 window.HandoverTemplates；Node.js 透過 module.exports 匯出。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.HandoverTemplates = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 交接項目分類 */
  var CATEGORIES = ['系統帳號', '實體物品', '文件檔案', '例行業務', '特殊提醒'];

  /** 任務進度狀態 */
  var STATUSES = ['todo', 'doing', 'done'];

  /** 任務進度中文標籤 */
  var STATUS_LABELS = {
    todo: '待處理',
    doing: '交接中',
    done: '已完成'
  };

  /** 任務優先級 */
  var PRIORITIES = ['high', 'normal', 'low'];

  /** 任務優先級中文標籤 */
  var PRIORITY_LABELS = {
    high: '必做急件',
    normal: '一般事項',
    low: '參考資訊'
  };

  /**
   * 6 套貼近台灣校園實務的開箱即用交接範本
   * 涵蓋：國中小四處室（教務、學務、總務、輔導）、班級導師、幼兒園教保與行政
   */
  var TEMPLATES = [
    // ------------------------------------------------------------
    // 1. 國小／國中－教務處
    // ------------------------------------------------------------
    {
      id: 'elementary-academic',
      icon: '🏫',
      name: '國小／國中－教務處',
      stage: '國中小',
      summary: '適合教學組、註冊組、設備組與教務主任交接，涵蓋排課、學籍、教科書、評量與研習。',
      defaultMeta: {
        roleName: '教務處（教學／註冊／設備組）',
        notes: '請特別確認下學期課表草稿、新生編班進度與全國教師在職進修網管理員權限是否已完成轉移。'
      },
      tasks: [
        {
          title: '校務行政系統（學籍與成績模組）權限移交',
          category: '系統帳號',
          priority: 'high',
          location: '縣市校務行政系統／資訊組',
          detail: '請會同資訊組停用前任承辦權限、開通新承辦人角色；切勿直接留存明文密碼。',
          status: 'todo'
        },
        {
          title: '下學期排課表、配課原則與代課鐘點清冊交接',
          category: '例行業務',
          priority: 'high',
          location: '教務處共用雲端／01_課務排課',
          detail: '交接各領域減授節數、超鐘點上限、跨校合聘教師及不排課時段備忘。',
          status: 'todo'
        },
        {
          title: '教科書評選會議紀錄與訂購發放清冊',
          category: '文件檔案',
          priority: 'high',
          location: '教務處鐵櫃第 2 層／教科書資料夾',
          detail: '核對各年級版本、轉學生備用書數量及書商對帳簽收單，確認開學前到書日期。',
          status: 'todo'
        },
        {
          title: '定期評量試卷印製保密流程與題庫位置說明',
          category: '特殊提醒',
          priority: 'high',
          location: '教務處油印室／上鎖試卷櫃',
          detail: '說明命題審題時程、試卷彌封保管規定，以及特殊生放大字體／報讀考卷準備流程。',
          status: 'todo'
        },
        {
          title: '學生轉出入、中輟通報與學籍卡整理',
          category: '文件檔案',
          priority: 'normal',
          location: '教務處學籍室上鎖櫃',
          detail: '盤點歷屆學籍卡片與近期轉出入公文，確認教育局每月學籍人數回報格式。',
          status: 'todo'
        },
        {
          title: '教師進修研習時數審核與學習扶助補助核銷',
          category: '例行業務',
          priority: 'normal',
          location: '全國教師在職進修網／教務處雲端',
          detail: '整理學習扶助開班名冊、篩選測驗時程與經費結報範本。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '新生編班、發放教科書與公告正式課表', note: '開學前 1 週完成配課與代課老師聘任' },
        { month: 9, title: '學籍人數呈報與學習扶助開班申請', note: '核對各班人數並回報教育局' },
        { month: 10, title: '第一次定期評量與領域教學觀摩', note: '提前 2 週發放命題審題通知單' },
        { month: 1, title: '期末成績結算、補考與寒假課務盤點', note: '提醒導師準時送出成績與評語' },
        { month: 4, title: '新生報到作業與教科書評選前置', note: '寄發入學通知單並安排各領域評選會議' },
        { month: 6, title: '畢業典禮證書印製與下學年課程計畫送審', note: '畢業證書套印前務必雙人校對姓名' }
      ],
      assets: [
        {
          type: '系統',
          name: '縣市校務行政系統（學籍／成績／排課）',
          accessOrPlace: '各縣市單一簽入入口網（SSO）',
          handoffNote: '向資訊組申請移轉管理權限，勿記錄明文密碼',
          checked: false
        },
        {
          type: '系統',
          name: '全國教師在職進修資訊網',
          accessOrPlace: 'https://www4.inservice.edu.tw/',
          handoffNote: '移交學校研習業務承辦帳號設定方式',
          checked: false
        },
        {
          type: '物品',
          name: '油印室與試卷保密櫃鑰匙',
          accessOrPlace: '教務處主任抽屜／承辦人保管箱',
          handoffNote: '當面點清正本與備用鑰匙支數並簽收',
          checked: false
        },
        {
          type: '物品',
          name: '教務處職章、成績證明章與學籍專用隨身碟',
          accessOrPlace: '教務處辦公桌右側第一層',
          handoffNote: '確認隨身碟已加密且不含私人檔案',
          checked: false
        }
      ],
      contacts: [
        { name: '教科書聯合書商窗口', org: '康軒／翰林／南一區域業務', phone: '（請補上業務手機）', note: '開學補書與教具配送聯繫' },
        { name: '教育局課程與學籍承辦人', org: '縣市政府教育局國教科', phone: '（請補上分機）', note: '學籍人數、課程計畫備查窗口' },
        { name: '影印機與油印機維修工程師', org: '校園事務機合約廠商', phone: '（請補上報修專線）', note: '段考前務必先確認碳粉與滾筒存量' }
      ]
    },

    // ------------------------------------------------------------
    // 2. 國小／國中－學務處
    // ------------------------------------------------------------
    {
      id: 'elementary-student-affairs',
      icon: '🎒',
      name: '國小／國中－學務處',
      stage: '國中小',
      summary: '適合訓育組、生教組、體育組、衛生組與學務主任，涵蓋導護、午餐補助、社團與防疫校安。',
      defaultMeta: {
        roleName: '學務處（生教／訓育／體育／衛生組）',
        notes: '請優先確認校安通報帳號、導護輪值表、弱勢午餐補助名冊與近期傳染病停課標準。'
      },
      tasks: [
        {
          title: '教育部校安通報系統與防霸凌專線交接',
          category: '系統帳號',
          priority: 'high',
          location: '教育部校安中心網站／學務處值班本',
          detail: '確認新承辦人已完成帳號權限異動，並熟記緊急校安事件法定通報時限（24 小時內）。',
          status: 'todo'
        },
        {
          title: '營養午餐合約與弱勢學生餐費補助名冊移交',
          category: '例行業務',
          priority: 'high',
          location: '學務處共用資料夾／午餐與補助',
          detail: '交接低收、中低收與導師認定補助審查表、每月食材登錄平台作業及團膳廠商罰則表。',
          status: 'todo'
        },
        {
          title: '上下學交通導護排班表與愛心志工聯絡名冊',
          category: '例行業務',
          priority: 'high',
          location: '學務處公告欄資料夾／導護輪值表',
          detail: '核對老師輪值順序、免導護減免原則，以及愛心媽媽／志工隊長的聯繫群組。',
          status: 'todo'
        },
        {
          title: '課後社團、校隊報名簡章與指導費核銷流程',
          category: '文件檔案',
          priority: 'normal',
          location: '學務處雲端／社團與校隊',
          detail: '交接社團外聘師資良民證查驗紀錄、收費標準與退費計算表格。',
          status: 'todo'
        },
        {
          title: '校園傳染病通報、健康檢查與防疫物資清點',
          category: '特殊提醒',
          priority: 'high',
          location: '健康中心／衛生組倉庫',
          detail: '與校護核對腸病毒、流感停課通報流程、疫苗接種同意書時程與酒精口罩庫存。',
          status: 'todo'
        },
        {
          title: '學生獎懲、出缺席統計與校外教學平安保險',
          category: '文件檔案',
          priority: 'normal',
          location: '校務系統學務模組／學務處櫃子',
          detail: '說明請假核准權限、畢業旅行及校外教學投保名單與遊覽車安檢表。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '公告導護輪值表、社團簡章與午餐開辦準備', note: '檢查學生平安保險與廚房衛生紀錄' },
        { month: 9, title: '弱勢餐費補助申請與全校防災疏散演練', note: '配合國家防災日完成演練成果上傳' },
        { month: 11, title: '校慶運動會與校外教學規劃', note: '提前確認場地、醫護與交通接駁' },
        { month: 2, title: '下學期社團開課與開學環境消毒', note: '通知志工隊新學期導護排班' },
        { month: 5, title: '水域安全宣導與畢業旅行檢核', note: '落實防溺宣導並填報教育部回報單' },
        { month: 6, title: '社團成果展、導護感謝狀與暑假安全宣導', note: '彙整整學年補助核銷與社團結餘' }
      ],
      assets: [
        {
          type: '系統',
          name: '教育部校安通報網／校園食材登錄平台',
          accessOrPlace: '校安中心及食材登錄專屬網站',
          handoffNote: '請透過正式異動流程移轉承辦人權限，勿共享個人密碼',
          checked: false
        },
        {
          type: '系統',
          name: '校務行政系統（學務出缺席與獎懲模組）',
          accessOrPlace: '縣市單一簽入系統',
          handoffNote: '確認開通出缺席審核與報表匯出權限',
          checked: false
        },
        {
          type: '物品',
          name: '導護背心、指揮旗、哨子與無線電對講機',
          accessOrPlace: '學務處入口裝備架／充電座',
          handoffNote: '清點無線電支數並測試電池續航力',
          checked: false
        },
        {
          type: '物品',
          name: '體育器材室鑰匙、廣播系統操作卡與活動麥克風',
          accessOrPlace: '學務處公用鑰匙盒',
          handoffNote: '標註各支鑰匙對應場館與測試廣播主機',
          checked: false
        }
      ],
      contacts: [
        { name: '營養午餐團膳廠商駐校窗口', org: '合約團膳公司', phone: '（請補上手機）', note: '每日供餐異常、素食／過敏餐調整即時聯繫' },
        { name: '交通導護志工隊長', org: '學校愛心志工隊', phone: '（請補上手機）', note: '學期初排班與臨時請假調度' },
        { name: '轄區派出所與衛生所承辦', org: '在地警政／衛生單位', phone: '（請補上電話）', note: '上下學交通安全支援與傳染病通報聯繫' }
      ]
    },

    // ------------------------------------------------------------
    // 3. 國小／國中－總務處
    // ------------------------------------------------------------
    {
      id: 'elementary-general-affairs',
      icon: '🔧',
      name: '國小／國中－總務處',
      stage: '國中小',
      summary: '適合事務組、出納組、文書組與總務主任，涵蓋財產清點、鑰匙印章、採購修繕與防災合約。',
      defaultMeta: {
        roleName: '總務處（事務／出納／文書組）',
        notes: '總務交接首重「帳物相符」：請務必會同會計與監交人逐項點清財產、零用金、鑰匙與學校印信。'
      },
      tasks: [
        {
          title: '學校財產與非消耗品清冊逐項盤點移交',
          category: '實體物品',
          priority: 'high',
          location: '財產管理系統／總務處財產櫃',
          detail: '依財產管理系統列印移交清冊，逐一核對高單價設備（投影機、冷氣、筆電）編號與保管人。',
          status: 'todo'
        },
        {
          title: '全校公用鑰匙、門禁磁扣與職章印信清點',
          category: '實體物品',
          priority: 'high',
          location: '總務處保險箱與上鎖鑰匙櫃',
          detail: '點交大門、配電室、機房、警衛室與各教室備用鑰匙，造冊簽收並確認磁扣權限清單。',
          status: 'todo'
        },
        {
          title: '公文系統、政府電子採購網與財產系統權限交接',
          category: '系統帳號',
          priority: 'high',
          location: '縣市公文系統／電子採購網',
          detail: '辦理自然人憑證或工商憑證保管人異動與系統權限移轉，切勿私下共用憑證密碼。',
          status: 'todo'
        },
        {
          title: '水電、電梯、冷氣、消防與飲水機維護合約總表',
          category: '文件檔案',
          priority: 'high',
          location: '總務處合約資料櫃第 1 層',
          detail: '整理各廠商合約起訖日、每月保養簽到表、水質檢驗紀錄與到期續約提前提醒日。',
          status: 'todo'
        },
        {
          title: '小額採購核銷流程、零用金結帳與場地租借管理',
          category: '例行業務',
          priority: 'normal',
          location: '出納組保險箱／總務雲端',
          detail: '點交零用金現金餘額與未核銷單據、說明共同供應契約下單及校園場地外借收費標準。',
          status: 'todo'
        },
        {
          title: '校園防災計畫、建築物公共安全與消防安檢申報',
          category: '特殊提醒',
          priority: 'high',
          location: '總務處防災資料夾',
          detail: '提醒每年消防檢修申報、高低壓用電檢驗與校樹修剪時程，避免逾期受罰或產生公安風險。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '開學前全校水電冷氣巡檢、洗水塔與飲水機水質檢驗', note: '開學前務必確認濾心更換與用電安全' },
        { month: 9, title: '新學年度財產保管人異動盤點與班級冷氣卡發放', note: '配合班級異動更新財產清冊' },
        { month: 11, title: '年度消防安全設備檢修申報與會計年度結帳前置', note: '12 月中前須完成各項修繕請款核銷' },
        { month: 1, title: '年度財產總盤點與寒假修繕工程施工監工', note: '把握寒假空檔安排高噪音修繕' },
        { month: 4, title: '汛期前屋頂排水清淤與防颱物資檢核', note: '檢查抽水機、沙包與緊急照明燈' },
        { month: 7, title: '暑假大型工程施作、班級冷氣清洗與年度採購招標', note: '核對暑期校園施工門禁與廠商安全切結' }
      ],
      assets: [
        {
          type: '系統',
          name: '縣市電子公文系統／財產管理系統',
          accessOrPlace: '公務電腦內網捷徑',
          handoffNote: '向文書與資訊人員申請承辦人權限交接，勿存明文密碼',
          checked: false
        },
        {
          type: '系統',
          name: '政府電子採購網與共同供應契約平台',
          accessOrPlace: 'https://web.pcc.gov.tw/',
          handoffNote: '確認採購憑證交接流程與新任人員受訓資格',
          checked: false
        },
        {
          type: '物品',
          name: '全校備用鑰匙箱（含配電室、機房、警衛室）',
          accessOrPlace: '總務處事務組上鎖鑰匙櫃',
          handoffNote: '逐一把數核對標籤號碼，遺失需立即註記換鎖',
          checked: false
        },
        {
          type: '物品',
          name: '學校關防／職章／零用金保險箱鑰匙',
          accessOrPlace: '總務處保險箱（雙人會同交接）',
          handoffNote: '需由監交人見證清點並變更保險箱密碼',
          checked: false
        }
      ],
      contacts: [
        { name: '特約水電修繕師傅', org: '在地水電行', phone: '（請補上手機）', note: '跳電、漏水、燈具馬桶緊急叫修' },
        { name: '飲水機與冷氣保養廠商', org: '年度維護合約廠商', phone: '（請補上報修專線）', note: '每季換濾心、夏季冷氣異常搶修' },
        { name: '消防安檢與電梯保養公司', org: '特約機電安全廠商', phone: '（請補上 24 小時專線）', note: '電梯困人緊急救援與年度消防申報' }
      ]
    },

    // ------------------------------------------------------------
    // 4. 國小／國中－輔導處
    // ------------------------------------------------------------
    {
      id: 'elementary-counseling',
      icon: '💛',
      name: '國小／國中－輔導處',
      stage: '國中小',
      summary: '適合輔導組、特教組、資料組與輔導主任，強調特教通報、認輔紀錄保密移交與親師活動。',
      defaultMeta: {
        roleName: '輔導處（輔導／特教／資料組）',
        notes: '個案輔導紀錄、性平與兒保案件屬高度機密，請務必採「當面點交上鎖櫃」方式移交，嚴禁透過公開群組傳輸。'
      },
      tasks: [
        {
          title: '高關懷學生、認輔紀錄與個案保密檔案點交',
          category: '特殊提醒',
          priority: 'high',
          location: '輔導處雙層上鎖保密櫃',
          detail: '逐案說明目前追蹤中之高關懷學生、三級輔諮中心轉介進度與保密原則，紙本檔案上鎖移交。',
          status: 'todo'
        },
        {
          title: '全國特殊教育資訊網（特教通報網）管理權限移交',
          category: '系統帳號',
          priority: 'high',
          location: 'https://special.moe.gov.tw/',
          detail: '確認新任特教業務承辦權限移轉，並檢視目前鑑定安置、轉銜與 IEP 完成狀態。',
          status: 'todo'
        },
        {
          title: '特教生 IEP、轉銜會議紀錄與特教助理員經費核銷',
          category: '文件檔案',
          priority: 'high',
          location: '特教組專用保密櫃／加密硬碟',
          detail: '交接各班特教生障礙類別、考場服務需求、專業團隊（職能／語言治療）服務時數表。',
          status: 'todo'
        },
        {
          title: '兒少保護、家庭暴力與性平事件法定通報流程交接',
          category: '特殊提醒',
          priority: 'high',
          location: '關懷 e 起來平台／輔導處緊急手冊',
          detail: '確認法定 24 小時通報窗口、保密代號編碼方式與調查小組成員聯絡名單。',
          status: 'todo'
        },
        {
          title: '學校日、親職教育講座與生命／生涯輔導活動檔案',
          category: '例行業務',
          priority: 'normal',
          location: '輔導處共用雲端／親職與宣導',
          detail: '交接講師口袋名單、鐘點費核銷範例、活動成果報告格式與家長滿意度問卷。',
          status: 'todo'
        },
        {
          title: '學生輔導資料 B 卡移轉與新生／畢業生銜接清冊',
          category: '文件檔案',
          priority: 'normal',
          location: '輔導處資料組檔案櫃',
          detail: '核對各班綜合紀錄表回收狀況、轉出學生密封寄送登記簿與小六／國三升學輔導資料。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '新生特教轉銜聯繫、認輔教師分派與開學親職公告', note: '開學前主動通知導師班上需特別關懷學生' },
        { month: 9, title: '開學一個月內完成特教生 IEP 會議與班親會', note: '提醒特教通報網確認學生資料無誤' },
        { month: 10, title: '鑑定安置提報與特教宣導月活動', note: '留意縣市鑑輔會提報截止日' },
        { month: 1, title: '期末個案結案檢討與寒假高關懷學生關懷排程', note: '確認長假期間脆弱家庭聯繫窗口' },
        { month: 3, title: '下學期親職講座與跨教育階段（幼小／小國／國高）轉銜', note: '及早召開轉銜會議並寄送轉銜資料' },
        { month: 6, title: '學生 B 卡回收歸檔、認輔感恩與期末成果結報', note: '特教助理員與專業團隊經費核銷截止' }
      ],
      assets: [
        {
          type: '系統',
          name: '全國特殊教育資訊網（特教通報網）',
          accessOrPlace: 'https://special.moe.gov.tw/',
          handoffNote: '依程序申請學校管理帳號移轉，勿留明文密碼',
          checked: false
        },
        {
          type: '系統',
          name: '衛生福利部關懷 e 起來通報平台',
          accessOrPlace: 'https://ecare.mohw.gov.tw/',
          handoffNote: '熟記通報流程與社工回覆追蹤方式',
          checked: false
        },
        {
          type: '物品',
          name: '個案保密檔案櫃鑰匙與諮商室門禁鑰匙',
          accessOrPlace: '輔導主任與專輔教師保管處',
          handoffNote: '當面清點並簽收，確認櫃體鎖頭完好',
          checked: false
        },
        {
          type: '物品',
          name: '心理測驗工具箱、沙遊／媒材教具與錄音筆',
          accessOrPlace: '個別諮商室儲藏櫃',
          handoffNote: '清點測驗題本與指導手冊完整度',
          checked: false
        }
      ],
      contacts: [
        { name: '學生輔導諮商中心駐區心理師／社工', org: '縣市輔諮中心', phone: '（請補上專線）', note: '三級個案轉介、危機介入與專業諮詢' },
        { name: '特教資源中心巡迴輔導老師', org: '縣市特教資源中心', phone: '（請補上分機）', note: '鑑定安置評估與特教輔具借用聯繫' },
        { name: '家防中心與社福中心主責社工', org: '縣市政府社會局', phone: '113／（請補上分機）', note: '高風險脆弱家庭跨網絡聯繫' }
      ]
    },

    // ------------------------------------------------------------
    // 5. 國中小－班級導師
    // ------------------------------------------------------------
    {
      id: 'homeroom-teacher',
      icon: '👩‍🏫',
      name: '國中小－班級導師',
      stage: '國中小',
      summary: '適合學期中代課交接或新學年換導師使用，包含班費結算、學生特況、家長溝通與教室物品。',
      defaultMeta: {
        roleName: '班級導師',
        notes: '請特別當面交代特殊體質（食物／藥物過敏）、家庭聯絡注意事項與班費收支餘額，讓新導師安心接手。'
      },
      tasks: [
        {
          title: '學生基本名冊與特殊狀況備忘錄（過敏／用藥／家庭禁忌）',
          category: '特殊提醒',
          priority: 'high',
          location: '導師桌帶鎖抽屜／密封備忘袋',
          detail: '標註對食物或藥物過敏學生、氣喘／癲癇處置方式、接送限制對象及家長偏好聯繫時段。',
          status: 'todo'
        },
        {
          title: '班費收支明細表、發票收據與現金餘額點交',
          category: '文件檔案',
          priority: 'high',
          location: '班費資料夾／班親會會計代表',
          detail: '核對每筆收入與支出單據，雙方簽名確認結餘金額，並於家長群組公告交接明細。',
          status: 'todo'
        },
        {
          title: '家長 LINE 群組管理權與聯絡簿慣例交接',
          category: '系統帳號',
          priority: 'high',
          location: '班級 LINE 群組／親師生平台',
          detail: '由原導師在群組正式介紹新導師、移交記事本重要公告與班級代表聯絡方式。',
          status: 'todo'
        },
        {
          title: '教室大門鑰匙、冷氣遙控器／冷氣卡與教學遙控器點交',
          category: '實體物品',
          priority: 'high',
          location: '講台抽屜與導師辦公桌',
          detail: '逐項測試單槍投影機／大屏電視、擴音麥克風、冷氣卡餘額與窗戶門鎖是否正常。',
          status: 'todo'
        },
        {
          title: '班級課表、座位表、幹部名單與掃區值日生輪值表',
          category: '例行業務',
          priority: 'normal',
          location: '教室後方公佈欄／班務資料夾',
          detail: '說明科任老師教學習慣、午餐打菜動線、外掃區範圍與資源回收時間。',
          status: 'todo'
        },
        {
          title: '學生成績登錄進度、學習扶助與課後照顧名單',
          category: '文件檔案',
          priority: 'normal',
          location: '校務系統導師端／點名簿',
          detail: '確認課後安親班接送名單、社團參加名單與需要特別叮嚀作業的學生清單。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '教室佈置、發放教科書與建立家長聯絡管道', note: '開學前先確認教室設備與座號名牌' },
        { month: 9, title: '召開班親會、選出班級代表與確認補助名單', note: '於班親會說明班規與評量方式' },
        { month: 11, title: '期中評量成績關懷與校慶運動會練習', note: '考後主動聯繫學習落後或情緒波動學生家長' },
        { month: 1, title: '期末成績評語結算、班費結算與教室大掃除', note: '寒假前確認物品清空與斷水斷電' },
        { month: 3, title: '校外教學同意書回收與健康檢查追蹤', note: '提醒需複檢學生家長繳交回條' },
        { month: 6, title: '期末總結算、個人物品打包與升年級／畢業交接', note: '整理班務交接清單給下一任導師' }
      ],
      assets: [
        {
          type: '系統',
          name: '校務行政系統（導師出缺席與成績端）',
          accessOrPlace: '縣市單一簽入網站',
          handoffNote: '請教務與學務處同步變更班級導師對應設定',
          checked: false
        },
        {
          type: '系統',
          name: '班級家長 LINE 群組與雲端相簿',
          accessOrPlace: '導師公務手機／LINE',
          handoffNote: '將新導師加入群組並移交重要記事本連結',
          checked: false
        },
        {
          type: '物品',
          name: '教室前後門鑰匙、冷氣遙控器與冷氣儲值卡',
          accessOrPlace: '導師辦公桌第一層抽屜',
          handoffNote: '現場確認冷氣卡餘額並測試門鎖開關',
          checked: false
        },
        {
          type: '物品',
          name: '班級急救箱、備用聯絡簿與教學麥克風',
          accessOrPlace: '教室講台右側櫃子',
          handoffNote: '檢查電池、備用文具與急救包有效期限',
          checked: false
        }
      ],
      contacts: [
        { name: '班級家長代表（總務／活動）', org: '班親會', phone: '（請補上手機）', note: '協助班費管理、活動志工招募' },
        { name: '同學年學年主任', org: '同年級教師社群', phone: '（請補上校內分機）', note: '學年統一進度、段考出題與活動協調' },
        { name: '健康中心校護與專任輔導教師', org: '學務處／輔導處', phone: '（請補上校內分機）', note: '學生突發身體不適或情緒危機支援' }
      ]
    },

    // ------------------------------------------------------------
    // 6. 幼兒園－教保與行政
    // ------------------------------------------------------------
    {
      id: 'kindergarten-all',
      icon: '🧸',
      name: '幼兒園－教保與行政',
      stage: '幼兒園',
      summary: '專為公立／附設幼兒園園長、教保員與行政助理設計，涵蓋幼生過敏用藥、接送授權、餐點教具與全國幼生系統。',
      defaultMeta: {
        roleName: '幼兒園（園務行政／班級教保）',
        notes: '幼生安全第一！交接時請務必「逐童核對」食物過敏原、委託餵藥規則與接送授權卡照片，確認零遺漏。'
      },
      tasks: [
        {
          title: '幼生名冊與食物過敏、慢性病及委託餵藥清冊交接',
          category: '特殊提醒',
          priority: 'high',
          location: '教室點名板／保健箱上鎖盒',
          detail: '逐一核對每位幼生的過敏食物（如蛋、奶、海鮮、堅果）、熱痙攣或氣喘病史，以及每日家長簽署之委託餵藥單與藥袋核對流程。',
          status: 'todo'
        },
        {
          title: '家長接送授權卡與緊急聯絡人名冊點交',
          category: '特殊提醒',
          priority: 'high',
          location: '幼兒園門口簽到櫃／幼生資料夾',
          detail: '核對每位幼生授權接送名單（含親屬照片與身分關係）、禁止接送警示備註，以及臨時委託代接核對證件流程。',
          status: 'todo'
        },
        {
          title: '全國幼兒園幼生管理系統與補助申報權限移交',
          category: '系統帳號',
          priority: 'high',
          location: '全國幼兒園幼生管理系統（全國幼生系統）',
          detail: '辦理系統管理者帳號異動，交接每月幼生入離園登錄、就學補助／延長照顧服務請領清冊；切勿留存明文密碼。',
          status: 'todo'
        },
        {
          title: '每日餐點點心留樣規範、廚房清潔與衛生檢核表',
          category: '例行業務',
          priority: 'high',
          location: '幼兒園廚房／配膳台檢核夾',
          detail: '確認每日餐點與上下午點心 125 公克冷藏留樣 48 小時規範、廚工體檢效期及特殊過敏兒替換餐點流程。',
          status: 'todo'
        },
        {
          title: '學習區教具、繪本、戶外遊具與寢具清點消毒紀錄',
          category: '實體物品',
          priority: 'normal',
          location: '各班教室學習區／教具室',
          detail: '清點積木、美勞耗材、繪本與幼兒午睡床墊編號，交接每週漂白水稀釋比例與定期消毒紀錄表。',
          status: 'todo'
        },
        {
          title: '幼兒園基礎評鑑資料夾與教保活動課程計畫交接',
          category: '文件檔案',
          priority: 'normal',
          location: '園長室評鑑書櫃／園務雲端',
          detail: '交接教保活動設計紀錄、學習評量檔案、餐點菜單審核紀錄及近三年基礎評鑑追蹤項目。',
          status: 'todo'
        }
      ],
      calendar: [
        { month: 8, title: '新生入園適應、收集過敏調查表與接送授權卡', note: '開學前完成全園玩具教具大消毒與環境安檢' },
        { month: 9, title: '全國幼生系統人數核定、就學補助申請與親師座談', note: '留意教育局補助送件截止日' },
        { month: 10, title: '幼兒發展篩檢、流感疫苗接種與萬聖／秋季親子活動', note: '發現疑似發展遲緩幼生需與家長溫暖溝通並轉介早療' },
        { month: 1, title: '寒假延長照顧服務開班、教具大盤點與園務結算', note: '確認留園人數與餐點採購調整' },
        { month: 4, title: '下學年度新生招生簡章公告、登記抽籤與報到', note: '確認優先入園資格證明審查標準' },
        { month: 6, title: '大班畢業典禮、幼小銜接活動與評鑑檔案歸檔', note: '整理大班轉銜資料與期末餐點費結算退費' }
      ],
      assets: [
        {
          type: '系統',
          name: '全國幼兒園幼生管理系統',
          accessOrPlace: '教育部國教署幼生系統網站',
          handoffNote: '依教育局規定變更園務承辦帳號，切勿記錄明文密碼',
          checked: false
        },
        {
          type: '系統',
          name: '校園食材登錄平台（幼兒園專區）與親師聯繫群組',
          accessOrPlace: '食材登錄網站／園方公務平板',
          handoffNote: '確認每日菜單照片上傳作業與公務平板移交',
          checked: false
        },
        {
          type: '物品',
          name: '接送授權卡專盒、託藥登記本與班級保健箱',
          accessOrPlace: '教室門口櫃台／高處安全藥櫃',
          handoffNote: '核對體溫計、冰敷袋與緊急聯絡卡完整度',
          checked: false
        },
        {
          type: '物品',
          name: '幼兒園大門門禁磁扣、教室鑰匙與戶外遊具安全檢查表',
          accessOrPlace: '幼兒園辦公室鑰匙箱',
          handoffNote: '逐一把數點交並確認門口防夾手與監視器運作正常',
          checked: false
        }
      ],
      contacts: [
        { name: '特約食材供應商／配膳廚工', org: '幼兒園廚房與蔬果肉品商', phone: '（請補上手機）', note: '每日早點午餐配送與過敏食材替代確認' },
        { name: '教育局幼教科承辦人', org: '縣市政府教育局幼教科', phone: '（請補上分機）', note: '全國幼生系統、補助請領、招生與基礎評鑑窗口' },
        { name: '鄰近小兒科診所／早療通報中心', org: '社區醫療與早療資源', phone: '（請補上電話）', note: '幼生突發高燒外傷緊急就醫與發展篩檢轉介' }
      ]
    }
  ];

  /**
   * 簡易深拷貝輔助函式（僅處理純 JSON 資料結構）
   */
  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /**
   * 依範本 id 取得對應範本（回傳複本避免外部修改污染原始範本）
   * @param {string} id
   * @returns {object|null}
   */
  function getTemplateById(id) {
    if (typeof id !== 'string' || !id) {
      return null;
    }
    for (var i = 0; i < TEMPLATES.length; i += 1) {
      if (TEMPLATES[i].id === id) {
        return deepClone(TEMPLATES[i]);
      }
    }
    return null;
  }

  return {
    CATEGORIES: CATEGORIES,
    STATUSES: STATUSES,
    STATUS_LABELS: STATUS_LABELS,
    PRIORITIES: PRIORITIES,
    PRIORITY_LABELS: PRIORITY_LABELS,
    TEMPLATES: TEMPLATES,
    getTemplateById: getTemplateById
  };
});

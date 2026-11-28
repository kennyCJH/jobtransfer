import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
  createSessionStore,
  parseCookies,
  buildSessionCookie
} from '../server/auth.mjs';

import {
  ROLES,
  ROLE_LABELS,
  MAX_IDENTITIES_PER_USER,
  validateIdentities,
  hasRole,
  canManageSystem,
  canViewSchoolOverview,
  canViewUnit,
  canEditUnit,
  canReviewUnit,
  getVisibleUnits,
  getVisibleDepartments,
  sanitizeUser
} from '../server/rbac.mjs';

import {
  DEPARTMENTS_SEED,
  DEMO_ACCOUNTS_HINT,
  createInitialDatabase,
  getPresetContentForDepartment
} from '../server/seed.mjs';

import { createDatabase } from '../server/db.mjs';

// ============================================================
// 1. 密碼安全雜湊與 Session 模組 (server/auth.mjs)
// ============================================================
test('auth: hashPassword 與 verifyPassword 應使用隨機鹽值並正確驗證', () => {
  const h1 = hashPassword('school123');
  const h2 = hashPassword('school123');

  assert.equal(typeof h1, 'string');
  assert.notEqual(h1, h2, '相同密碼應產生不同隨機鹽值的雜湊');
  assert.ok(h1.includes(':'));
  assert.equal(verifyPassword('school123', h1), true);
  assert.equal(verifyPassword('school123', h2), true);
  assert.equal(verifyPassword('wrongpass', h1), false);
  assert.equal(verifyPassword('', h1), false);
  assert.equal(verifyPassword('school123', 'not-a-valid-hash'), false);
  assert.equal(verifyPassword('school123', null), false);
  assert.equal(verifyPassword(null, h1), false);
});

test('auth: validatePasswordStrength 應強制 6~128 字元且拒絕非字串', () => {
  assert.equal(validatePasswordStrength('12345').ok, false);
  assert.equal(validatePasswordStrength('').ok, false);
  assert.equal(validatePasswordStrength(null).ok, false);
  assert.equal(validatePasswordStrength({ toString: null, valueOf: null }).ok, false);
  assert.equal(validatePasswordStrength('a'.repeat(129)).ok, false);
  assert.equal(validatePasswordStrength('123456').ok, true);
  assert.equal(validatePasswordStrength('a'.repeat(128)).ok, true);
});

test('auth: createSessionStore 應支援建立、滑動展延、過期失效與單一／全使用者登出', async () => {
  const store = createSessionStore({ ttlMs: 80 });
  const s1 = store.create('user-1');
  const s2 = store.create('user-1');
  const s3 = store.create('user-2');

  assert.ok(s1.token.length >= 64);
  assert.equal(store.get(s1.token)?.userId, 'user-1');
  assert.equal(store.get('unknown-token'), null);

  // 單一銷毀
  store.destroy(s1.token);
  assert.equal(store.get(s1.token), null);
  assert.equal(store.get(s2.token)?.userId, 'user-1');

  // 依使用者批次踢出
  store.destroyAllForUser('user-1');
  assert.equal(store.get(s2.token), null);
  assert.equal(store.get(s3.token)?.userId, 'user-2');

  // 過期失效
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(store.get(s3.token), null);
});

test('auth: parseCookies 與 buildSessionCookie 應符合安全屬性並防原型污染', () => {
  assert.equal(SESSION_COOKIE_NAME, 'campus_sid');
  const parsed = parseCookies('campus_sid=abc123; theme=warm; __proto__=bad');
  assert.equal(parsed.campus_sid, 'abc123');
  assert.equal(parsed.theme, 'warm');
  assert.equal(({}).polluted, undefined);

  const setCookie = buildSessionCookie('tok123', { maxAgeSeconds: 3600 });
  assert.match(setCookie, /campus_sid=tok123/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  assert.match(setCookie, /Max-Age=3600/);

  const clearCookie = buildSessionCookie('', { clear: true });
  assert.match(clearCookie, /campus_sid=;/);
  assert.match(clearCookie, /Max-Age=0/);
});

// ============================================================
// 2. 學校大架構種子與「輔導處/室」更名 (server/seed.mjs)
// ============================================================
test('seed: 應包含蘭潭國小 7 大處室（含校長室與輔導處）、24 個專屬職位（含特教組長、附設幼兒園主任與教保組長）', () => {
  assert.equal(DEPARTMENTS_SEED.length, 7);
  const deptIds = DEPARTMENTS_SEED.map((d) => d.id);
  assert.deepEqual(deptIds, [
    'dept-principal',
    'dept-academic',
    'dept-student',
    'dept-general',
    'dept-counseling',
    'dept-kindergarten',
    'dept-homeroom'
  ]);

  const principalDept = DEPARTMENTS_SEED.find((d) => d.id === 'dept-principal');
  assert.equal(principalDept.name, '校長室');
  const counselingDept = DEPARTMENTS_SEED.find((d) => d.id === 'dept-counseling');
  assert.equal(counselingDept.name, '輔導處');

  const initial = createInitialDatabase(hashPassword);
  assert.equal(initial.schemaVersion, 2);
  assert.equal(initial.school.name, '臺灣嘉義市蘭潭國民小學（暨附設幼兒園）');
  assert.equal(initial.school.academicYear, '115學年度');
  assert.equal(initial.departments.length, 7);
  assert.equal(initial.units.length, 24);
  assert.equal(initial.users.length, 6);

  // 逐一驗證蘭潭國小 PDF 兼任行政職務分配表全部職稱 + 校長 + 輔導處特教組長 + 附設幼兒園主任與教保組長
  const unitNamesByDept = (deptId) => initial.units.filter((u) => u.departmentId === deptId).map((u) => u.name);
  assert.deepEqual(unitNamesByDept('dept-principal'), ['校長']);
  assert.deepEqual(unitNamesByDept('dept-academic'), [
    '教務主任',
    '教學研究組長',
    '課程發展組長',
    '教學資源組長',
    '數位學習組長',
    '輔導團副召'
  ]);
  assert.deepEqual(unitNamesByDept('dept-student'), [
    '學務主任',
    '生教組長',
    '食育組長',
    '體育組長',
    '衛生組長',
    '訓育組長'
  ]);
  assert.deepEqual(unitNamesByDept('dept-general'), [
    '總務主任',
    '事務組長',
    '文書組長',
    '出納組長'
  ]);
  assert.deepEqual(unitNamesByDept('dept-counseling'), [
    '輔導主任',
    '輔導組長',
    '資料組長',
    '特教組長'
  ]);
  assert.deepEqual(unitNamesByDept('dept-kindergarten'), [
    '附設幼兒園主任',
    '教保組長'
  ]);

  // 確保初始資料中不殘留舊稱「輔導室」或「輔導處/室」
  const serialized = JSON.stringify({
    departments: initial.departments,
    units: initial.units
  });
  assert.doesNotMatch(serialized, /輔導室|輔導處\/室/);
  assert.match(serialized, /輔導處/);

  // 示範帳號提示不含任何雜湊
  assert.equal(DEMO_ACCOUNTS_HINT.length, 6);
  for (const hint of DEMO_ACCOUNTS_HINT) {
    assert.equal(hint.passwordHash, undefined);
    assert.ok(hint.username && hint.passwordHint && hint.roleSummary);
  }

  // 確認 7 大處室都能取得建議清單且每筆都有唯一 id
  for (const dept of DEPARTMENTS_SEED) {
    const preset = getPresetContentForDepartment(dept.id);
    assert.ok(preset.tasks.length >= 4, `${dept.id} 應有建議交接任務`);
    assert.ok(preset.calendar.length >= 4);
    assert.ok(preset.assets.length >= 3);
    assert.ok(preset.contacts.length >= 2);
  }
});

// ============================================================
// 3. RBAC 權限引擎與雙重身份隔離 (server/rbac.mjs)
// ============================================================
test('rbac: 常數與 validateIdentities 應嚴格檢核 1~2 種身份與處組配對', () => {
  assert.equal(MAX_IDENTITIES_PER_USER, 2);
  assert.equal(ROLES.ADMIN, 'admin');
  assert.equal(ROLE_LABELS.section_chief, '組長');

  const initial = createInitialDatabase(hashPassword);
  const { departments, units } = initial;

  // 0 個或超過 2 個皆失敗
  assert.equal(validateIdentities([], departments, units).ok, false);
  assert.equal(
    validateIdentities(
      [
        { role: 'admin', departmentId: null, unitId: null },
        { role: 'principal', departmentId: null, unitId: null },
        { role: 'director', departmentId: 'dept-academic', unitId: null }
      ],
      departments,
      units
    ).ok,
    false
  );

  // 非法角色失敗
  assert.equal(validateIdentities([{ role: 'hacker', departmentId: null, unitId: null }], departments, units).ok, false);

  // 主任缺處室或不存在處室失敗
  assert.equal(validateIdentities([{ role: 'director', departmentId: 'dept-none', unitId: null }], departments, units).ok, false);

  // 組長處室與組別不匹配失敗
  const teachingUnit = units.find((u) => u.departmentId === 'dept-academic');
  assert.equal(
    validateIdentities(
      [{ role: 'section_chief', departmentId: 'dept-student', unitId: teachingUnit.id }],
      departments,
      units
    ).ok,
    false
  );

  // 重複身份失敗
  assert.equal(
    validateIdentities(
      [
        { role: 'director', departmentId: 'dept-academic', unitId: null },
        { role: 'director', departmentId: 'dept-academic', unitId: null }
      ],
      departments,
      units
    ).ok,
    false
  );

  // 合法雙重身份通過
  const counselingUnit = units.find((u) => u.departmentId === 'dept-counseling');
  const okDual = validateIdentities(
    [
      { role: 'section_chief', departmentId: 'dept-academic', unitId: teachingUnit.id },
      { role: 'section_chief', departmentId: 'dept-counseling', unitId: counselingUnit.id }
    ],
    departments,
    units
  );
  assert.equal(okDual.ok, true);
  assert.equal(okDual.identities.length, 2);
});

test('rbac: 五大角色、雙重身份聯集、交接人員授權與停用帳號隔離應 100% 精準', () => {
  const initial = createInitialDatabase(hashPassword);
  const { departments, units, users } = initial;

  const admin = users.find((u) => u.username === 'admin');
  const principal = users.find((u) => u.username === 'principal');
  const directorAcad = users.find((u) => u.username === 'director_acad');
  const chiefDual = users.find((u) => u.username === 'chief_dual');
  const teacherKinder = users.find((u) => u.username === 'teacher_kinder');

  const unitTeaching = units.find((u) => u.id === 'unit-acad-teaching');
  const unitReg = units.find((u) => u.id === 'unit-acad-curriculum');
  const unitStud = units.find((u) => u.departmentId === 'dept-student');
  const unitCounsGuidance = units.find((u) => u.id === 'unit-couns-guidance');
  const unitCounsSpecial = units.find((u) => u.id === 'unit-couns-data');
  const unitKinderClass = units.find((u) => u.id === 'unit-kinder-care');

  // 系統管理權限：僅 admin
  assert.equal(canManageSystem(admin), true);
  assert.equal(canManageSystem(principal), false);
  assert.equal(canManageSystem(directorAcad), false);
  assert.equal(canManageSystem(chiefDual), false);
  assert.equal(canManageSystem(teacherKinder), false);

  // 總覽權限：admin / principal / director
  assert.equal(canViewSchoolOverview(admin), true);
  assert.equal(canViewSchoolOverview(principal), true);
  assert.equal(canViewSchoolOverview(directorAcad), true);
  assert.equal(canViewSchoolOverview(chiefDual), false);
  assert.equal(canViewSchoolOverview(teacherKinder), false);

  // 教務主任：僅教務處全體組別可見／可編／可核閱，他處室一律 false
  assert.equal(canViewUnit(directorAcad, unitTeaching), true);
  assert.equal(canEditUnit(directorAcad, unitReg), true);
  assert.equal(canReviewUnit(directorAcad, unitReg), true);
  assert.equal(canViewUnit(directorAcad, unitStud), false);
  assert.equal(canEditUnit(directorAcad, unitStud), false);
  assert.equal(canReviewUnit(directorAcad, unitStud), false);
  assert.equal(canViewUnit(directorAcad, unitCounsGuidance), false);
  assert.equal(canViewUnit(directorAcad, unitKinderClass), false);

  // 雙重身份組長（教務處教學組＋輔導處/室輔導組）：僅該兩組可見可編，不可核閱，且不可看同處室其他組
  assert.equal(canViewUnit(chiefDual, unitTeaching), true);
  assert.equal(canEditUnit(chiefDual, unitTeaching), true);
  assert.equal(canViewUnit(chiefDual, unitCounsGuidance), true);
  assert.equal(canEditUnit(chiefDual, unitCounsGuidance), true);
  assert.equal(canReviewUnit(chiefDual, unitTeaching), false);
  assert.equal(canViewUnit(chiefDual, unitReg), false);
  assert.equal(canEditUnit(chiefDual, unitReg), false);
  assert.equal(canViewUnit(chiefDual, unitCounsSpecial), false);
  assert.equal(canViewUnit(chiefDual, unitStud), false);
  assert.equal(canViewUnit(chiefDual, unitKinderClass), false);

  assert.deepEqual(
    getVisibleUnits(chiefDual, units).map((u) => u.id).sort(),
    ['unit-acad-teaching', 'unit-couns-guidance']
  );
  assert.deepEqual(
    getVisibleDepartments(chiefDual, departments, units).map((d) => d.id).sort(),
    ['dept-academic', 'dept-counseling']
  );

  // 交接人員授權：若 teacherKinder 被指定為註冊組接任人，可查看編輯該組但仍不可核閱
  const unitRegWithIncoming = {
    ...unitReg,
    meta: { ...unitReg.meta, incomingUserId: teacherKinder.id }
  };
  assert.equal(canViewUnit(teacherKinder, unitReg), false);
  assert.equal(canViewUnit(teacherKinder, unitRegWithIncoming), true);
  assert.equal(canEditUnit(teacherKinder, unitRegWithIncoming), true);
  assert.equal(canReviewUnit(teacherKinder, unitRegWithIncoming), false);

  // 停用帳號即使為 admin 一律零權限
  const disabledAdmin = { ...admin, active: false };
  assert.equal(hasRole(disabledAdmin, ROLES.ADMIN), false);
  assert.equal(canManageSystem(disabledAdmin), false);
  assert.equal(canViewUnit(disabledAdmin, unitTeaching), false);
  assert.equal(canEditUnit(disabledAdmin, unitTeaching), false);
  assert.equal(canReviewUnit(disabledAdmin, unitTeaching), false);
  assert.deepEqual(getVisibleUnits(disabledAdmin, units), []);
  assert.deepEqual(getVisibleDepartments(disabledAdmin, departments, units), []);

  // sanitizeUser 絕不洩漏 passwordHash
  const safe = sanitizeUser(admin);
  assert.equal(safe.passwordHash, undefined);
  assert.equal(safe.username, 'admin');
});

// ============================================================
// 4. 資料庫管理與持久層 (server/db.mjs)
// ============================================================
test('db: 認證、改密碼、最後一位系統管理者保護與檔案原子持久化', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-handover-db-'));
  const dbFile = path.join(tmpDir, 'school-db.json');

  try {
    const db = createDatabase(dbFile);
    assert.ok(fs.existsSync(dbFile), '初始化時應自動建立資料庫檔案');

    // listUsers 不可含 passwordHash
    for (const u of db.listUsers()) {
      assert.equal(u.passwordHash, undefined);
    }

    // 登入測試
    const loginOk = db.authenticate('admin', 'admin123');
    assert.equal(loginOk.ok, true);
    assert.equal(loginOk.user.passwordHash, undefined);
    assert.equal(db.authenticate('admin', 'wrong').ok, false);

    // 自行改密碼
    assert.equal(db.changeOwnPassword(loginOk.user.id, 'wrongOld', 'newpass123').ok, false);
    assert.equal(db.changeOwnPassword(loginOk.user.id, 'admin123', '123').ok, false);
    assert.equal(db.changeOwnPassword(loginOk.user.id, 'admin123', 'newAdmin456').ok, true);
    assert.equal(db.authenticate('admin', 'admin123').ok, false);
    assert.equal(db.authenticate('admin', 'newAdmin456').ok, true);

    // 保護最後一位活躍系統管理者：不可停用，也不可移除 admin 身份
    const stopLastAdmin = db.updateUser(loginOk.user.id, { active: false });
    assert.equal(stopLastAdmin.ok, false);
    const demoteLastAdmin = db.updateUser(loginOk.user.id, {
      identities: [{ role: 'principal', departmentId: null, unitId: null }]
    });
    assert.equal(demoteLastAdmin.ok, false);

    // 新增第二位系統管理者後，才允許調整第一位
    const secondAdmin = db.createUser({
      username: 'admin2',
      displayName: '第二管理者',
      password: 'password123',
      identities: [{ role: 'admin', departmentId: null, unitId: null }],
      active: true
    });
    assert.equal(secondAdmin.ok, true);
    assert.equal(db.updateUser(loginOk.user.id, { active: false }).ok, true);
    assert.equal(db.authenticate('admin', 'newAdmin456').ok, false, '停用帳號不可登入');

    // 重新從磁碟載入，驗證原子持久化成功
    const reloaded = createDatabase(dbFile);
    assert.equal(reloaded.authenticate('admin2', 'password123').ok, true);
    assert.equal(reloaded.authenticate('admin', 'newAdmin456').ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('db: 處組 CRUD、交接業務操作、核閱隔離、備份與畸形匯入防呆', () => {
  const db = createDatabase(':memory:');

  // 更新學校資訊
  const schoolRes = db.updateSchoolInfo({ name: '仁愛國民小學暨附幼', academicYear: '116學年度' });
  assert.equal(schoolRes.ok, true);
  assert.equal(db.getSchoolInfo().name, '仁愛國民小學暨附幼');

  // 新增組別（套用輔導處/室預設建議）
  const createdUnit = db.createUnit({
    departmentId: 'dept-counseling',
    name: '專輔專案組',
    description: '三級輔導追蹤業務',
    usePreset: true
  });
  assert.equal(createdUnit.ok, true);
  assert.ok(createdUnit.unit.tasks.length >= 4);

  const uid = createdUnit.unit.id;

  // updateUnitMeta 不得覆寫 review* 欄位，且自動帶入交接人員姓名
  const kinderTeacher = db.listUsers().find((u) => u.username === 'teacher_kinder');
  const metaRes = db.updateUnitMeta(uid, {
    notes: '優先交接高關懷名單',
    incomingUserId: kinderTeacher.id,
    reviewStatus: 'reviewed', // 惡意嘗試繞過核閱權限
    reviewedBy: '駭客'
  });
  assert.equal(metaRes.ok, true);
  assert.equal(metaRes.unit.meta.incomingUserId, kinderTeacher.id);
  assert.equal(metaRes.unit.meta.incomingPerson, kinderTeacher.displayName);
  assert.equal(metaRes.unit.meta.reviewStatus, 'pending', 'updateUnitMeta 絕不可覆寫 reviewStatus');
  assert.equal(metaRes.unit.meta.reviewedBy, '');

  // 透過專用 updateUnitReview 才可更新核閱狀態
  const reviewRes = db.updateUnitReview(uid, {
    reviewStatus: 'reviewed',
    reviewNote: '清冊完整，准予核備',
    reviewedBy: '林校長'
  });
  assert.equal(reviewRes.ok, true);
  assert.equal(reviewRes.unit.meta.reviewStatus, 'reviewed');
  assert.equal(reviewRes.unit.meta.reviewedBy, '林校長');
  assert.ok(reviewRes.unit.meta.reviewedAt.length > 0);

  // Tasks / Calendar / Assets / Contacts CRUD 與進度統計
  const addedTask = db.addTask(uid, { title: '新增測試交接項', priority: 'high', category: '特殊提醒' });
  assert.equal(addedTask.ok, true);
  const newTaskId = addedTask.unit.tasks[addedTask.unit.tasks.length - 1].id;
  const cycled1 = db.cycleTaskStatus(uid, newTaskId);
  assert.equal(cycled1.unit.tasks.find((t) => t.id === newTaskId).status, 'doing');
  const cycled2 = db.cycleTaskStatus(uid, newTaskId);
  assert.equal(cycled2.unit.tasks.find((t) => t.id === newTaskId).status, 'done');

  const stats = db.computeUnitStats(cycled2.unit);
  assert.equal(stats.done, 1);
  assert.ok(stats.progressPercent > 0);

  // 刪除組別保護：若為某使用者唯一身份應拒絕刪除；若為雙重身份之一則自動清理該副身份
  const soleUserRes = db.createUser({
    username: 'sole_user',
    displayName: '單一組長',
    password: 'password123',
    identities: [{ role: 'section_chief', departmentId: 'dept-counseling', unitId: uid }]
  });
  assert.equal(soleUserRes.ok, true);
  assert.equal(db.deleteUnit(uid).ok, false, '尚有帳號以該組別為唯一身份時不可刪除');

  // 升級為雙重身份後，即可安全刪除組別並自動清理該副身份
  assert.equal(
    db.updateUser(soleUserRes.user.id, {
      identities: [
        { role: 'section_chief', departmentId: 'dept-counseling', unitId: uid },
        { role: 'director', departmentId: 'dept-counseling', unitId: null }
      ]
    }).ok,
    true
  );
  assert.equal(db.deleteUnit(uid).ok, true);
  const updatedSole = db.findUserById(soleUserRes.user.id);
  assert.equal(updatedSole.identities.length, 1);
  assert.equal(updatedSole.identities[0].role, 'director');

  // 匯出全校備份不可含 passwordHash
  const backupJson = db.exportSchoolBackup();
  assert.doesNotMatch(backupJson, /passwordHash/);

  // 單組匯入相容 v1 JSON，並對畸形物件欄位與重複 ID 防呆
  const v1Payload = JSON.stringify({
    schemaVersion: 1,
    meta: {
      roleName: '教務處教學組',
      notes: { toString: null, valueOf: null }
    },
    tasks: [
      { id: 'dup', title: '匯入任務一', category: '系統帳號', priority: 'high', status: 'done' },
      { id: 'dup', title: '匯入任務二', detail: { toString: null, valueOf: null } },
      { id: 'bad', title: { toString: null, valueOf: null } }
    ],
    calendar: [
      { id: 'c1', month: 2, title: '開學日' },
      { id: 'c1', month: 8, title: '暑假備課' }
    ],
    assets: [{ id: 'a1', type: '物品', name: '備用鑰匙', checked: true }],
    contacts: [{ id: 'ct1', name: '書商業務', phone: '0900-000-000' }]
  });
  const importRes = db.importUnitData('unit-acad-teaching', v1Payload);
  assert.equal(importRes.ok, true);
  assert.equal(importRes.unit.meta.notes, '');
  assert.equal(importRes.unit.tasks.length, 2);
  assert.equal(new Set(importRes.unit.tasks.map((t) => t.id)).size, 2);
  assert.deepEqual(
    importRes.unit.calendar.map((c) => c.month),
    [8, 2]
  );
  assert.equal(new Set(importRes.unit.calendar.map((c) => c.id)).size, 2);
});

test('db: 補充驗證 updateTask/deleteTask、行事曆/物品/聯絡人 CRUD、applyPreset、轉移處室與 resetUserPassword', () => {
  const db = createDatabase(':memory:');
  const uid = 'unit-acad-curriculum';

  // 清空組別內容並重新套用處室建議
  const cleared = db.applyPresetToUnit(uid, 'empty');
  assert.equal(cleared.ok, true);
  assert.equal(cleared.unit.tasks.length, 0);

  const applied = db.applyPresetToUnit(uid, 'dept-academic');
  assert.equal(applied.ok, true);
  assert.ok(applied.unit.tasks.length >= 5);

  // updateTask / deleteTask
  const firstTaskId = applied.unit.tasks[0].id;
  const updatedTask = db.updateTask(uid, firstTaskId, { title: '已更新標題', priority: 'low' });
  assert.equal(updatedTask.ok, true);
  assert.equal(updatedTask.unit.tasks[0].title, '已更新標題');
  assert.equal(updatedTask.unit.tasks[0].priority, 'low');

  const afterDelTask = db.deleteTask(uid, firstTaskId);
  assert.equal(afterDelTask.ok, true);
  assert.equal(afterDelTask.unit.tasks.length, applied.unit.tasks.length - 1);

  // Calendar / Asset / Contact 增刪與切換
  const calAdded = db.addCalendarItem(uid, { month: 3, title: '新生報到', note: '確認戶籍名冊' });
  assert.equal(calAdded.ok, true);
  const newCal = calAdded.unit.calendar.find((c) => c.title === '新生報到');
  assert.ok(newCal);
  assert.equal(db.deleteCalendarItem(uid, newCal.id).ok, true);

  const assetAdded = db.addAsset(uid, { type: '物品', name: '學籍專用印章', accessOrPlace: '保險箱' });
  assert.equal(assetAdded.ok, true);
  const newAsset = assetAdded.unit.assets.find((a) => a.name === '學籍專用印章');
  const toggled = db.toggleAssetChecked(uid, newAsset.id);
  assert.equal(toggled.unit.assets.find((a) => a.id === newAsset.id).checked, true);
  assert.equal(db.deleteAsset(uid, newAsset.id).ok, true);

  const contactAdded = db.addContact(uid, { name: '教育局註冊承辦', org: '教育局', phone: '02-0000' });
  assert.equal(contactAdded.ok, true);
  const newContact = contactAdded.unit.contacts.find((c) => c.name === '教育局註冊承辦');
  assert.equal(db.deleteContact(uid, newContact.id).ok, true);

  // updateUnitDefinition 轉移處室時應同步更新綁定使用者的 departmentId
  const customUnit = db.createUnit({ departmentId: 'dept-general', name: '專案組', usePreset: false }).unit;
  const customUser = db.createUser({
    username: 'proj_chief',
    displayName: '專案組長',
    password: 'password123',
    identities: [{ role: 'section_chief', departmentId: 'dept-general', unitId: customUnit.id }]
  }).user;
  const moved = db.updateUnitDefinition(customUnit.id, { name: '輔導專案組', departmentId: 'dept-counseling' });
  assert.equal(moved.ok, true);
  assert.equal(moved.unit.departmentId, 'dept-counseling');
  assert.equal(db.findUserById(customUser.id).identities[0].departmentId, 'dept-counseling');

  // resetUserPassword
  assert.equal(db.resetUserPassword(customUser.id, '123').ok, false);
  assert.equal(db.resetUserPassword(customUser.id, 'resetPass789').ok, true);
  assert.equal(db.authenticate('proj_chief', 'password123').ok, false);
  assert.equal(db.authenticate('proj_chief', 'resetPass789').ok, true);
});

// ============================================================
// 5. v2.0 安全審查回歸測試（H-2、M-2、M-5、L-2、L-3）
// ============================================================
test('[H-2 回歸] loadOrInit 遇到損毀資料庫檔不可靜默覆寫，應先建立 .corrupt.*.bak 備份', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-corrupt-db-'));
  const dbFile = path.join(tmpDir, 'school-db.json');
  const corruptContent = '{ this is broken json !!!';
  fs.writeFileSync(dbFile, corruptContent, 'utf8');

  const origError = console.error;
  const errorLogs = [];
  console.error = (...args) => errorLogs.push(args.join(' '));

  try {
    const db = createDatabase(dbFile);
    assert.ok(db.listDepartments().length === 7, '應安全重建初始資料庫');

    const files = fs.readdirSync(tmpDir);
    const backupFile = files.find((f) => /^school-db\.json\.corrupt\.\d+\.bak$/.test(f));
    assert.ok(backupFile, `應保留損毀原檔備份，實際檔案列表：${files.join(', ')}`);
    assert.equal(fs.readFileSync(path.join(tmpDir, backupFile), 'utf8'), corruptContent);
    assert.ok(errorLogs.length >= 1, '應輸出明確錯誤訊息提示管理員');
  } finally {
    console.error = origError;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[M-2 回歸] restoreSchoolBackup 應安全還原學校架構與組別，保留現有使用者與密碼雜湊並防畸形資料', () => {
  const db = createDatabase(':memory:');

  // 模擬系統管理者修改密碼後，進行備份並還原
  const adminUser = db.listUsers().find((u) => u.username === 'admin');
  assert.equal(db.changeOwnPassword(adminUser.id, 'admin123', 'customAdmin999').ok, true);

  // 畸形輸入皆回傳失敗且不破壞現有資料
  assert.equal(db.restoreSchoolBackup('').ok, false);
  assert.equal(db.restoreSchoolBackup('{ bad json').ok, false);
  assert.equal(db.restoreSchoolBackup(JSON.stringify({ schemaVersion: 99, school: { name: 'X' }, departments: [], units: [] })).ok, false);
  assert.equal(db.restoreSchoolBackup(JSON.stringify({ schemaVersion: 2, school: { name: { toString: null, valueOf: null } }, departments: [], units: [] })).ok, false);

  // 構造一份合法且含重複 ID 與惡意物件欄位的備份還原
  const backupObj = JSON.parse(db.exportSchoolBackup());
  backupObj.school.name = '還原成功國民小學';
  backupObj.school.academicYear = '117學年度';
  // 移除附設幼兒園與其組別，驗證原 teacher_kinder 懸掛身份會被安全清理
  backupObj.departments = backupObj.departments.filter((d) => d.id !== 'dept-kindergarten');
  backupObj.units = backupObj.units.filter((u) => u.departmentId !== 'dept-kindergarten');
  // 注入重複 task id 與畸形欄位
  backupObj.units[0].tasks.push({ id: backupObj.units[0].tasks[0].id, title: '重複ID測試任務', detail: { toString: null, valueOf: null } });

  const restoreRes = db.restoreSchoolBackup(JSON.stringify(backupObj));
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.school.name, '還原成功國民小學');
  assert.equal(restoreRes.departmentCount, 6);
  assert.equal(restoreRes.unitCount, backupObj.units.length);

  // 驗證既有使用者與修改後的密碼完整保留（不被備份覆蓋）
  assert.equal(db.authenticate('admin', 'customAdmin999').ok, true);

  // 驗證重複 ID 已自動去重
  const restoredFirstUnit = db.getUnitById(backupObj.units[0].id);
  assert.equal(
    new Set(restoredFirstUnit.tasks.map((t) => t.id)).size,
    restoredFirstUnit.tasks.length
  );

  // 驗證指向已不存在組別的使用者懸掛參考已安全清理
  const kinderAfter = db.findUserById('user-teacher-kinder');
  assert.equal(kinderAfter.identities.length, 0);
  assert.equal(kinderAfter.active, false);
});

test('[M-5 回歸] updateUnitMeta 不可新指派停用帳號；applyPresetToUnit 不可因無效處室靜默清空組別', () => {
  const db = createDatabase(':memory:');
  const uid = 'unit-acad-teaching';

  // 先停用 teacher_kinder
  const kinder = db.listUsers().find((u) => u.username === 'teacher_kinder');
  assert.equal(db.updateUser(kinder.id, { active: false }).ok, true);

  // 不可指定已停用帳號為移交人或接任人
  const setOut = db.updateUnitMeta(uid, { outgoingUserId: kinder.id });
  assert.equal(setOut.ok, false);
  assert.match(setOut.error, /停用/);

  const setIn = db.updateUnitMeta(uid, { incomingUserId: kinder.id });
  assert.equal(setIn.ok, false);
  assert.match(setIn.error, /停用/);

  // applyPresetToUnit 傳入無效處室代號應拒絕，且保留原本任務不清空
  const beforeCount = db.getUnitById(uid).tasks.length;
  assert.ok(beforeCount > 0);
  const badPreset = db.applyPresetToUnit(uid, 'dept-not-exist');
  assert.equal(badPreset.ok, false);
  assert.equal(db.getUnitById(uid).tasks.length, beforeCount);
});

test('[L-2 / L-3 回歸] importUnitData 驗證 schemaVersion 與上限；Session 清理與 Cookie Secure 支援', async () => {
  const db = createDatabase(':memory:');
  const uid = 'unit-acad-teaching';

  // 不相容 schemaVersion 拒絕匯入
  const badVer = db.importUnitData(
    uid,
    JSON.stringify({ schemaVersion: 99, meta: {}, tasks: [] })
  );
  assert.equal(badVer.ok, false);

  // 超過 600 筆交接項目應正常匯入（每一個處組的交接項目不限數量）
  const manyTasks = Array.from({ length: 620 }, (_, i) => ({ title: `交接項目 ${i + 1}` }));
  const unlimitedImport = db.importUnitData(
    uid,
    JSON.stringify({ schemaVersion: 1, meta: {}, tasks: manyTasks })
  );
  assert.equal(unlimitedImport.ok, true);
  assert.equal(unlimitedImport.unit.tasks.length, 620);

  // buildSessionCookie 支援 secure 選項與環境變數
  const secureCookie = buildSessionCookie('tokABC', { secure: true });
  assert.match(secureCookie, /;\s*Secure/);
  const nonSecureCookie = buildSessionCookie('tokABC', { secure: false });
  assert.doesNotMatch(nonSecureCookie, /;\s*Secure/);

  // Session Store 過期自動清理不堆積
  const store = createSessionStore({ ttlMs: 30 });
  const expired = store.create('u-old');
  await new Promise((r) => setTimeout(r, 50));
  const fresh = store.create('u-new');
  assert.equal(store.get(expired.token), null);
  assert.equal(store.get(fresh.token)?.userId, 'u-new');
});

/**
 * 校園交接通 v2.0 — 零依賴 JSON 檔案資料庫管理層
 * 支援檔案模式（同目錄暫存檔 + renameSync 原子存檔）與 ':memory:' 記憶體模式。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  hashPassword,
  verifyPassword,
  validatePasswordStrength
} from './auth.mjs';
import {
  ROLES,
  validateIdentities,
  sanitizeUser
} from './rbac.mjs';
import {
  createInitialDatabase,
  getPresetContentForDepartment
} from './seed.mjs';

const VALID_CATEGORIES = ['系統帳號', '實體物品', '文件檔案', '例行業務', '特殊提醒'];
const VALID_STATUSES = ['todo', 'doing', 'done'];
const VALID_PRIORITIES = ['high', 'normal', 'low'];
const VALID_ASSET_TYPES = ['系統', '物品'];
const VALID_REVIEW_STATUSES = ['pending', 'reviewed', 'needs_revision'];
const NEXT_STATUS_MAP = { todo: 'doing', doing: 'done', done: 'todo' };
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{2,32}$/;
const STORED_NAME_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

let idSeq = 0;
function generateId(prefix = 'item') {
  idSeq += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${Date.now().toString(36)}_${idSeq}_${rand}`;
}

function nowIso() {
  return new Date().toISOString();
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 僅允許原始型別轉字串，防止 {"toString": null, "valueOf": null} 導致 TypeError 或 "[object Object]"
 */
function toSafeString(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function lookupOwn(map, key, fallback) {
  if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key)) {
    return map[key];
  }
  return fallback;
}

function sortCalendarByAcademicYear(calendar) {
  if (!Array.isArray(calendar)) return [];
  const weight = (month) => {
    const m = parseInt(month, 10);
    if (Number.isNaN(m) || m < 1 || m > 12) return 99;
    return m >= 8 ? m - 8 : m + 4;
  };
  return calendar.slice().sort((a, b) => weight(a && a.month) - weight(b && b.month));
}

function dedupeIds(items, prefix) {
  const seen = new Set();
  return items.map((item) => {
    let id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) {
      id = generateId(prefix);
    }
    seen.add(id);
    return { ...item, id };
  });
}

function normalizeTask(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('task'),
    title: toSafeString(src.title).trim(),
    category: VALID_CATEGORIES.includes(src.category) ? src.category : '例行業務',
    priority: VALID_PRIORITIES.includes(src.priority) ? src.priority : 'normal',
    status: VALID_STATUSES.includes(src.status) ? src.status : 'todo',
    location: toSafeString(src.location).trim(),
    detail: toSafeString(src.detail).trim()
  };
}

function normalizeCalendarItem(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const parsedMonth = parseInt(src.month, 10);
  const month = !Number.isNaN(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : 8;
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('cal'),
    month,
    title: toSafeString(src.title).trim(),
    note: toSafeString(src.note).trim()
  };
}

function normalizeAsset(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('asset'),
    type: VALID_ASSET_TYPES.includes(src.type) ? src.type : '物品',
    name: toSafeString(src.name).trim(),
    accessOrPlace: toSafeString(src.accessOrPlace).trim(),
    handoffNote: toSafeString(src.handoffNote).trim(),
    checked: Boolean(src.checked)
  };
}

function normalizeContact(raw) {
  const src = isPlainObject(raw) ? raw : {};
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('contact'),
    name: toSafeString(src.name).trim(),
    org: toSafeString(src.org).trim(),
    phone: toSafeString(src.phone).trim(),
    note: toSafeString(src.note).trim()
  };
}

function normalizeAttachment(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawStored = toSafeString(src.storedName).trim();
  const safeStoredName =
    STORED_NAME_PATTERN.test(rawStored) && !rawStored.includes('..') ? rawStored : '';
  const rawSize = src.size !== undefined ? src.size : src.sizeBytes;
  const parsedSize = Number(rawSize);
  const rawCount = src.generatedCount !== undefined ? src.generatedCount : src.extractedCount;
  const parsedCount = parseInt(rawCount, 10);
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : generateId('att'),
    originalName: toSafeString(src.originalName).trim(),
    storedName: safeStoredName,
    mimeType: toSafeString(src.mimeType).trim() || 'application/octet-stream',
    fileTypeLabel: toSafeString(src.fileTypeLabel).trim(),
    size: Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.floor(parsedSize) : 0,
    ext: toSafeString(src.ext).trim().toLowerCase(),
    parserType: toSafeString(src.parserType).trim() || 'binary_fallback',
    generatedCount: !Number.isNaN(parsedCount) && parsedCount >= 0 ? parsedCount : 0,
    uploadedBy: toSafeString(src.uploadedBy).trim(),
    uploadedAt:
      typeof src.uploadedAt === 'string' && !Number.isNaN(Date.parse(src.uploadedAt))
        ? src.uploadedAt
        : nowIso()
  };
}

function ensureUnitsAttachments(units) {
  if (!Array.isArray(units)) return;
  for (const u of units) {
    if (u && typeof u === 'object' && !Array.isArray(u.attachments)) {
      u.attachments = [];
    }
  }
}

/**
 * 計算單一組別進度統計
 */
export function computeUnitStats(unit) {
  const tasks = isPlainObject(unit) && Array.isArray(unit.tasks) ? unit.tasks : [];
  const assets = isPlainObject(unit) && Array.isArray(unit.assets) ? unit.assets : [];

  const total = tasks.length;
  let todo = 0;
  let doing = 0;
  let done = 0;
  let highPending = 0;

  for (const t of tasks) {
    if (!t) continue;
    if (t.status === 'done') done += 1;
    else if (t.status === 'doing') doing += 1;
    else todo += 1;
    if (t.priority === 'high' && t.status !== 'done') highPending += 1;
  }

  const assetsTotal = assets.length;
  let assetsChecked = 0;
  for (const a of assets) {
    if (a && a.checked) assetsChecked += 1;
  }

  const progressPercent = total === 0 ? 0 : Math.round((done / total) * 100);

  return {
    total,
    todo,
    doing,
    done,
    highPending,
    progressPercent,
    assetsTotal,
    assetsChecked
  };
}

/**
 * 建立資料庫實例（支援 ':memory:' 或本機 JSON 檔案路徑）
 * @param {string} [dbPath=':memory:']
 */
export function createDatabase(dbPath = ':memory:', options = {}) {
  const isMemory = !dbPath || dbPath === ':memory:';
  const onSave = options && typeof options.onSave === 'function' ? options.onSave : null;
  let data;

  function save() {
    if (isMemory) {
      return true;
    }
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${dbPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    const serialized = JSON.stringify(data, null, 2);
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, dbPath);
      if (onSave) {
        onSave(serialized);
      }
      return true;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // 忽略清理暫存檔失敗
      }
      throw err;
    }
  }

  function loadOrInit() {
    if (!isMemory && fs.existsSync(dbPath)) {
      let loadReason = '';
      try {
        const raw = fs.readFileSync(dbPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (
          isPlainObject(parsed) &&
          parsed.schemaVersion === 2 &&
          isPlainObject(parsed.school) &&
          Array.isArray(parsed.departments) &&
          Array.isArray(parsed.units) &&
          Array.isArray(parsed.users)
        ) {
          ensureUnitsAttachments(parsed.units);
          data = parsed;
          return;
        }
        loadReason = '資料庫檔案結構驗證失敗';
      } catch (err) {
        loadReason = err && err.message ? err.message : 'JSON 解析失敗';
      }

      // 保護既有正式資料：損毀時先完整備份，備份失敗則拋出例外拒絕啟動
      const backupPath = `${dbPath}.corrupt.${Date.now()}.bak`;
      try {
        fs.copyFileSync(dbPath, backupPath);
      } catch (backupErr) {
        throw new Error(
          `資料庫檔案 ${dbPath} 損毀（${loadReason}），且備份原檔失敗，為避免資料遺失已停止啟動：${backupErr.message}`
        );
      }
      console.error(
        `[校園交接通] 偵測到資料庫檔案損毀（${loadReason}），已先將原檔備份至 ${backupPath}，並重建初始資料庫。`
      );
    }
    data = createInitialDatabase(hashPassword);
    ensureUnitsAttachments(data.units);
    save();
  }

  loadOrInit();

  function getUnitRef(unitId) {
    if (typeof unitId !== 'string' || !unitId) return null;
    return data.units.find((u) => u.id === unitId) || null;
  }

  function getUserRef(userId) {
    if (typeof userId !== 'string' || !userId) return null;
    return data.users.find((u) => u.id === userId) || null;
  }

  function countActiveAdmins(usersList) {
    return usersList.filter(
      (u) =>
        u &&
        u.active === true &&
        Array.isArray(u.identities) &&
        u.identities.some((ident) => ident && ident.role === ROLES.ADMIN)
    ).length;
  }

  // ---- 基本查詢 ----

  function getSnapshot() {
    return deepClone(data);
  }

  function getSchoolInfo() {
    return { ...data.school };
  }

  function updateSchoolInfo(patch) {
    if (!isPlainObject(patch)) {
      return { ok: false, error: '學校資料格式不正確。' };
    }
    const nextName = patch.name !== undefined ? toSafeString(patch.name).trim() : data.school.name;
    const nextYear =
      patch.academicYear !== undefined
        ? toSafeString(patch.academicYear).trim()
        : data.school.academicYear;
    if (!nextName) {
      return { ok: false, error: '學校名稱不可為空白。' };
    }
    data.school = {
      name: nextName,
      academicYear: nextYear || data.school.academicYear,
      updatedAt: nowIso()
    };
    save();
    return { ok: true, school: { ...data.school } };
  }

  function listDepartments() {
    return data.departments
      .slice()
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map((d) => ({ ...d }));
  }

  function listUnits() {
    return deepClone(data.units);
  }

  function getUnitById(unitId) {
    const unit = getUnitRef(unitId);
    return unit ? deepClone(unit) : null;
  }

  function listUsers() {
    return data.users.map((u) => sanitizeUser(u));
  }

  function findUserByUsername(username) {
    const normalized = toSafeString(username).trim().toLowerCase();
    if (!normalized) return null;
    const found = data.users.find((u) => toSafeString(u.username).trim().toLowerCase() === normalized);
    return found ? deepClone(found) : null;
  }

  function findUserById(userId) {
    const found = getUserRef(userId);
    return found ? sanitizeUser(found) : null;
  }

  function getUserPublicList() {
    return data.users.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      active: Boolean(u.active),
      identities: Array.isArray(u.identities)
        ? u.identities.map((i) => ({
            role: i.role,
            departmentId: i.departmentId || null,
            unitId: i.unitId || null
          }))
        : []
    }));
  }

  // ---- 認證與改密碼 ----

  function authenticate(username, password) {
    const rawUser = findUserByUsername(username);
    if (!rawUser) {
      return { ok: false, error: '帳號或密碼錯誤，請重新輸入。' };
    }
    if (rawUser.active === false) {
      return { ok: false, error: '此帳號目前已停用，請聯繫系統管理者。' };
    }
    if (!verifyPassword(password, rawUser.passwordHash)) {
      return { ok: false, error: '帳號或密碼錯誤，請重新輸入。' };
    }
    return { ok: true, user: sanitizeUser(rawUser) };
  }

  function changeOwnPassword(userId, oldPassword, newPassword) {
    const target = getUserRef(userId);
    if (!target || target.active === false) {
      return { ok: false, error: '找不到啟用中的帳號。' };
    }
    if (!verifyPassword(oldPassword, target.passwordHash)) {
      return { ok: false, error: '目前密碼不正確，請重新輸入。' };
    }
    const strength = validatePasswordStrength(newPassword);
    if (!strength.ok) {
      return strength;
    }
    target.passwordHash = hashPassword(newPassword);
    target.updatedAt = nowIso();
    save();
    return { ok: true };
  }

  // ---- 組別業務操作 ----

  function updateUnitMeta(unitId, patch) {
    const unit = getUnitRef(unitId);
    if (!unit) {
      return { ok: false, error: '找不到指定的組別。' };
    }
    if (!isPlainObject(patch)) {
      return { ok: false, error: '基本資料格式不正確。' };
    }

    const nextMeta = { ...unit.meta };

    if (patch.roleName !== undefined) {
      nextMeta.roleName = toSafeString(patch.roleName).trim();
    }
    if (patch.handoverDate !== undefined) {
      nextMeta.handoverDate = toSafeString(patch.handoverDate).trim();
    }
    if (patch.notes !== undefined) {
      nextMeta.notes = toSafeString(patch.notes);
    }

    // 先處理手動填寫的姓名
    if (patch.outgoingPerson !== undefined) {
      nextMeta.outgoingPerson = toSafeString(patch.outgoingPerson).trim();
    }
    if (patch.incomingPerson !== undefined) {
      nextMeta.incomingPerson = toSafeString(patch.incomingPerson).trim();
    }

    // 處理指定的移交人／接任人帳號（若指定帳號則同步姓名；若清空則設為 null）
    if (patch.outgoingUserId !== undefined) {
      const uid = toSafeString(patch.outgoingUserId).trim();
      if (!uid) {
        nextMeta.outgoingUserId = null;
      } else {
        const refUser = getUserRef(uid);
        if (!refUser) {
          return { ok: false, error: '指定的移交人帳號不存在。' };
        }
        if (uid !== unit.meta.outgoingUserId && refUser.active === false) {
          return { ok: false, error: '無法指定已停用的帳號為交接人員。' };
        }
        nextMeta.outgoingUserId = refUser.id;
        if (patch.outgoingPerson === undefined) {
          nextMeta.outgoingPerson = refUser.displayName;
        }
      }
    }

    if (patch.incomingUserId !== undefined) {
      const uid = toSafeString(patch.incomingUserId).trim();
      if (!uid) {
        nextMeta.incomingUserId = null;
      } else {
        const refUser = getUserRef(uid);
        if (!refUser) {
          return { ok: false, error: '指定的接任人帳號不存在。' };
        }
        if (uid !== unit.meta.incomingUserId && refUser.active === false) {
          return { ok: false, error: '無法指定已停用的帳號為交接人員。' };
        }
        nextMeta.incomingUserId = refUser.id;
        if (patch.incomingPerson === undefined) {
          nextMeta.incomingPerson = refUser.displayName;
        }
      }
    }

    // 明確保留原本的核閱欄位（禁止由此方法覆寫 review*）
    nextMeta.reviewStatus = unit.meta.reviewStatus;
    nextMeta.reviewNote = unit.meta.reviewNote;
    nextMeta.reviewedBy = unit.meta.reviewedBy;
    nextMeta.reviewedAt = unit.meta.reviewedAt;

    unit.meta = nextMeta;
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function updateUnitReview(unitId, reviewInput) {
    const unit = getUnitRef(unitId);
    if (!unit) {
      return { ok: false, error: '找不到指定的組別。' };
    }
    if (!isPlainObject(reviewInput)) {
      return { ok: false, error: '核閱資料格式不正確。' };
    }
    const status = toSafeString(reviewInput.reviewStatus).trim();
    if (!VALID_REVIEW_STATUSES.includes(status)) {
      return { ok: false, error: '無效的核閱狀態，僅允許待核閱、已核閱或需補充修正。' };
    }
    const reviewNote =
      reviewInput.reviewNote !== undefined
        ? toSafeString(reviewInput.reviewNote).trim()
        : unit.meta.reviewNote;
    const reviewedBy =
      reviewInput.reviewedBy !== undefined
        ? toSafeString(reviewInput.reviewedBy).trim()
        : unit.meta.reviewedBy;

    unit.meta = {
      ...unit.meta,
      reviewStatus: status,
      reviewNote,
      reviewedBy: status === 'pending' ? '' : reviewedBy,
      reviewedAt: status === 'pending' ? '' : nowIso()
    };
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function addTask(unitId, taskInput) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const item = normalizeTask(taskInput);
    if (!item.title) return { ok: false, error: '交接項目名稱不可為空白。' };
    item.id = generateId('task');
    unit.tasks.push(item);
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  /**
   * 批次新增任意筆數的交接項目（不限數量，單次原子存檔）
   */
  function addTasksBatch(unitId, taskInputs) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    if (!Array.isArray(taskInputs) || taskInputs.length === 0) {
      return { ok: false, error: '批次新增清單不可為空。' };
    }
    const addedTasks = [];
    for (const raw of taskInputs) {
      const item = normalizeTask(raw);
      if (!item.title) continue;
      item.id = generateId('task');
      addedTasks.push(item);
    }
    if (addedTasks.length === 0) {
      return { ok: false, error: '至少需要 1 筆有效的交接項目名稱。' };
    }
    for (const item of addedTasks) {
      unit.tasks.push(item);
    }
    unit.updatedAt = nowIso();
    save();
    return {
      ok: true,
      addedCount: addedTasks.length,
      addedTasks: deepClone(addedTasks),
      unit: deepClone(unit)
    };
  }

  function addAttachment(unitId, meta) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    if (!isPlainObject(meta)) return { ok: false, error: '附件資料格式不正確。' };
    if (!Array.isArray(unit.attachments)) {
      unit.attachments = [];
    }
    const attachment = normalizeAttachment({ ...meta, id: generateId('att'), uploadedAt: nowIso() });
    if (!attachment.originalName || !attachment.storedName) {
      return { ok: false, error: '附件原始檔名與儲存檔名不可為空白。' };
    }
    unit.attachments.push(attachment);
    unit.updatedAt = nowIso();
    save();
    return {
      ok: true,
      attachment: deepClone(attachment),
      unit: deepClone(unit)
    };
  }

  function getAttachment(unitId, attachmentId) {
    const unit = getUnitRef(unitId);
    if (!unit || !Array.isArray(unit.attachments)) return null;
    const found = unit.attachments.find((a) => a && a.id === attachmentId);
    return found ? deepClone(found) : null;
  }

  function deleteAttachment(unitId, attachmentId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    if (!Array.isArray(unit.attachments)) {
      unit.attachments = [];
    }
    const idx = unit.attachments.findIndex((a) => a && a.id === attachmentId);
    if (idx === -1) {
      return { ok: false, error: '找不到指定的附件紀錄。' };
    }
    const [removed] = unit.attachments.splice(idx, 1);
    unit.updatedAt = nowIso();
    save();
    return {
      ok: true,
      removed: deepClone(removed),
      unit: deepClone(unit)
    };
  }

  function updateTask(unitId, taskId, patch) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    if (!isPlainObject(patch)) return { ok: false, error: '更新資料格式不正確。' };
    const idx = unit.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return { ok: false, error: '找不到指定的交接項目。' };

    const existing = unit.tasks[idx];
    const merged = normalizeTask({ ...existing, ...patch, id: existing.id });
    if (!merged.title) merged.title = existing.title;
    unit.tasks[idx] = merged;
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function deleteTask(unitId, taskId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const before = unit.tasks.length;
    unit.tasks = unit.tasks.filter((t) => t.id !== taskId);
    if (unit.tasks.length === before) {
      return { ok: false, error: '找不到指定的交接項目。' };
    }
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function cycleTaskStatus(unitId, taskId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const task = unit.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: '找不到指定的交接項目。' };
    task.status = lookupOwn(NEXT_STATUS_MAP, task.status, 'todo');
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function addCalendarItem(unitId, itemInput) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const item = normalizeCalendarItem(itemInput);
    if (!item.title) return { ok: false, error: '行事曆事項名稱不可為空白。' };
    item.id = generateId('cal');
    unit.calendar = sortCalendarByAcademicYear(unit.calendar.concat([item]));
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function deleteCalendarItem(unitId, itemId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const before = unit.calendar.length;
    unit.calendar = unit.calendar.filter((c) => c.id !== itemId);
    if (unit.calendar.length === before) {
      return { ok: false, error: '找不到指定的行事曆項目。' };
    }
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function addAsset(unitId, assetInput) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const item = normalizeAsset(assetInput);
    if (!item.name) return { ok: false, error: '系統或物品名稱不可為空白。' };
    item.id = generateId('asset');
    unit.assets.push(item);
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function toggleAssetChecked(unitId, assetId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const item = unit.assets.find((a) => a.id === assetId);
    if (!item) return { ok: false, error: '找不到指定的系統或物品項目。' };
    item.checked = !item.checked;
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function deleteAsset(unitId, assetId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const before = unit.assets.length;
    unit.assets = unit.assets.filter((a) => a.id !== assetId);
    if (unit.assets.length === before) {
      return { ok: false, error: '找不到指定的系統或物品項目。' };
    }
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function addContact(unitId, contactInput) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const item = normalizeContact(contactInput);
    if (!item.name) return { ok: false, error: '聯絡窗口姓名或名稱不可為空白。' };
    item.id = generateId('contact');
    unit.contacts.push(item);
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function deleteContact(unitId, contactId) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const before = unit.contacts.length;
    unit.contacts = unit.contacts.filter((c) => c.id !== contactId);
    if (unit.contacts.length === before) {
      return { ok: false, error: '找不到指定的聯絡窗口。' };
    }
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function applyPresetToUnit(unitId, departmentIdOrEmpty) {
    const unit = getUnitRef(unitId);
    if (!unit) return { ok: false, error: '找不到指定的組別。' };
    const key = toSafeString(departmentIdOrEmpty).trim();
    if (!key || key === 'empty') {
      unit.tasks = [];
      unit.calendar = [];
      unit.assets = [];
      unit.contacts = [];
    } else {
      const deptExists = data.departments.some((d) => d.id === key);
      if (!deptExists) {
        return { ok: false, error: '找不到對應的處室建議清單。' };
      }
      const preset = getPresetContentForDepartment(key);
      unit.tasks = preset.tasks;
      unit.calendar = preset.calendar;
      unit.assets = preset.assets;
      unit.contacts = preset.contacts;
    }
    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  // ---- 系統管理者專屬操作 ----

  function createUser(input) {
    if (!isPlainObject(input)) {
      return { ok: false, error: '帳號資料格式不正確。' };
    }
    const username = toSafeString(input.username).trim();
    const displayName = toSafeString(input.displayName).trim();
    const password = input.password;
    const active = input.active !== undefined ? Boolean(input.active) : true;

    if (!USERNAME_PATTERN.test(username)) {
      return {
        ok: false,
        error: '帳號需為 2～32 碼英數字、底線、減號或小數點。'
      };
    }
    if (findUserByUsername(username)) {
      return { ok: false, error: `帳號「${username}」已存在，請更換其他帳號名稱。` };
    }
    if (!displayName) {
      return { ok: false, error: '使用者姓名不可為空白。' };
    }
    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.ok) {
      return pwdCheck;
    }
    const identCheck = validateIdentities(input.identities, data.departments, data.units);
    if (!identCheck.ok) {
      return identCheck;
    }

    const now = nowIso();
    const newUser = {
      id: generateId('user'),
      username,
      displayName,
      passwordHash: hashPassword(password),
      active,
      identities: identCheck.identities,
      createdAt: now,
      updatedAt: now
    };
    data.users.push(newUser);
    save();
    return { ok: true, user: sanitizeUser(newUser) };
  }

  function updateUser(userId, patch) {
    const target = getUserRef(userId);
    if (!target) {
      return { ok: false, error: '找不到指定帳號。' };
    }
    if (!isPlainObject(patch)) {
      return { ok: false, error: '更新帳號資料格式不正確。' };
    }

    const nextDisplayName =
      patch.displayName !== undefined ? toSafeString(patch.displayName).trim() : target.displayName;
    if (!nextDisplayName) {
      return { ok: false, error: '使用者姓名不可為空白。' };
    }

    let nextIdentities = target.identities;
    if (patch.identities !== undefined) {
      const identCheck = validateIdentities(patch.identities, data.departments, data.units);
      if (!identCheck.ok) {
        return identCheck;
      }
      nextIdentities = identCheck.identities;
    }

    const nextActive = patch.active !== undefined ? Boolean(patch.active) : target.active;

    // 強制保護：不可停用或移除最後一位活躍的系統管理者
    const simulatedUsers = data.users.map((u) =>
      u.id === target.id
        ? { ...u, active: nextActive, identities: nextIdentities }
        : u
    );
    if (countActiveAdmins(simulatedUsers) < 1) {
      return {
        ok: false,
        error: '系統至少必須保留一位啟用中的「系統管理者」，無法停用或移除其管理者身份。'
      };
    }

    target.displayName = nextDisplayName;
    target.identities = nextIdentities;
    target.active = nextActive;
    target.updatedAt = nowIso();
    save();
    return { ok: true, user: sanitizeUser(target) };
  }

  function resetUserPassword(userId, newPassword) {
    const target = getUserRef(userId);
    if (!target) {
      return { ok: false, error: '找不到指定帳號。' };
    }
    const pwdCheck = validatePasswordStrength(newPassword);
    if (!pwdCheck.ok) {
      return pwdCheck;
    }
    target.passwordHash = hashPassword(newPassword);
    target.updatedAt = nowIso();
    save();
    return { ok: true };
  }

  function createUnit(input) {
    if (!isPlainObject(input)) {
      return { ok: false, error: '組別資料格式不正確。' };
    }
    const departmentId = toSafeString(input.departmentId).trim();
    const name = toSafeString(input.name).trim();
    const description = toSafeString(input.description).trim();
    const usePreset = Boolean(input.usePreset);

    const dept = data.departments.find((d) => d.id === departmentId);
    if (!dept) {
      return { ok: false, error: '找不到指定的所屬處室。' };
    }
    if (!name) {
      return { ok: false, error: '組別或班級名稱不可為空白。' };
    }

    const preset = usePreset
      ? getPresetContentForDepartment(departmentId)
      : { tasks: [], calendar: [], assets: [], contacts: [] };

    const now = nowIso();
    const newUnit = {
      id: generateId('unit'),
      departmentId,
      name,
      description,
      templateKey: usePreset ? departmentId : null,
      meta: {
        roleName: `${dept.name}－${name}`,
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
      tasks: preset.tasks,
      calendar: preset.calendar,
      assets: preset.assets,
      contacts: preset.contacts,
      attachments: [],
      updatedAt: now
    };
    data.units.push(newUnit);
    save();
    return { ok: true, unit: deepClone(newUnit) };
  }

  function updateUnitDefinition(unitId, patch) {
    const unit = getUnitRef(unitId);
    if (!unit) {
      return { ok: false, error: '找不到指定的組別。' };
    }
    if (!isPlainObject(patch)) {
      return { ok: false, error: '組別設定格式不正確。' };
    }

    const nextName = patch.name !== undefined ? toSafeString(patch.name).trim() : unit.name;
    if (!nextName) {
      return { ok: false, error: '組別或班級名稱不可為空白。' };
    }

    let nextDepartmentId = unit.departmentId;
    if (patch.departmentId !== undefined) {
      const deptId = toSafeString(patch.departmentId).trim();
      const deptExists = data.departments.some((d) => d.id === deptId);
      if (!deptExists) {
        return { ok: false, error: '指定的處室不存在。' };
      }
      nextDepartmentId = deptId;
    }

    const nextDescription =
      patch.description !== undefined ? toSafeString(patch.description).trim() : unit.description;

    unit.name = nextName;
    unit.description = nextDescription;

    if (nextDepartmentId !== unit.departmentId) {
      unit.departmentId = nextDepartmentId;
      // 同步修正使用者身份中對應到本組別的 departmentId，維持關聯一致性
      for (const user of data.users) {
        if (!Array.isArray(user.identities)) continue;
        let touched = false;
        user.identities = user.identities.map((ident) => {
          if (ident && ident.unitId === unit.id) {
            touched = true;
            return { ...ident, departmentId: nextDepartmentId };
          }
          return ident;
        });
        if (touched) {
          user.updatedAt = nowIso();
        }
      }
    }

    unit.updatedAt = nowIso();
    save();
    return { ok: true, unit: deepClone(unit) };
  }

  function deleteUnit(unitId) {
    const unit = getUnitRef(unitId);
    if (!unit) {
      return { ok: false, error: '找不到指定的組別。' };
    }

    // 檢查是否有帳號以本組別作為唯一身份（若刪除會導致該帳號失去所有身份，故拒絕）
    const blockingUsers = data.users.filter((u) => {
      if (!Array.isArray(u.identities)) return false;
      const remaining = u.identities.filter((ident) => !ident || ident.unitId !== unitId);
      return remaining.length === 0;
    });
    if (blockingUsers.length > 0) {
      const names = blockingUsers.map((u) => `${u.displayName}(${u.username})`).join('、');
      return {
        ok: false,
        error: `仍有帳號以本組別作為唯一身份（${names}），請先至「帳號管理」調整其身份後再刪除。`
      };
    }

    // 自動清理雙重身份使用者指向此組別的副身份
    const now = nowIso();
    for (const user of data.users) {
      if (!Array.isArray(user.identities)) continue;
      const before = user.identities.length;
      user.identities = user.identities.filter((ident) => ident && ident.unitId !== unitId);
      if (user.identities.length !== before) {
        user.updatedAt = now;
      }
    }

    data.units = data.units.filter((u) => u.id !== unitId);
    save();
    return { ok: true };
  }

  function exportSchoolBackup() {
    const safePayload = {
      schemaVersion: data.schemaVersion,
      exportedAt: nowIso(),
      school: { ...data.school },
      departments: listDepartments(),
      units: listUnits(),
      users: listUsers() // 透過 sanitizeUser 確保絕不含 passwordHash
    };
    return JSON.stringify(safePayload, null, 2);
  }

  function importUnitData(unitId, jsonString) {
    const unit = getUnitRef(unitId);
    if (!unit) {
      return { ok: false, error: '找不到指定的組別。' };
    }
    if (typeof jsonString !== 'string' || !jsonString.trim()) {
      return { ok: false, error: '檔案內容是空的，請重新選擇有效的交接備份檔（.json）。' };
    }

    let parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch {
      return { ok: false, error: '檔案格式錯誤，這不是有效的 JSON 交接備份檔。' };
    }

    if (!isPlainObject(parsed)) {
      return { ok: false, error: '交接檔結構不正確，無法匯入組別資料。' };
    }

    if (parsed.schemaVersion !== undefined) {
      if (
        typeof parsed.schemaVersion !== 'number' ||
        !Number.isInteger(parsed.schemaVersion) ||
        (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2)
      ) {
        return {
          ok: false,
          error: '這份交接檔的版本格式不相容，僅支援 v1 或 v2 交接備份檔。'
        };
      }
    }

    if (!isPlainObject(parsed.meta) || !Array.isArray(parsed.tasks)) {
      return { ok: false, error: '交接檔缺少必要欄位（基本資料或交接清冊），無法匯入。' };
    }
    if (parsed.calendar !== undefined && !Array.isArray(parsed.calendar)) {
      return { ok: false, error: '交接檔中的「學年行事曆」格式異常，無法匯入。' };
    }
    if (parsed.assets !== undefined && !Array.isArray(parsed.assets)) {
      return { ok: false, error: '交接檔中的「系統與物品清點」格式異常，無法匯入。' };
    }
    if (parsed.contacts !== undefined && !Array.isArray(parsed.contacts)) {
      return { ok: false, error: '交接檔中的「重要聯絡窗口」格式異常，無法匯入。' };
    }

    try {
      const cleanTasks = dedupeIds(
        parsed.tasks.map(normalizeTask).filter((t) => t.title.length > 0),
        'task'
      );
      const cleanCalendar = dedupeIds(
        sortCalendarByAcademicYear(
          (parsed.calendar || []).map(normalizeCalendarItem).filter((c) => c.title.length > 0)
        ),
        'cal'
      );
      const cleanAssets = dedupeIds(
        (parsed.assets || []).map(normalizeAsset).filter((a) => a.name.length > 0),
        'asset'
      );
      const cleanContacts = dedupeIds(
        (parsed.contacts || []).map(normalizeContact).filter((c) => c.name.length > 0),
        'contact'
      );

      // 安全合併基本文字資料，保留原有的核閱紀錄與帳號授權綁定
      const incomingMeta = parsed.meta;
      unit.meta = {
        ...unit.meta,
        roleName:
          incomingMeta.roleName !== undefined
            ? toSafeString(incomingMeta.roleName).trim() || unit.meta.roleName
            : unit.meta.roleName,
        outgoingPerson:
          incomingMeta.outgoingPerson !== undefined
            ? toSafeString(incomingMeta.outgoingPerson).trim()
            : unit.meta.outgoingPerson,
        incomingPerson:
          incomingMeta.incomingPerson !== undefined
            ? toSafeString(incomingMeta.incomingPerson).trim()
            : unit.meta.incomingPerson,
        handoverDate:
          incomingMeta.handoverDate !== undefined
            ? toSafeString(incomingMeta.handoverDate).trim()
            : unit.meta.handoverDate,
        notes:
          incomingMeta.notes !== undefined
            ? toSafeString(incomingMeta.notes)
            : unit.meta.notes
      };

      unit.tasks = cleanTasks;
      unit.calendar = cleanCalendar;
      unit.assets = cleanAssets;
      unit.contacts = cleanContacts;
      unit.updatedAt = nowIso();
      save();
      return { ok: true, unit: deepClone(unit) };
    } catch {
      return { ok: false, error: '交接檔內容格式異常，無法安全還原資料。' };
    }
  }

  /**
   * 安全還原全校備份（還原 school、departments、units，保留既有 users 與密碼雜湊）
   * @param {string|object} jsonStringOrObj
   * @returns {{ ok: true, school: object, departmentCount: number, unitCount: number } | { ok: false, error: string }}
   */
  function restoreSchoolBackup(jsonStringOrObj) {
    let parsed;
    if (typeof jsonStringOrObj === 'string') {
      if (!jsonStringOrObj.trim()) {
        return { ok: false, error: '備份檔案內容為空，無法還原。' };
      }
      try {
        parsed = JSON.parse(jsonStringOrObj);
      } catch {
        return { ok: false, error: '備份檔案格式錯誤，這不是有效的 JSON 備份檔。' };
      }
    } else if (isPlainObject(jsonStringOrObj)) {
      parsed = jsonStringOrObj;
    } else {
      return { ok: false, error: '備份資料格式不正確，無法還原。' };
    }

    if (!isPlainObject(parsed)) {
      return { ok: false, error: '備份檔結構不正確，無法還原全校資料。' };
    }
    if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 2) {
      return { ok: false, error: '備份檔版本不相容，僅支援 v2.0 全校備份檔。' };
    }
    if (!isPlainObject(parsed.school)) {
      return { ok: false, error: '備份檔缺少學校基本資料，無法還原。' };
    }
    if (!Array.isArray(parsed.departments) || parsed.departments.length === 0) {
      return { ok: false, error: '備份檔缺少處室架構（至少須有 1 個處室），無法還原。' };
    }
    if (!Array.isArray(parsed.units)) {
      return { ok: false, error: '備份檔缺少組別資料陣列，無法還原。' };
    }

    try {
      const schoolName = toSafeString(parsed.school.name).trim();
      const academicYear = toSafeString(parsed.school.academicYear).trim() || data.school.academicYear;
      if (!schoolName) {
        return { ok: false, error: '備份檔中的學校名稱無效或為空白，無法還原。' };
      }

      const rawDepts = parsed.departments
        .map((d, idx) => {
          const src = isPlainObject(d) ? d : {};
          const id = toSafeString(src.id).trim() || generateId('dept');
          const name = toSafeString(src.name).trim();
          const code = toSafeString(src.code).trim() || id;
          const icon = toSafeString(src.icon).trim() || '🏫';
          const stage = toSafeString(src.stage).trim() || '國中小';
          const parsedOrder = parseInt(src.order, 10);
          const order = !Number.isNaN(parsedOrder) ? parsedOrder : idx + 1;
          return { id, code, name, icon, stage, order };
        })
        .filter((d) => d.name.length > 0);

      const cleanDepts = dedupeIds(rawDepts, 'dept');
      if (cleanDepts.length === 0) {
        return { ok: false, error: '備份檔中沒有任何有效的處室資料，無法還原。' };
      }

      const validDeptIds = new Set(cleanDepts.map((d) => d.id));
      const existingUserIds = new Set(data.users.map((u) => u.id));
      const now = nowIso();

      const rawUnits = [];
      for (const u of parsed.units) {
        if (!isPlainObject(u)) continue;
        const deptId = toSafeString(u.departmentId).trim();
        const name = toSafeString(u.name).trim();
        if (!validDeptIds.has(deptId) || !name) continue;

        const tasksRaw = Array.isArray(u.tasks) ? u.tasks : [];
        const calRaw = Array.isArray(u.calendar) ? u.calendar : [];
        const assetsRaw = Array.isArray(u.assets) ? u.assets : [];
        const contactsRaw = Array.isArray(u.contacts) ? u.contacts : [];
        const attachmentsRaw = Array.isArray(u.attachments) ? u.attachments : [];

        const m = isPlainObject(u.meta) ? u.meta : {};
        const outUid = toSafeString(m.outgoingUserId).trim();
        const inUid = toSafeString(m.incomingUserId).trim();
        const reviewStatus = VALID_REVIEW_STATUSES.includes(m.reviewStatus) ? m.reviewStatus : 'pending';

        rawUnits.push({
          id: toSafeString(u.id).trim() || generateId('unit'),
          departmentId: deptId,
          name,
          description: toSafeString(u.description).trim(),
          templateKey: toSafeString(u.templateKey).trim() || null,
          meta: {
            roleName: toSafeString(m.roleName).trim() || name,
            outgoingUserId: outUid && existingUserIds.has(outUid) ? outUid : null,
            incomingUserId: inUid && existingUserIds.has(inUid) ? inUid : null,
            outgoingPerson: toSafeString(m.outgoingPerson).trim(),
            incomingPerson: toSafeString(m.incomingPerson).trim(),
            handoverDate: toSafeString(m.handoverDate).trim(),
            notes: toSafeString(m.notes),
            reviewStatus,
            reviewNote: toSafeString(m.reviewNote).trim(),
            reviewedBy: toSafeString(m.reviewedBy).trim(),
            reviewedAt: toSafeString(m.reviewedAt).trim()
          },
          tasks: dedupeIds(tasksRaw.map(normalizeTask).filter((t) => t.title.length > 0), 'task'),
          calendar: dedupeIds(
            sortCalendarByAcademicYear(calRaw.map(normalizeCalendarItem).filter((c) => c.title.length > 0)),
            'cal'
          ),
          assets: dedupeIds(assetsRaw.map(normalizeAsset).filter((a) => a.name.length > 0), 'asset'),
          contacts: dedupeIds(contactsRaw.map(normalizeContact).filter((c) => c.name.length > 0), 'contact'),
          attachments: dedupeIds(
            attachmentsRaw
              .map(normalizeAttachment)
              .filter((att) => att.originalName.length > 0 && att.storedName.length > 0),
            'att'
          ),
          updatedAt:
            typeof u.updatedAt === 'string' && !Number.isNaN(Date.parse(u.updatedAt))
              ? u.updatedAt
              : now
        });
      }

      const cleanUnits = dedupeIds(rawUnits, 'unit');
      const unitMap = new Map(cleanUnits.map((u) => [u.id, u]));

      // 保留現有使用者與密碼雜湊；清理指向已不存在處室／組別的懸掛身份參考
      const nextUsers = data.users.map((user) => {
        const filteredIdents = (Array.isArray(user.identities) ? user.identities : [])
          .filter((ident) => {
            if (!ident) return false;
            if (ident.role === ROLES.ADMIN || ident.role === ROLES.PRINCIPAL) {
              return true;
            }
            if (ident.role === ROLES.DIRECTOR) {
              return Boolean(ident.departmentId && validDeptIds.has(ident.departmentId));
            }
            if (ident.role === ROLES.SECTION_CHIEF || ident.role === ROLES.TEACHER) {
              const targetUnit = ident.unitId ? unitMap.get(ident.unitId) : null;
              return Boolean(targetUnit && validDeptIds.has(targetUnit.departmentId));
            }
            return false;
          })
          .map((ident) => {
            if (ident.role === ROLES.SECTION_CHIEF || ident.role === ROLES.TEACHER) {
              const targetUnit = unitMap.get(ident.unitId);
              return { ...ident, departmentId: targetUnit.departmentId };
            }
            return { ...ident };
          });

        if (filteredIdents.length === 0) {
          return {
            ...user,
            identities: [],
            active: false,
            updatedAt: now
          };
        }
        return {
          ...user,
          identities: filteredIdents,
          updatedAt:
            filteredIdents.length !== (user.identities || []).length ? now : user.updatedAt
        };
      });

      data.school = {
        name: schoolName,
        academicYear,
        updatedAt: now
      };
      data.departments = cleanDepts;
      data.units = cleanUnits;
      data.users = nextUsers;
      save();

      return {
        ok: true,
        school: { ...data.school },
        departmentCount: data.departments.length,
        unitCount: data.units.length
      };
    } catch {
      return { ok: false, error: '備份檔內容異常，無法安全還原全校資料。' };
    }
  }

  return {
    getSnapshot,
    save,
    getSchoolInfo,
    updateSchoolInfo,
    listDepartments,
    listUnits,
    getUnitById,
    listUsers,
    findUserByUsername,
    findUserById,
    getUserPublicList,
    authenticate,
    changeOwnPassword,
    updateUnitMeta,
    updateUnitReview,
    addTask,
    addTasksBatch,
    updateTask,
    deleteTask,
    cycleTaskStatus,
    addCalendarItem,
    deleteCalendarItem,
    addAsset,
    toggleAssetChecked,
    deleteAsset,
    addContact,
    deleteContact,
    addAttachment,
    getAttachment,
    deleteAttachment,
    applyPresetToUnit,
    computeUnitStats,
    createUser,
    updateUser,
    resetUserPassword,
    createUnit,
    updateUnitDefinition,
    deleteUnit,
    exportSchoolBackup,
    restoreSchoolBackup,
    importUnitData
  };
}

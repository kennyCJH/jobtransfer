/**
 * 校園交接通 v2.0 — 五大角色與雙重身份 RBAC 權限引擎
 * 嚴格隔離原則：未授權人員（含停用帳號）一律回傳 false / 空清單。
 */

export const ROLES = {
  ADMIN: 'admin',
  PRINCIPAL: 'principal',
  DIRECTOR: 'director',
  SECTION_CHIEF: 'section_chief',
  TEACHER: 'teacher'
};

export const ROLE_LABELS = {
  admin: '系統管理者',
  principal: '校長',
  director: '主任',
  section_chief: '組長',
  teacher: '教師'
};

export const MAX_IDENTITIES_PER_USER = 2;

const VALID_ROLE_SET = new Set(Object.values(ROLES));

function isActiveUser(user) {
  return Boolean(
    user &&
      typeof user === 'object' &&
      user.active !== false &&
      Array.isArray(user.identities)
  );
}

/**
 * 檢核使用者的 1～2 種身份設定是否合法、處室／組別存在且對應正確
 * @param {Array} identities
 * @param {Array} departments
 * @param {Array} units
 * @returns {{ ok: true, identities: Array } | { ok: false, error: string }}
 */
export function validateIdentities(identities, departments = [], units = []) {
  if (!Array.isArray(identities) || identities.length < 1) {
    return { ok: false, error: '每位使用者至少必須設定 1 種身份。' };
  }
  if (identities.length > MAX_IDENTITIES_PER_USER) {
    return {
      ok: false,
      error: `每位使用者最多僅能同時設定 ${MAX_IDENTITIES_PER_USER} 種身份。`
    };
  }

  const deptSet = new Set(
    Array.isArray(departments) ? departments.map((d) => d && d.id).filter(Boolean) : []
  );
  const unitMap = new Map();
  if (Array.isArray(units)) {
    for (const u of units) {
      if (u && u.id) {
        unitMap.set(u.id, u);
      }
    }
  }

  const normalized = [];
  const seenKeys = new Set();

  for (let i = 0; i < identities.length; i += 1) {
    const raw = identities[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `第 ${i + 1} 種身份格式不正確。` };
    }
    const role = typeof raw.role === 'string' ? raw.role.trim() : '';
    if (!VALID_ROLE_SET.has(role)) {
      return { ok: false, error: `第 ${i + 1} 種身份的角色代號無效。` };
    }

    let departmentId = null;
    let unitId = null;

    if (role === ROLES.ADMIN || role === ROLES.PRINCIPAL) {
      departmentId = null;
      unitId = null;
    } else if (role === ROLES.DIRECTOR) {
      const deptId = typeof raw.departmentId === 'string' ? raw.departmentId.trim() : '';
      if (!deptId || !deptSet.has(deptId)) {
        return { ok: false, error: `第 ${i + 1} 種身份（主任）必須指定有效的所屬處室。` };
      }
      departmentId = deptId;
      unitId = null;
    } else {
      // section_chief / teacher 必須綁定有效處室與隸屬該處室的組別
      const deptId = typeof raw.departmentId === 'string' ? raw.departmentId.trim() : '';
      const uId = typeof raw.unitId === 'string' ? raw.unitId.trim() : '';
      if (!deptId || !deptSet.has(deptId)) {
        return { ok: false, error: `第 ${i + 1} 種身份必須指定有效的所屬處室。` };
      }
      const targetUnit = unitMap.get(uId);
      if (!targetUnit) {
        return { ok: false, error: `第 ${i + 1} 種身份必須指定有效的組別或班級。` };
      }
      if (targetUnit.departmentId !== deptId) {
        return { ok: false, error: `第 ${i + 1} 種身份所選組別不屬於指定的處室。` };
      }
      departmentId = deptId;
      unitId = uId;
    }

    const dedupeKey = `${role}|${departmentId || ''}|${unitId || ''}`;
    if (seenKeys.has(dedupeKey)) {
      return { ok: false, error: '身份一與身份二不可重複設定完全相同的角色與處組。' };
    }
    seenKeys.add(dedupeKey);

    normalized.push({ role, departmentId, unitId });
  }

  return { ok: true, identities: normalized };
}

/**
 * 判斷活躍使用者是否具有指定角色
 */
export function hasRole(user, role) {
  if (!isActiveUser(user) || typeof role !== 'string') {
    return false;
  }
  return user.identities.some((ident) => ident && ident.role === role);
}

/**
 * 是否具系統管理權限（僅活躍之系統管理者 admin）
 */
export function canManageSystem(user) {
  return hasRole(user, ROLES.ADMIN);
}

/**
 * 是否可查看全校／處室進度總覽（admin / principal / director）
 */
export function canViewSchoolOverview(user) {
  return (
    hasRole(user, ROLES.ADMIN) ||
    hasRole(user, ROLES.PRINCIPAL) ||
    hasRole(user, ROLES.DIRECTOR)
  );
}

/**
 * 是否可查看指定組別業務資料
 * 僅限：admin、principal、該處室 director、該組 section_chief/teacher、或該組移交/接任人員
 */
export function canViewUnit(user, unit) {
  if (!isActiveUser(user) || !unit || typeof unit !== 'object') {
    return false;
  }
  if (hasRole(user, ROLES.ADMIN) || hasRole(user, ROLES.PRINCIPAL)) {
    return true;
  }
  for (const ident of user.identities) {
    if (!ident) continue;
    if (ident.role === ROLES.DIRECTOR && ident.departmentId === unit.departmentId) {
      return true;
    }
    if (
      (ident.role === ROLES.SECTION_CHIEF || ident.role === ROLES.TEACHER) &&
      ident.unitId === unit.id
    ) {
      return true;
    }
  }
  if (unit.meta && typeof unit.meta === 'object' && user.id) {
    if (unit.meta.outgoingUserId && unit.meta.outgoingUserId === user.id) {
      return true;
    }
    if (unit.meta.incomingUserId && unit.meta.incomingUserId === user.id) {
      return true;
    }
  }
  return false;
}

/**
 * 是否可增刪修改指定組別業務資料（規則與 canViewUnit 嚴格對齊）
 */
export function canEditUnit(user, unit) {
  return canViewUnit(user, unit);
}

/**
 * 是否可對指定組別進行監交核閱與批示（僅 admin、principal 或該處室 director）
 */
export function canReviewUnit(user, unit) {
  if (!isActiveUser(user) || !unit || typeof unit !== 'object') {
    return false;
  }
  if (hasRole(user, ROLES.ADMIN) || hasRole(user, ROLES.PRINCIPAL)) {
    return true;
  }
  return user.identities.some(
    (ident) => ident && ident.role === ROLES.DIRECTOR && ident.departmentId === unit.departmentId
  );
}

/**
 * 過濾出使用者有權查看的組別清單
 */
export function getVisibleUnits(user, units) {
  if (!isActiveUser(user) || !Array.isArray(units)) {
    return [];
  }
  return units.filter((unit) => canViewUnit(user, unit));
}

/**
 * 過濾出使用者有權看到的處室清單
 * （底下有至少 1 個可見組別，或使用者為該處室主任／校長／系統管理者）
 */
export function getVisibleDepartments(user, departments, units) {
  if (!isActiveUser(user) || !Array.isArray(departments)) {
    return [];
  }
  if (hasRole(user, ROLES.ADMIN) || hasRole(user, ROLES.PRINCIPAL)) {
    return departments.slice();
  }
  const allowedDeptIds = new Set();
  for (const ident of user.identities) {
    if (ident && ident.role === ROLES.DIRECTOR && ident.departmentId) {
      allowedDeptIds.add(ident.departmentId);
    }
  }
  const visibleUnits = getVisibleUnits(user, units);
  for (const unit of visibleUnits) {
    if (unit && unit.departmentId) {
      allowedDeptIds.add(unit.departmentId);
    }
  }
  return departments.filter((dept) => dept && allowedDeptIds.has(dept.id));
}

/**
 * 安全淨化使用者物件，嚴格移除 passwordHash 與多餘敏感欄位
 */
export function sanitizeUser(user) {
  if (!user || typeof user !== 'object') {
    return null;
  }
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    active: Boolean(user.active),
    identities: Array.isArray(user.identities)
      ? user.identities.map((i) => ({
          role: i.role,
          departmentId: i.departmentId || null,
          unitId: i.unitId || null
        }))
      : [],
    createdAt: user.createdAt || '',
    updatedAt: user.updatedAt || ''
  };
}

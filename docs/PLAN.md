# 校園交接通 v2.0 — 架構設計、介面合約與工作計畫 (PLAN)

## 1. 系統架構（零依賴 Node.js 全端架構）
- **執行方式**：`node server.mjs`（預設埠號 `process.env.PORT || 3000`），完全零 `npm install`、免外部資料庫。
- **持久化**：伺服器本機檔案 `data/school-db.json`（寫入採同目錄暫存檔 + `fs.renameSync` 原子替換，避免寫到一半斷電損毀）。
- **認證機制**：
  - 密碼：`crypto.scryptSync(password, salt, 64).toString('hex')`，存為 `${salt}:${derivedKey}`，比對用 `crypto.timingSafeEqual`。
  - Session：`crypto.randomBytes(32).toString('hex')` 存於伺服端記憶體 Session Map（有效 12 小時，滑動展延），透過 `Set-Cookie: campus_sid=...; HttpOnly; SameSite=Lax; Path=/` 傳遞。
  - CSRF 防護：所有變更狀態之 `/api/*` 請求（`POST`/`PUT`/`PATCH`/`DELETE`）檢查自訂標頭 `X-Requested-With: CampusHandover` 或 `Content-Type: application/json`。

## 2. 檔案責任邊界 (Single Responsibility Zone)

| 軌道 | 負責角色 | 專屬檔案範圍 | 嚴禁修改 |
|---|---|---|---|
| **Track A（後端認證、RBAC、DB、範本與 TDD）** | 💻 核心實作工程師 A | `server/seed.mjs`、`server/auth.mjs`、`server/rbac.mjs`、`server/db.mjs`、`js/templates.js`、`tests/store.test.js`、`tests/rbac-auth-db.test.mjs` | `server.mjs`、`index.html`、`styles/*`、`js/api.js`、`js/ui.js`、`js/app.js` |
| **Track B（HTTP API 伺服器與前端多權限介面）** | 💻 核心實作工程師 B | `server.mjs`、`index.html`、`styles/main.css`、`js/api.js`、`js/ui.js`、`js/app.js` | `server/*`、`js/templates.js`、`js/store.js`、`tests/*` |
| **Track C（獨立安全與規格審查）** | 🔍🛡️ 規格與安全審查官 | 唯讀審查全部檔案 | 不修改任何程式 |
| **Track D（端對端 QA 驗證）** | 🧪 QA 驗證總監 | `tests/e2e-v2.test.mjs`（並跑全套測試） | 不修改業務邏輯 |

## 3. Track A ↔ Track B 介面合約 (Interface Contract)

### 3.1 角色常數與身份結構（`server/rbac.mjs` 匯出）
```js
export const ROLES = {
  ADMIN: 'admin',                 // 系統管理者（最高系統權限）
  PRINCIPAL: 'principal',         // 校長（全校最高業務權限）
  DIRECTOR: 'director',           // 主任（所屬處室全體組別）
  SECTION_CHIEF: 'section_chief', // 組長（所屬組別）
  TEACHER: 'teacher',             // 教師（所屬班級／幼兒園）
};

export const ROLE_LABELS = {
  admin: '系統管理者',
  principal: '校長',
  director: '主任',
  section_chief: '組長',
  teacher: '教師',
};

export const MAX_IDENTITIES_PER_USER = 2;
```
- **Identity 結構**：`{ role, departmentId, unitId }`
  - `admin` / `principal`：`departmentId: null, unitId: null`
  - `director`：`departmentId: 'dept-...', unitId: null`
  - `section_chief` / `teacher`：`departmentId: 'dept-...', unitId: 'unit-...'`
- **RBAC 匯出函式**：
  - `validateIdentities(identities, departments, units)` → `{ ok: true, identities }` 或 `{ ok: false, error }`（檢核至少 1 個、最多 2 個、角色合法、處室／組別存在且對應正確）
  - `hasRole(user, role)` → `boolean`
  - `canManageSystem(user)` → 僅活躍且具 `admin` 身份者回傳 `true`
  - `canViewSchoolOverview(user)` → `admin`、`principal` 或任一 `director` 回傳 `true`
  - `canViewUnit(user, unit)` → `boolean`（`admin` / `principal` / 該處室 `director` / 該組 `section_chief` 或 `teacher` / 該組 `meta.outgoingUserId === user.id || meta.incomingUserId === user.id`）
  - `canEditUnit(user, unit)` → `boolean`（規則同上：非該處組身份人員、非該處室主任、非交接人員、非校長、非系統管理者一律 `false`）
  - `canReviewUnit(user, unit)` → `boolean`（`admin`、`principal` 或該處室 `director`）
  - `getVisibleUnits(user, units)` → 過濾出 `canViewUnit(user, unit)` 為 `true` 的組別陣列
  - `getVisibleDepartments(user, departments, units)` → 過濾出「底下有至少 1 個可見組別」或「使用者為該處室主任／校長／系統管理者」的處室陣列
  - `sanitizeUser(user)` → 移除 `passwordHash`，回傳 `{ id, username, displayName, active, identities, createdAt, updatedAt }`

### 3.2 認證與 Session（`server/auth.mjs` 匯出）
- `SESSION_COOKIE_NAME = 'campus_sid'`
- `hashPassword(plainPassword)` → `string`（`salt:hash`）
- `verifyPassword(plainPassword, storedHash)` → `boolean`（`timingSafeEqual`）
- `validatePasswordStrength(plainPassword)` → `{ ok: boolean, error?: string }`（字串且至少 6 字元、最多 128 字元）
- `createSessionStore({ ttlMs } = {})` → 回傳物件：
  - `create(userId)` → `{ token, userId, expiresAt }`
  - `get(token)` → `{ token, userId, expiresAt } | null`（自動檢查過期並展延）
  - `destroy(token)` → `void`
  - `destroyAllForUser(userId)` → `void`（停用帳號或重設密碼時強制踢出舊 Session！）
- `parseCookies(cookieHeader)` → `Record<string, string>`
- `buildSessionCookie(token, { maxAgeSeconds, clear } = {})` → `Set-Cookie` 字串（`HttpOnly; SameSite=Lax; Path=/`）

### 3.3 預設資料（`server/seed.mjs` 匯出）
- `DEPARTMENTS_SEED`: 6 大處室陣列：
  - `dept-academic`（🏫 教務處）
  - `dept-student`（🎒 學務處）
  - `dept-general`（🔧 總務處）
  - `dept-counseling`（💛 輔導處/室）← 必須為「輔導處/室」
  - `dept-homeroom`（👩‍🏫 班級導師）
  - `dept-kindergarten`（🧸 附設幼兒園）
- `DEMO_ACCOUNTS_HINT`: 公開給登入畫面提示的示範帳號清單（不含密碼雜湊，僅帳號、預設密碼提示與角色說明）。
- `createInitialDatabase(hashPasswordFn)` → 產生完整初始 DB 物件：
  ```js
  {
    schemaVersion: 2,
    school: { name: '示範國民中小學暨附設幼兒園', academicYear: '115學年度', updatedAt },
    departments: [ { id, code, name, icon, stage, order } ],
    units: [
      {
        id, departmentId, name, description, templateKey,
        meta: {
          roleName, outgoingUserId, incomingUserId,
          outgoingPerson, incomingPerson, handoverDate, notes,
          reviewStatus: 'pending' | 'reviewed' | 'needs_revision',
          reviewNote: '', reviewedBy: '', reviewedAt: ''
        },
        tasks: [ { id, title, category, priority, status, location, detail } ],
        calendar: [ { id, month, title, note } ],
        assets: [ { id, type, name, accessOrPlace, handoffNote, checked } ],
        contacts: [ { id, name, org, phone, note } ],
        updatedAt
      }
    ],
    users: [ { id, username, displayName, passwordHash, active, identities, createdAt, updatedAt } ]
  }
  ```
- `getPresetContentForDepartment(departmentId)` → 回傳對應處室的預設 `{ tasks, calendar, assets, contacts }` 建議清單（供系統管理者新增組別時一鍵帶入）。

### 3.4 資料庫管理（`server/db.mjs` 匯出）
- `createDatabase(dbPath)` → 自動讀取或初始化 `dbPath`（支援 `':memory:'` 或檔案路徑），回傳 DB 實例物件，方法如下（皆為同步、明確回傳 `{ ok, data?, error?, status? }` 或直接資料，並於寫入時原子存檔）：
  - `getSnapshot()` / `save()`
  - `getSchoolInfo()` / `updateSchoolInfo(patch)` → `{ ok, school }`
  - `listDepartments()` / `listUnits()` / `getUnitById(unitId)`
  - `listUsers()`（回傳 sanitized users，不含 `passwordHash`）/ `findUserByUsername(username)`（內部登入驗密碼用）/ `findUserById(userId)` / `getUserPublicList()`（回傳 `{ id, username, displayName, active, identities }` 供指定交接人員下拉選單使用）
  - **認證操作**：
    - `authenticate(username, password)` → `{ ok: true, user }` 或 `{ ok: false, error }`（停用帳號亦回傳失敗）
    - `changeOwnPassword(userId, oldPassword, newPassword)` → `{ ok, error? }`
  - **組別業務操作（皆假設呼叫端已先通過 RBAC，或方法內提供清楚回傳）**：
    - `updateUnitMeta(unitId, patch)` → `{ ok, unit, error? }`（限制不得由此覆寫 `review*` 欄位；若傳入 `outgoingUserId`/`incomingUserId` 自動同步對應姓名，也可留空）
    - `updateUnitReview(unitId, { reviewStatus, reviewNote, reviewedBy })` → `{ ok, unit, error? }`
    - `addTask(unitId, taskInput)` / `updateTask(unitId, taskId, patch)` / `deleteTask(unitId, taskId)` / `cycleTaskStatus(unitId, taskId)`
    - `addCalendarItem(unitId, item)` / `deleteCalendarItem(unitId, itemId)`
    - `addAsset(unitId, asset)` / `toggleAssetChecked(unitId, assetId)` / `deleteAsset(unitId, assetId)`
    - `addContact(unitId, contact)` / `deleteContact(unitId, contactId)`
    - `applyPresetToUnit(unitId, departmentIdOrEmpty)` → 重新套用建議清單或清空該組別內容
    - `computeUnitStats(unit)` → `{ total, todo, doing, done, highPending, progressPercent, assetsTotal, assetsChecked }`
  - **系統管理者專屬操作**：
    - `createUser({ username, displayName, password, identities, active })` → `{ ok, user?, error? }`（檢查帳號唯一、密碼強度、identities 1~2 個）
    - `updateUser(userId, { displayName, identities, active })` → `{ ok, user?, error? }`（**強制保護：不可停用或移除最後一位活躍的系統管理者！**）
    - `resetUserPassword(userId, newPassword)` → `{ ok, error? }`
    - `createUnit({ departmentId, name, description, usePreset })` → `{ ok, unit?, error? }`
    - `updateUnitDefinition(unitId, { name, description, departmentId })` → `{ ok, unit?, error? }`
    - `deleteUnit(unitId)` → `{ ok, error? }`（並清理使用者 identities 中指向該 unit 的參考或阻止刪除若仍有專屬綁定——自動清理或清楚提示，採：刪除後安全移除或擋下並回傳清楚訊息，建議：自動將指向該已刪組別的副身份清理；若為使用者唯一身份則拒絕刪除並提示先調整該帳號身份！）
    - `exportSchoolBackup()` → JSON 字串（安全匯出全校業務與架構，不含使用者密碼雜湊）
    - `importUnitData(unitId, jsonString)` → 針對單一組別匯入交接檔（相容 v1 `.json` 格式！）

### 3.5 HTTP REST API 路由規格（`server.mjs` 實作）
- `GET /api/auth/me` → 回傳 `{ authenticated, user, school, demoHints }`（未登入回 `{ authenticated: false, school, demoHints }`）
- `POST /api/auth/login` → body `{ username, password }`，成功設 HttpOnly Cookie 並回 `{ ok: true, user }`，失敗回 `401`
- `POST /api/auth/logout` → 銷毀 Session 並清除 Cookie
- `POST /api/auth/change-password` → 需登入，body `{ oldPassword, newPassword }`，成功同步清除該使用者其他 Session 並建立新 Session
- `GET /api/workspace` → 需登入；回傳依權限過濾後的 `{ user, school, departments, unitsSummary, usersDirectory, permissions: { canManageSystem, canViewSchoolOverview } }`（`unitsSummary` 僅含 `canViewUnit` 為 true 的組別摘要與統計，絕不洩漏無權查看的處組！）
- `GET /api/units/:unitId` → 需登入 + `canViewUnit`（否則 `403`）；回傳 `{ unit, stats, permissions: { canEdit, canReview } }`
- `PATCH /api/units/:unitId/meta` → 需 `canEditUnit`（否則 `403`）
- `PATCH /api/units/:unitId/review` → 需 `canReviewUnit`（否則 `403`）
- `POST /api/units/:unitId/tasks` / `PATCH /api/units/:unitId/tasks/:taskId` / `POST /api/units/:unitId/tasks/:taskId/cycle` / `DELETE /api/units/:unitId/tasks/:taskId` → 需 `canEditUnit`（否則 `403`）
- `POST /api/units/:unitId/calendar` / `DELETE /api/units/:unitId/calendar/:itemId` → 需 `canEditUnit`
- `POST /api/units/:unitId/assets` / `POST /api/units/:unitId/assets/:assetId/toggle` / `DELETE /api/units/:unitId/assets/:assetId` → 需 `canEditUnit`
- `POST /api/units/:unitId/contacts` / `DELETE /api/units/:unitId/contacts/:contactId` → 需 `canEditUnit`
- `POST /api/units/:unitId/import` → 需 `canEditUnit`（匯入單組 `.json` 交接檔）
- `GET /api/units/:unitId/export` → 需 `canViewUnit`
- **系統管理者專屬 API（全數強制 `canManageSystem`，非 `admin` 一律 `403`）**：
  - `PATCH /api/admin/school`（更新學校名稱／學年度）
  - `GET /api/admin/users`、`POST /api/admin/users`、`PATCH /api/admin/users/:userId`、`POST /api/admin/users/:userId/reset-password`
  - `POST /api/admin/units`、`PATCH /api/admin/units/:unitId`、`DELETE /api/admin/units/:unitId`
  - `GET /api/admin/backup`

## 4. 驗收命令
1. `node --test tests/store.test.js tests/rbac-auth-db.test.mjs tests/e2e-v2.test.mjs`
2. 全部 `.js` 與 `.mjs` 檔案 `node --check` 通過

# LESSONS.md — 專案實戰教訓與知識複利

本文件沉澱自「校園交接通」v1.0 與 v2.0 多 Agent 協同開發與獨立安全審查過程，供未來一人公司專案重複複用：

## v1.0 基礎架構與離線教訓
1. **「雙擊即用」靜態 Web App 勿用 `<script type="module">`**
   - **情境**：純前端工具若在 `file://` 使用 ES Module 會觸發瀏覽器 CORS 阻擋。
   - **下次做法**：採 Dual-Mode IIFE + `<script defer>`，兼顧瀏覽器直接載入與 `node --test`。
2. **JSON 匯入字串清洗不可直接呼叫 `String(value)`**
   - **情境**：畸形 JSON 如 `{"schoolName":{"toString":null,"valueOf":null}}` 會拋出未捕捉 `TypeError`。
   - **下次做法**：`toSafeString()` 僅轉換原始型別（`string`/`number`/`boolean`），並對匯入正規化加 `try/catch` 與 ID 去重。
3. **Windows 靜態伺服器需防範 NTFS ADS（`:`）與磁碟機大小寫比對**
   - **下次做法**：路徑檢查固定納入 `seg.includes(':')`、`path.isAbsolute(relCheck)`，並在 `win32` 平台採不分大小寫比對啟動路徑。
4. **`Promise.resolve(fn())` 無法捕捉 `fn()` 的同步例外**
   - **下次做法**：一律寫成 `Promise.resolve().then(() => fn())`。

## v2.0 多權限、認證與安全架構教訓
5. **自訂 CSRF 防護切忌使用 `contentType.includes('application/json')`**
   - **情境**：v2.0 獨立安全審查（Track C）發現瀏覽器允許跨站無 Preflight 送出 `Content-Type: text/plain; charset=application/json`，會繞過 `.includes('application/json')`。
   - **下次做法**：精確解析主媒體類型 `contentType.split(';')[0].trim().toLowerCase() === 'application/json'`，並搭配自訂標頭 `X-Requested-With` 與 `SameSite=Lax`。
6. **本機檔案資料庫損毀時絕不可靜默覆寫原檔**
   - **情境**：若 `data/school-db.json` 因磁碟鎖定或手動誤改而解析失敗，靜默重建會導致全校資料永久遺失。
   - **下次做法**：偵測既有檔解析失敗時，先強制複製備份為 `${dbPath}.corrupt.${Date.now()}.bak` 並輸出錯誤日誌；連備份都失敗則拒絕啟動。
7. **Workspace 輔助名單不可對一般使用者回傳全校 `identities`**
   - **情境**：前端下拉選單（指定移交人／接任人）僅需 `{ id, username, displayName, active }`；若夾帶 `identities` 會讓一般教師窺探未授權處組 ID 與全校管理角色分佈。
   - **下次做法**：依最小權限原則（Least Privilege），對非 `admin` 使用者從共用目錄中剔除 `identities`。
8. **靜態檔案與本機資料庫同處專案目錄時，必須採「白名單放行」而非「黑名單封鎖」**
   - **情境**：引入 `data/school-db.json` 與 `server/*.mjs` 後，靜態路由只應放行 `index.html`、`styles/*`、`js/*` 且核對副檔名白名單，從根源杜絕下載資料庫或後端原始碼。
9. **CSS `@media print` 不可用高權重 ID 覆蓋 `[hidden]`**
   - **情境**：`#view-unit { display: block !important; }` 權重高於 `[hidden]`，會導致停留在總覽頁或管理頁按 `Ctrl+P` 時誤印隱藏組別。
   - **下次做法**：使用 `#view-unit:not([hidden])` 與 `#view-unit[hidden] { display: none !important; }`。

## v2.1 檔案上傳解析與安全防護教訓
10. **`.xlsx` 儲存格欄位座標必須設上限，且必須支援自閉合空白儲存格**
    - **情境**：惡意 `.xlsx` 含 `<c r="ZZZZZZZ1">` 會在陣列填補迴圈觸發 V8 OOM；正常 Excel 常見的 `<c r="A2" s="2"/>` 自閉合樣式格若用 `<c ...>.*?</c>` 會吞併下一格導致欄位錯位。
    - **下次做法**：限制欄位字母長度 `<= 3` 與最大欄數 `<= 200`，並以 `(?:\/>|>([\s\S]*?)<\/c>)` 正確處理自閉合標籤。
11. **PDF / HTML / RTF 解析不可對大段文字用 `[\s\S]*?` 跨區塊回溯**
    - **情境**：畸形檔案含數萬個未閉合 `[` 或 `<script>` 會引發 $O(N^2)$ ReDoS 凍結主執行緒。
    - **下次做法**：全面改用單趟 $O(N)$ 線性索引掃描，並對 PDF `ToUnicode` CMap 設定 hex 長度與映射表大小上限。
12. **Windows 檔名黑名單與下載檔名必須先剝除尾端空白與句點**
    - **情境**：Windows 會自動忽略檔名尾端句點，`payload.exe.` 可繞過簡易副檔名檢查。
    - **下次做法**：在副檔名判定與檔名清洗前一律 `.replace(/[\s.]+$/, '')`。

## 雲端儲存與 Render 部署教訓
13. **Supabase 後台 Data API 網址帶 `/rest/v1`，串接 Storage API 必須自動剝除路徑尾碼**
    - **情境**：使用者從 Supabase 新版「Data API」頁面複製 `https://<ref>.supabase.co/rest/v1` 填入 `SUPABASE_URL`，導致呼叫 Storage API 變成 `/rest/v1/storage/v1/bucket` 並收到 PostgREST `HTTP 404 PGRST125`。
    - **下次做法**：在 `normalizeSupabaseBaseUrl()` 主動剝除 `/rest/v1`、`/storage/v1(/s3)`、`/auth/v1` 並將 `*.storage.supabase.co` 轉回 `*.supabase.co`。

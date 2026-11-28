---
name: project-delivery-cycle
description: >-
  執行「校園交接通 / OneStack Team」專案的標準開發與交付工作流（讀上下文 → 規劃與模型分工 → TDD 實作 → 一鍵語法與測試驗證 → 更新 STATE/LESSONS）。當使用者說「跑交付流程」、「照標準流程開發並驗收」、「執行專案健檢」、「一鍵驗證專案」或要求端對端交付一個功能／修復時使用。
---

# Project Delivery Cycle（專案標準開發與交付工作流）

本 Skill 將重複性的開發、健檢與交付流程標準化，日後只需一句話即可觸發完整品質把關。

---

## 執行步驟

### Step 1：快速載入上下文與紅線
1. 確認已遵守根目錄 `GEMINI.md` 規範（繁體中文、零外部依賴、安全紅線、證據優於宣告）。
2. 讀取 `STATE.md` 掌握目前版本與決策，讀取 `LESSONS.md` 避免重蹈覆轍。
3. 若為新功能或架構調整，同步檢閱 `docs/SPEC.md` 與 `docs/PLAN.md`。

### Step 2：先規劃再執行與模型分工
1. 依 `templates/TASK_BRIEF.md` 結構列出本次任務的**目標、變更檔案、風險與驗收指令**。
   - 若屬中大型改動，請提醒或配合使用者以 `/plan` 審核後再動手改檔。
2. 依 [references/model-routing.md](./references/model-routing.md) 決定模型分工：
   - 核心設計、權限邏輯、安全審查與整合由高階主控模型執行。
   - 跨檔檢索、文件翻譯、摘要整理或初篩可派發輕量模型子代理（`flash` / `flash_lite`）平行處理。

### Step 3：實作與補齊測試（TDD）
1. 修改前後端或解析模組前，優先補上可重現問題或驗證新需求的測試案例。
2. 嚴守零外部套件原則，不執行 `npm install` 引入第三方套件。
3. 不可直接覆寫 `data/school-db.json`；任何 DB 結構變更須維持向後相容並保留備份機制。

### Step 4：執行一鍵自動化驗證腳本
完成修改後，務必執行本 Skill 內建的驗證腳本：

```bash
node .agent/skills/project-delivery-cycle/scripts/verify-project.mjs
```

該腳本會自動完成：
- 必要治理文件存在性檢查（`GEMINI.md`、`STATE.md`、`LESSONS.md`、`docs/SPEC.md`、`docs/PLAN.md`）
- 全部後端與前端 JS/MJS 檔案語法檢查（`node --check`）
- 完整 4 組自動化測試（`store`、`rbac-auth-db`、`file-parser`、`e2e-v2`）

> 僅在腳本回傳退出碼 `0`（全數綠燈）時，才可視為驗證通過。

### Step 5：狀態落地與證據式交付
1. 有新決策或階段進展時，更新 `STATE.md`。
2. 踩到非顯而易見的坑時，依 `templates/MEETING_OR_RETRO.md` 格式沉澱至 `LESSONS.md`。
3. 交付回報必含：**變更檔案清單、實際驗證指令與通過數據、待辦或風險**。

# 專案資料夾結構與歸檔指南（WORKSPACE_STRUCTURE.md）

本文件定義 `OneStack Team` 工作區的標準目錄結構與檔案歸檔原則，確保所有素材、規格、規則、工作流與程式碼各就各位，讓 AI 代理能精準讀取上下文。

---

## 1. 工作區總覽樹狀圖

```text
OneStack Team/
├── GEMINI.md                        # 專案常駐 Rules（風格、禁用詞、安全紅線、模型分工）
├── README.md                        # 專案簡介、啟動指令、帳號與架構總覽
├── STATE.md                         # 當前版本、決策記錄（D05~D11）與任務狀態
├── LESSONS.md                       # 實戰踩坑與安全知識複利庫
│
├── .agent/                          # Antigravity 專案級自訂設定
│   └── skills/
│       ├── onestack-team/           # 多 Agent 團隊協同總控 Skill
│       └── project-delivery-cycle/  # 標準開發、健檢與交付工作流 Skill + 驗證腳本
│
├── docs/                            # 專案設計、規格與營運文件
│   ├── SPEC.md                      # 產品規格書
│   ├── PLAN.md                      # 架構與 API 介面合約
│   └── WORKSPACE_STRUCTURE.md       # 本檔案：目錄職責與歸檔指南
│
├── templates/                       # 可重複套用的標準範本庫
│   ├── TASK_BRIEF.md                # 新任務與 /plan 規劃範本
│   ├── SKILL_TEMPLATE.md            # 建立新 Skill 的標準骨架範本
│   └── MEETING_OR_RETRO.md          # 覆盤與決策沉澱範本
│
├── server.mjs                       # 零依賴主伺服器（靜態白名單 + REST API + CSRF + 速率限制）
├── server/                          # 後端核心模組（auth / rbac / seed / db / file-parser）
├── index.html                       # 前端入口頁
├── styles/                          # 樣式表（含 A4 列印排版）
├── js/                              # 前端模組（templates / store / api / ui / app）
├── tests/                           # 自動化測試（單元、後端 RBAC、檔案解析、E2E v2）
├── data/                            # 執行期本機資料（school-db.json、備份檔、uploads/）
└── onestack-team/                   # OneStack 方法論指南與獨立圖文資產子倉庫
```

---

## 2. 新檔案歸檔速查表（該放哪裡？）

| 你要新增的內容 | 建議放置路徑 | 備註 |
|---|---|---|
| 專案共同遵守的輸出風格、禁用詞、紅線 | `GEMINI.md` | 檔案上限 24 KB，保持高密度精煉 |
| 可一句話重複觸發的標準作業流程 | `.agent/skills/<skill-name>/SKILL.md` | 可套用 `templates/SKILL_TEMPLATE.md` |
| Skill 附帶的自動化腳本或詳細參考表 | `.agent/skills/<skill-name>/scripts/` 或 `references/` | 減少主 `SKILL.md` 的上下文負擔 |
| 新功能的規格書、架構計畫或操作手冊 | `docs/` | 依循既有 `SPEC.md`、`PLAN.md` 命名 |
| 常用的文件／簡報／需求／覆盤骨架 | `templates/` | 僅放空白或通用範本，不放正式專案資料 |
| 後端邏輯模組 | `server/*.mjs` | 零外部套件，須補對應單元測試 |
| 前端互動或介面模組 | `js/*.js`、`styles/*.css` | 須維持 Dual-Mode IIFE 與 XSS 轉義原則 |
| 單元與端對端測試 | `tests/*.test.mjs` 或 `tests/*.test.js` | 新增後同步納入 `verify-project.mjs` |
| 執行期資料庫與上傳附件 | `data/` | 嚴禁被 `server.mjs` 靜態白名單公開下載 |

---

## 3. 日常維護原則

1. **不把暫存檔散落根目錄**：臨時實驗或草稿勿留在根目錄，避免污染專案上下文。
2. **規則精簡、細節外移**：`GEMINI.md` 只保留高頻必守規則；長篇說明放 `docs/` 或 Skill 的 `references/`。
3. **每次交付跑一次健檢**：執行 `node .agent/skills/project-delivery-cycle/scripts/verify-project.mjs`，確認文件、語法與測試全數綠燈。

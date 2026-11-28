# 任務規劃與簡報範本（TASK_BRIEF）

> 使用方式：發起中大型新功能、重構或跨檔案任務前，複製此範本填寫（或搭配 `/plan` 讓 AI 先幫你產出計畫），確認方向後再開始實作。

## 1. 任務目標（Goal）
- **一句話描述要做什麼**：
- **要解決的痛點／背景**：

## 2. 範圍邊界（Scope & Non-Goals）
- **本次必做（In Scope）**：
  - [ ]
- **本次不做（Out of Scope，避免範圍蔓延）**：
  - [ ]

## 3. 預計異動檔案
- `path/to/file1` —（變更目的）
- `path/to/file2` —（變更目的）

## 4. 模型分工計畫（選填）
- **高階模型主控**：架構設計、核心邏輯、安全審查、整合驗收
- **輕量模型子代理（`flash` / `flash_lite`）**：跨檔盤點、翻譯、文件摘要、格式檢查

## 5. 風險與紅線檢查
- [ ] 是否維持「零外部套件」原則？
- [ ] 是否影響 RBAC 權限隔離、CSRF 防護或靜態白名單？
- [ ] 是否涉及 `data/school-db.json` 結構變更（需向後相容與備份）？

## 6. 驗收標準與指令（Definition of Done）
- [ ] 新增／更新對應自動化測試
- [ ] 執行 `node .agent/skills/project-delivery-cycle/scripts/verify-project.mjs` 全數通過
- [ ] 同步更新 `STATE.md`（必要時更新 `LESSONS.md`）

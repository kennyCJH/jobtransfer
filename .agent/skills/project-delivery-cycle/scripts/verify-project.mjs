#!/usr/bin/env node
/**
 * project-delivery-cycle 一鍵驗證腳本（零外部依賴）
 * 1. 檢查核心專案文件是否存在
 * 2. 對全部後端 / 前端 JS 與 MJS 檔案執行 node --check 語法檢查
 * 3. 執行完整自動化測試套件（unit / RBAC / file-parser / E2E v2）
 */

import { existsSync, readdirSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const projectRoot = resolve(__filename, '../../../../..');

const REQUIRED_DOCS = [
  'GEMINI.md',
  'STATE.md',
  'LESSONS.md',
  'docs/SPEC.md',
  'docs/PLAN.md',
];

const TEST_FILES = [
  'tests/store.test.js',
  'tests/rbac-auth-db.test.mjs',
  'tests/file-parser.test.mjs',
  'tests/e2e-v2.test.mjs',
  'tests/static-demo.test.mjs',
  'tests/cloud-storage.test.mjs',
];

function collectJsFiles(dirRelative) {
  const dirAbs = join(projectRoot, dirRelative);
  if (!existsSync(dirAbs)) return [];
  return readdirSync(dirAbs)
    .filter((name) => name.endsWith('.js') || name.endsWith('.mjs'))
    .map((name) => join(dirRelative, name));
}

function runNode(args) {
  return spawnSync(process.execPath, args, {
    cwd: projectRoot,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

let hasFailure = false;

console.log('=== [1/3] 專案核心治理文件檢查 ===');
for (const doc of REQUIRED_DOCS) {
  const ok = existsSync(join(projectRoot, doc));
  console.log(`  ${ok ? '[PASS]' : '[FAIL]'} ${doc}`);
  if (!ok) hasFailure = true;
}

console.log('\n=== [2/3] JS / MJS 語法檢查 (node --check) ===');
const syntaxTargets = [
  'server.mjs',
  ...collectJsFiles('server'),
  ...collectJsFiles('js'),
].filter((file) => existsSync(join(projectRoot, file)));

for (const file of syntaxTargets) {
  const res = runNode(['--check', file]);
  const ok = res.status === 0;
  console.log(`  ${ok ? '[PASS]' : '[FAIL]'} ${relative(projectRoot, join(projectRoot, file))}`);
  if (!ok) {
    hasFailure = true;
    if (res.stderr) console.error(res.stderr.trim());
  }
}

console.log('\n=== [3/3] 自動化測試套件 (node --test) ===');
const existingTests = TEST_FILES.filter((file) => existsSync(join(projectRoot, file)));
if (existingTests.length !== TEST_FILES.length) {
  const missing = TEST_FILES.filter((f) => !existingTests.includes(f));
  console.error(`  [FAIL] 缺少測試檔案: ${missing.join(', ')}`);
  hasFailure = true;
} else {
  const res = runNode(['--test', ...existingTests]);
  const output = `${res.stdout || ''}\n${res.stderr || ''}`;
  const summaryLines = output
    .split(/\r?\n/)
    .filter((line) => /^# (tests|pass|fail|cancelled|skipped|duration_ms)\b/.test(line.trim()));

  if (res.status === 0) {
    console.log('  [PASS] 全部自動化測試通過');
    for (const line of summaryLines) console.log(`    ${line}`);
  } else {
    hasFailure = true;
    console.error('  [FAIL] 自動化測試未通過');
    console.error(output.slice(-2000));
  }
}

console.log('\n=== 驗證結論 ===');
if (hasFailure) {
  console.error('RESULT: FAILED（請修復上述問題後再重跑驗證）');
  process.exit(1);
} else {
  console.log('RESULT: PASSED（專案文件、語法與全套測試皆為綠燈）');
  process.exit(0);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import {
  MAX_UPLOAD_BYTES,
  isBlockedExecutable,
  sanitizeFilename,
  generateTasksFromText,
  parseUploadedFile
} from '../server/file-parser.mjs';

import { createDatabase } from '../server/db.mjs';

// ============================================================
// 測試輔助：純 Node.js 產生標準 ZIP 檔案（供動態建立 .docx/.xlsx/.pptx/.odt/.ods 與 ZIP Bomb）
// ============================================================
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries, { compress = true } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compBuf = compress ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = compress ? 8 : 0;
    const crc = crc32(rawBuf);
    const declaredUncompressed =
      entry.overrideUncompressedSize !== undefined ? entry.overrideUncompressedSize : rawBuf.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(declaredUncompressed, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(declaredUncompressed, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/** 建立含 FlateDecode 壓縮串流與 ToUnicode CMap 中文字的真實 PDF */
function buildSamplePdfBuffer() {
  const cmapText = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '1 begincodespacerange',
    '<0001> <000F>',
    'endcodespacerange',
    '4 beginbfchar',
    '<0001> <6821>', // 校
    '<0002> <52D9>', // 務
    '<0003> <7CFB>', // 系
    '<0004> <7D71>', // 統
    'endbfchar',
    'endcmap',
    'end end'
  ].join('\n');

  const pageStreamText = [
    'BT',
    '/F1 12 Tf',
    '72 720 Td',
    '<0001000200030004> Tj',
    '0 -20 Td',
    '(Handover checklist item: Keys and Seals) Tj',
    'ET'
  ].join('\n');

  const compCmap = zlib.deflateSync(Buffer.from(cmapText, 'utf8'));
  const compPage = zlib.deflateSync(Buffer.from(pageStreamText, 'utf8'));

  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + compCmap.length + ' >>\nstream\n', 'latin1'),
    compCmap,
    Buffer.from('\nendstream\nendobj\n2 0 obj\n<< /Filter /FlateDecode /Length ' + compPage.length + ' >>\nstream\n', 'latin1'),
    compPage,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
  ]);
}

// ============================================================
// 1. 檔名清理、可執行檔封鎖與大小上限
// ============================================================
test('file-parser: 可執行檔封鎖、檔名清理與 20MB 單檔上限檢查', () => {
  assert.equal(MAX_UPLOAD_BYTES, 20 * 1024 * 1024);

  for (const dangerous of ['virus.exe', 'run.BAT', 'hack.ps1', 'script.js', 'macro.vbs', 'app.msi', 'bad.sh', 'a.dll']) {
    assert.equal(isBlockedExecutable(dangerous), true, `應封鎖：${dangerous}`);
    const res = parseUploadedFile(Buffer.from('dummy'), dangerous);
    assert.equal(res.ok, false);
    assert.match(res.error, /可執行/);
  }

  for (const safe of ['交接清冊.docx', '115課表.xlsx', '過敏名冊.csv', '公文.odt', '教室照片.jpg', '手冊.pdf']) {
    assert.equal(isBlockedExecutable(safe), false, `應允許：${safe}`);
  }

  assert.equal(sanitizeFilename('../../evil\\..\\教學組交接<2026>.docx'), '教學組交接_2026_.docx');
  assert.equal(sanitizeFilename('  \u0000正常中文檔名.pdf  '), '正常中文檔名.pdf');

  // 超過 20MB 應拒絕
  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  const resSize = parseUploadedFile(oversized, 'huge.txt');
  assert.equal(resSize.ok, false);
  assert.match(resSize.error, /20MB/);
});

// ============================================================
// 2. Office Open XML (.docx / .xlsx / .pptx) 解析
// ============================================================
test('file-parser: 應正確解析真實打包的 .docx（含段落與表格）並推斷分類與優先級', () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>一、校務行政系統權限務必交接給新任組長</w:t></w:r></w:p>
        <w:p><w:r><w:t>二、油印室與保密櫃鑰匙清點移交</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>項目名稱</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>備註說明</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>幼生過敏與託藥清冊</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>開學前務必逐童核對</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`;

  const docxBuf = buildZipBuffer([{ name: 'word/document.xml', data: docXml }]);
  const res = parseUploadedFile(docxBuf, '教務交接清單.docx');

  assert.equal(res.ok, true);
  assert.equal(res.parserType, 'docx');
  assert.equal(res.ext, '.docx');
  assert.ok(res.suggestedTasks.length >= 3);

  const sysTask = res.suggestedTasks.find((t) => t.title.includes('校務行政系統'));
  assert.ok(sysTask);
  assert.equal(sysTask.category, '系統帳號');
  assert.equal(sysTask.priority, 'high');
  assert.equal(sysTask.location, '來源檔案：教務交接清單.docx');

  const keyTask = res.suggestedTasks.find((t) => t.title.includes('鑰匙'));
  assert.ok(keyTask);
  assert.equal(keyTask.category, '實體物品');

  const allergyTask = res.suggestedTasks.find((t) => t.title.includes('幼生過敏'));
  assert.ok(allergyTask);
  assert.equal(allergyTask.category, '特殊提醒');
  assert.equal(allergyTask.priority, 'high');
});

test('file-parser: 應正確解析真實打包的 .xlsx（含 sharedStrings 與表頭配對）', () => {
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>業務項目</t></si>
      <si><t>存放位置</t></si>
      <si><t>注意事項</t></si>
      <si><t>教科書訂購清冊</t></si>
      <si><t>教務處鐵櫃二樓</t></si>
      <si><t>八月中旬確認到書數量</t></si>
      <si><t>代課鐘點費核銷表</t></si>
      <si><t>共用雲端資料夾</t></si>
      <si><t>每月五日前送會計室</t></si>
    </sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
        <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" t="s"><v>5</v></c></row>
        <row r="3"><c r="A3" t="s"><v>6</v></c><c r="B3" t="s"><v>7</v></c><c r="C3" t="s"><v>8</v></c></row>
      </sheetData>
    </worksheet>`;

  const xlsxBuf = buildZipBuffer([
    { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml }
  ]);

  const res = parseUploadedFile(xlsxBuf, '教學組清冊.xlsx');
  assert.equal(res.ok, true);
  assert.equal(res.parserType, 'xlsx');
  assert.equal(res.suggestedTasks.length, 2);
  assert.match(res.suggestedTasks[0].title, /教科書訂購清冊/);
  assert.match(res.suggestedTasks[0].detail, /教務處鐵櫃二樓/);
  assert.match(res.suggestedTasks[1].title, /代課鐘點費核銷表/);
});

test('file-parser: 應正確解析真實打包的 .pptx 投影片文字', () => {
  const slide1 = `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
    <p:cSld><p:spTree><p:sp><p:txBody>
      <a:p><a:r><a:t>1. 開學日親師座談簡報檔案</a:t></a:r></a:p>
      <a:p><a:r><a:t>2. 班親會代表聯絡窗口整理</a:t></a:r></a:p>
    </p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;

  const pptxBuf = buildZipBuffer([{ name: 'ppt/slides/slide1.xml', data: slide1 }]);
  const res = parseUploadedFile(pptxBuf, '學校日簡報.pptx');
  assert.equal(res.ok, true);
  assert.equal(res.parserType, 'pptx');
  assert.equal(res.suggestedTasks.length, 2);
  assert.match(res.suggestedTasks[0].title, /開學日親師座談簡報/);
});

// ============================================================
// 3. 台灣學校公文常用 ODF (.odt / .ods) 解析
// ============================================================
test('file-parser: 應正確解析 .odt 與 .ods 開放文件格式', () => {
  const odtXml = `<?xml version="1.0" encoding="UTF-8"?>
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text>
        <text:p>（一）輔導處/室高關懷個案保密櫃鑰匙點交</text:p>
        <text:p>（二）特教通報網 IEP 會議紀錄彙整</text:p>
      </office:text></office:body>
    </office:document-content>`;
  const odtRes = parseUploadedFile(buildZipBuffer([{ name: 'content.xml', data: odtXml }]), '輔導交接公文.odt');
  assert.equal(odtRes.ok, true);
  assert.equal(odtRes.parserType, 'odf');
  assert.equal(odtRes.suggestedTasks.length, 2);
  assert.match(odtRes.suggestedTasks[0].title, /保密櫃鑰匙/);

  const odsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:spreadsheet>
        <table:table table:name="清冊">
          <table:table-row>
            <table:table-cell><text:p>財產項目</text:p></table:table-cell>
            <table:table-cell><text:p>保管位置</text:p></table:table-cell>
          </table:table-row>
          <table:table-row>
            <table:table-cell><text:p>冷氣遙控器與儲值卡</text:p></table:table-cell>
            <table:table-cell><text:p>總務處出納保險箱</text:p></table:table-cell>
          </table:table-row>
        </table:table>
      </office:spreadsheet></office:body>
    </office:document-content>`;
  const odsRes = parseUploadedFile(buildZipBuffer([{ name: 'content.xml', data: odsXml }]), '總務財產.ods');
  assert.equal(odsRes.ok, true);
  assert.equal(odsRes.parserType, 'odf');
  assert.equal(odsRes.suggestedTasks.length, 1);
  assert.match(odsRes.suggestedTasks[0].title, /冷氣遙控器/);
});

// ============================================================
// 4. PDF（FlateDecode + ToUnicode CMap 中文）與純掃描降級
// ============================================================
test('file-parser: 應解析 FlateDecode 壓縮串流與 CMap 中文 PDF；掃描 PDF 優雅降級為草稿', () => {
  const pdfBuf = buildSamplePdfBuffer();
  const res = parseUploadedFile(pdfBuf, '校務移交手冊.pdf');
  assert.equal(res.ok, true);
  assert.equal(res.parserType, 'pdf');
  assert.match(res.previewText, /校務系統/);
  assert.match(res.previewText, /Keys and Seals/);
  assert.ok(res.suggestedTasks.length >= 1);

  // 純掃描無文字 PDF 優雅降級
  const scanPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF', 'latin1');
  const scanRes = parseUploadedFile(scanPdf, '紙本掃描簽收單.pdf');
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.parserType, 'binary_fallback');
  assert.equal(scanRes.suggestedTasks.length, 1);
  assert.match(scanRes.notice, /掃描|草稿/);
});

// ============================================================
// 5. CSV（UTF-8 與 Big5）、TXT/MD、HTML、JSON、RTF 與圖片檔案
// ============================================================
test('file-parser: 應支援 UTF-8 與 Big5 編碼 CSV、TXT/MD、HTML、JSON、RTF 與圖片草稿', () => {
  // UTF-8 BOM CSV
  const utf8Csv = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('項目,負責位置,說明\n"營養午餐補助名冊","學務處櫃台","弱勢學生餐費核銷,務必確認"\n導護排班表,學務處白板,開學前公告', 'utf8')
  ]);
  const csvRes = parseUploadedFile(utf8Csv, '學務清冊.csv');
  assert.equal(csvRes.ok, true);
  assert.equal(csvRes.parserType, 'csv');
  assert.equal(csvRes.suggestedTasks.length, 2);
  assert.match(csvRes.suggestedTasks[0].detail, /弱勢學生餐費核銷/);

  // 真實 Big5 編碼 CSV：'項目,備註\n鑰匙,交接'
  // 項目: B6 B5 A5 D8 | 備註: B3 C6 B5 F9 | 鑰匙: C6 5F B0 CD | 交接: A5 E6 B1 B5
  const big5Buf = Buffer.from([
    0xb6, 0xb5, 0xa5, 0xd8, 0x2c, 0xb3, 0xc6, 0xb5, 0xf9, 0x0a,
    0xc6, 0x5f, 0xb0, 0xcd, 0x2c, 0xa5, 0xe6, 0xb1, 0xb5
  ]);
  const big5Res = parseUploadedFile(big5Buf, '舊系統匯出.csv');
  assert.equal(big5Res.ok, true);
  assert.equal(big5Res.parserType, 'csv');
  assert.equal(big5Res.suggestedTasks.length, 1);
  assert.match(big5Res.suggestedTasks[0].title, /鑰匙/);

  // TXT / MD
  const mdRes = parseUploadedFile(
    Buffer.from('# 班導師交接\n- 班費餘額與收據清點\n- 家長 LINE 群組移交\n', 'utf8'),
    '導師備忘.md'
  );
  assert.equal(mdRes.ok, true);
  assert.equal(mdRes.parserType, 'text');
  assert.ok(mdRes.suggestedTasks.length >= 2);

  // HTML
  const htmlRes = parseUploadedFile(
    Buffer.from('<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>總務交接</h1><ul><li>消防安檢年度申報</li><li>水塔清洗合約移交</li></ul></body></html>', 'utf8'),
    '總務備忘.html'
  );
  assert.equal(htmlRes.ok, true);
  assert.equal(htmlRes.parserType, 'html');
  assert.doesNotMatch(htmlRes.previewText, /alert\(1\)/);
  assert.ok(htmlRes.suggestedTasks.some((t) => t.title.includes('消防安檢')));

  // JSON（含既有交接檔結構）
  const jsonRes = parseUploadedFile(
    Buffer.from(JSON.stringify({ tasks: [{ title: '全國幼生系統權限轉移', category: '系統帳號', priority: 'high', detail: '聯繫教育局' }] }), 'utf8'),
    '舊交接檔.json'
  );
  assert.equal(jsonRes.ok, true);
  assert.equal(jsonRes.parserType, 'json');
  assert.equal(jsonRes.suggestedTasks.length, 1);
  assert.equal(jsonRes.suggestedTasks[0].title, '全國幼生系統權限轉移');

  // RTF（含 Unicode 跳脫：\u26657? = 校, \u21209? = 務）
  const rtfRes = parseUploadedFile(
    Buffer.from('{\\rtf1\\ansi {\\fonttbl} \\u26657?\\u21209? Handover Plan\\par Keys Check}', 'latin1'),
    '公文附件.rtf'
  );
  assert.equal(rtfRes.ok, true);
  assert.equal(rtfRes.parserType, 'rtf');
  assert.match(rtfRes.previewText, /校務/);

  // 圖片檔案 → binary_fallback 友善草稿
  const imgRes = parseUploadedFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), '教室鑰匙配置圖.png', 'image/png');
  assert.equal(imgRes.ok, true);
  assert.equal(imgRes.parserType, 'binary_fallback');
  assert.equal(imgRes.suggestedTasks.length, 1);
  assert.match(imgRes.suggestedTasks[0].title, /教室鑰匙配置圖\.png/);
});

// ============================================================
// 6. ZIP Bomb 防護驗證
// ============================================================
test('file-parser: 應嚴格攔截 ZIP Bomb（偽造大尺寸或超量 entries）', () => {
  // 1) 宣告解壓大小超過 25MB
  const fakeHugeZip = buildZipBuffer([
    { name: 'word/document.xml', data: '<w:document/>', overrideUncompressedSize: 30 * 1024 * 1024 }
  ]);
  const res1 = parseUploadedFile(fakeHugeZip, 'bomb.docx');
  assert.equal(res1.ok, false);
  assert.match(res1.error, /安全上限|異常/);

  // 2) 超過 500 個 entries
  const manyEntries = Array.from({ length: 505 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
  const manyZip = buildZipBuffer(manyEntries, { compress: false });
  const res2 = parseUploadedFile(manyZip, 'too-many.docx');
  assert.equal(res2.ok, false);
  assert.match(res2.error, /安全上限|異常/);

  // 3) 謊報檔頭為 100 bytes 但實際 deflate 解壓超過 25MB 的真 ZIP Bomb
  const hugeZeros = Buffer.alloc(26 * 1024 * 1024, 0x41);
  const realBombZip = buildZipBuffer([
    { name: 'word/document.xml', data: hugeZeros, overrideUncompressedSize: 100 }
  ]);
  const res3 = parseUploadedFile(realBombZip, 'stealth-bomb.docx');
  assert.equal(res3.ok, false);
  assert.match(res3.error, /安全上限|異常/);
});

// ============================================================
// 7. 無上限交接項目（>600 筆）與組別附件 CRUD 驗證
// ============================================================
test('db + file-parser: 單一處組交接項目不限數量（驗證 650 筆解析、批次寫入與附件 CRUD）', () => {
  const lines = Array.from({ length: 650 }, (_, i) => `${i + 1}. 交接清冊項目編號 ${i + 1} 檔案移交`);
  const tasks = generateTasksFromText(lines.join('\n'), '全學年大清冊.txt');
  assert.equal(tasks.length, 650, 'generateTasksFromText 絕不可截斷超過 500 筆的項目');

  const db = createDatabase(':memory:');
  const uid = 'unit-acad-teaching';

  // 清空後一次批次寫入 650 筆
  assert.equal(db.applyPresetToUnit(uid, 'empty').ok, true);
  const batchRes = db.addTasksBatch(uid, tasks);
  assert.equal(batchRes.ok, true);
  assert.equal(batchRes.addedCount, 650);
  assert.equal(batchRes.addedTasks.length, 650);
  assert.equal(batchRes.unit.tasks.length, 650);
  assert.equal(new Set(batchRes.unit.tasks.map((t) => t.id)).size, 650);

  // 附件 CRUD 驗證
  const attRes = db.addAttachment(uid, {
    originalName: '全學年大清冊.txt',
    storedName: 'stored_12345.txt',
    mimeType: 'text/plain',
    size: 20480,
    ext: '.txt',
    parserType: 'text',
    generatedCount: 650,
    uploadedBy: '林系統管理員'
  });
  assert.equal(attRes.ok, true);
  assert.ok(attRes.attachment.id);
  assert.equal(attRes.unit.attachments.length, 1);

  const fetched = db.getAttachment(uid, attRes.attachment.id);
  assert.ok(fetched);
  assert.equal(fetched.originalName, '全學年大清冊.txt');

  // 備份與還原應完整保留 650 筆項目與附件紀錄
  const backupJson = db.exportSchoolBackup();
  const db2 = createDatabase(':memory:');
  const restoreRes = db2.restoreSchoolBackup(backupJson);
  assert.equal(restoreRes.ok, true);
  const restoredUnit = db2.getUnitById(uid);
  assert.equal(restoredUnit.tasks.length, 650);
  assert.equal(restoredUnit.attachments.length, 1);

  // 刪除附件
  const delRes = db.deleteAttachment(uid, attRes.attachment.id);
  assert.equal(delRes.ok, true);
  assert.equal(delRes.removed.storedName, 'stored_12345.txt');
  assert.equal(db.getAttachment(uid, attRes.attachment.id), null);
});

// ============================================================
// 8. v2.1 安全審查回歸測試（Critical #1 / High #2,#3,#4 / Medium #5,#6,#8 / Low #10）
// ============================================================
test('[Critical #1 & High #4 回歸] .xlsx 超大欄位座標防 OOM 與自閉合樣式儲存格不吞併下一格', () => {
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>項目名稱</t></si>
      <si><t>備註</t></si>
      <si><t>正常B欄資料</t></si>
      <si><t>第二列正常資料</t></si>
    </sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1">
          <c r="A1" t="s"><v>0</v></c>
          <c r="B1" t="s"><v>1</v></c>
        </row>
        <row r="2">
          <c r="A2" s="2"/>
          <c r="B2" t="s"><v>2</v></c>
          <c r="ZZZZZZZ2" t="s"><v>3</v></c>
        </row>
        <row r="3">
          <c r="A3" t="s"><v>3</v></c>
          <c r="B3" s="5"/>
        </row>
      </sheetData>
    </worksheet>`;

  const xlsxBuf = buildZipBuffer([
    { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1Xml }
  ]);

  const res = parseUploadedFile(xlsxBuf, '自閉合與極端座標.xlsx');
  assert.equal(res.ok, true);
  assert.equal(res.parserType, 'xlsx');
  assert.equal(res.suggestedTasks.length, 2);
  // A2 自閉合不應吞併 B2，且 B2 應精準對應 B1 表頭「備註」
  assert.match(res.suggestedTasks[0].title, /備註：正常B欄資料/);
  assert.match(res.suggestedTasks[1].title, /第二列正常資料/);
});

test('[High #2 回歸] 畸形未閉合 PDF / HTML / RTF 必須線性時間完成（防 ReDoS）', () => {
  // 1) 大量未閉合 '[' 的畸形 PDF（若用回溯正則會極慢）
  const nastyPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< >>\nstream\nBT\n' +
      '['.repeat(25000) +
      ' (Safe Item After Evil Brackets) Tj\nET\nendstream\nendobj\n%%EOF',
    'latin1'
  );
  const t0 = Date.now();
  const pdfRes = parseUploadedFile(nastyPdf, 'malformed.pdf');
  const pdfMs = Date.now() - t0;
  assert.equal(pdfRes.ok, true);
  assert.ok(pdfMs < 1000, `畸形 PDF 解析應在 1 秒內完成，實際：${pdfMs}ms`);
  assert.match(pdfRes.previewText, /Safe Item After Evil Brackets/);

  // 2) 大量未閉合 <script> 的畸形 HTML
  const nastyHtml = Buffer.from(
    '<script>'.repeat(15000) + '<body><p>正常交接內容</p></body>',
    'utf8'
  );
  const t1 = Date.now();
  const htmlRes = parseUploadedFile(nastyHtml, 'malformed.html');
  const htmlMs = Date.now() - t1;
  assert.equal(htmlRes.ok, true);
  assert.ok(htmlMs < 1000, `畸形 HTML 解析應在 1 秒內完成，實際：${htmlMs}ms`);

  // 3) 深層未閉合群組的畸形 RTF
  const nastyRtf = Buffer.from('{\\rtf1 ' + '{\\fonttbl '.repeat(8000) + 'Handover}', 'latin1');
  const t2 = Date.now();
  const rtfRes = parseUploadedFile(nastyRtf, 'malformed.rtf');
  const rtfMs = Date.now() - t2;
  assert.equal(rtfRes.ok, true);
  assert.ok(rtfMs < 1000, `畸形 RTF 解析應在 1 秒內完成，實際：${rtfMs}ms`);
});

test('[Medium #5 回歸] 尾端句點／空白可執行檔繞過（payload.exe.）與新增副檔名黑名單攔截', () => {
  for (const evil of [
    'payload.exe.',
    'payload.exe. . ',
    'script.mjs',
    'mod.cjs',
    'shortcut.lnk',
    'registry.reg',
    'archive.jar',
    'trojan.BAT...'
  ]) {
    assert.equal(isBlockedExecutable(evil), true, `應封鎖繞過檔名：${evil}`);
    const res = parseUploadedFile(Buffer.from('test'), evil);
    assert.equal(res.ok, false);
  }
  assert.equal(sanitizeFilename('正常文件.docx...  '), '正常文件.docx');
});

test('[High #3 & Medium #6 回歸] 附件應保留 fileTypeLabel、兼容 sizeBytes/extractedCount 並封鎖路徑遍歷 storedName', () => {
  const db = createDatabase(':memory:');
  const uid = 'unit-acad-teaching';

  // 封鎖非法 storedName（含 ../ 或斜線）
  const badPath1 = db.addAttachment(uid, {
    originalName: '名單.docx',
    storedName: '../school-db.json'
  });
  assert.equal(badPath1.ok, false);

  const badPath2 = db.addAttachment(uid, {
    originalName: '名單.docx',
    storedName: 'sub/dir/file.docx'
  });
  assert.equal(badPath2.ok, false);

  // 保留 fileTypeLabel 並兼容 sizeBytes / extractedCount
  const okAtt = db.addAttachment(uid, {
    originalName: '教務課表.xlsx',
    storedName: 'att_2026_abc.xlsx',
    fileTypeLabel: 'Excel 試算表',
    sizeBytes: 4096,
    extractedCount: 18,
    ext: '.xlsx',
    parserType: 'xlsx',
    uploadedBy: '林系統管理員'
  });
  assert.equal(okAtt.ok, true);
  assert.equal(okAtt.attachment.fileTypeLabel, 'Excel 試算表');
  assert.equal(okAtt.attachment.size, 4096);
  assert.equal(okAtt.attachment.generatedCount, 18);
});

test('[Low #10 回歸] .docx 段落內 <w:br/> 換行保留與深層巢狀 JSON 保護', () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:r><w:t>第一項：教室鑰匙點交</w:t><w:br/><w:t>第二項：冷氣卡餘額核對</w:t></w:r>
        </w:p>
      </w:body>
    </w:document>`;
  const docxRes = parseUploadedFile(
    buildZipBuffer([{ name: 'word/document.xml', data: docXml }]),
    '段落換行測試.docx'
  );
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.suggestedTasks.length, 2, '段落內 <w:br/> 應切分為 2 筆獨立項目');
  assert.match(docxRes.suggestedTasks[0].title, /教室鑰匙點交/);
  assert.match(docxRes.suggestedTasks[1].title, /冷氣卡餘額核對/);

  // 構造 40 層深層巢狀 JSON，應安全截斷不爆堆疊
  let nested = { leaf: '最底層項目' };
  for (let i = 0; i < 40; i += 1) {
    nested = { level: nested };
  }
  const deepRes = parseUploadedFile(Buffer.from(JSON.stringify(nested), 'utf8'), 'deep.json');
  assert.equal(deepRes.ok, true);
});

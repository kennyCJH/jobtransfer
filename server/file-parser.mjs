/**
 * 校園交接通 v2.1 — 零依賴各式檔案自動辨識與交接項目編寫引擎
 * 僅使用 Node.js 內建模組（node:zlib、TextDecoder），零外部 npm 套件。
 * 支援格式：.docx、.xlsx、.pptx、.odt、.ods、.odp、.pdf、.csv/.tsv（UTF-8 與 Big5）、
 *           .txt/.md/.html/.xml/.json/.rtf、圖片與一般附件（優雅降級為草稿）。
 * 安全防護：攔截高危可執行檔、20MB 單檔上限、ZIP Bomb 雙層防護（entries 上限 500 + 解壓上限 25MB）。
 */
import zlib from 'node:zlib';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20MB

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 25 * 1024 * 1024; // 25MB
const MAX_PDF_INFLATE_BYTES = 25 * 1024 * 1024;
const MAX_XLSX_COL_INDEX = 200;
const MAX_CMAP_ENTRIES = 65536;
const MAX_JSON_DEPTH = 24;
const PREVIEW_MAX_CHARS = 600;

const BLOCKED_EXECUTABLES = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.mjs',
  '.cjs',
  '.jse',
  '.wsf',
  '.wsh',
  '.scr',
  '.pif',
  '.dll',
  '.sh',
  '.hta',
  '.lnk',
  '.reg',
  '.jar'
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.ico', '.tif', '.tiff', '.heic']);

function toSafeString(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function getExtension(filename) {
  const safe = toSafeString(filename).trim();
  // 先移除 Windows 尾端空白與句點，徹底防止 payload.exe. 繞過副檔名檢查
  const base = (safe.split(/[\\/]/).pop() || '').replace(/[\s.]+$/, '');
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === base.length - 1) {
    return '';
  }
  return base.slice(lastDot).toLowerCase();
}

/**
 * 檢查是否為高危可執行檔副檔名
 * @param {string} filename
 * @returns {boolean}
 */
export function isBlockedExecutable(filename) {
  const ext = getExtension(filename);
  return BLOCKED_EXECUTABLES.has(ext);
}

/**
 * 清理上傳檔名（移除路徑遍歷、控制字元、尾端句點與危險符號，保留中文檔名與副檔名）
 * @param {string} filename
 * @returns {string}
 */
export function sanitizeFilename(filename) {
  const raw = toSafeString(filename).trim();
  if (!raw) return 'unnamed_file';

  // 只取最後一段檔名，杜絕 ../ 或 C:\ 路徑遍歷
  const base = raw.split(/[\\/]/).pop() || '';
  // 移除控制字元
  let cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '');
  // 危險符號替換為底線
  cleaned = cleaned.replace(/[<>:"/\\|?*]/g, '_');
  // 防止開頭連續點號與尾端空白／句點繞過
  cleaned = cleaned.replace(/^\.+/, '').replace(/[\s.]+$/, '').trim();

  if (!cleaned) {
    return 'unnamed_file';
  }

  // 限制最大長度同時保留副檔名
  if (cleaned.length > 160) {
    const ext = getExtension(cleaned);
    const stemMax = Math.max(1, 160 - ext.length);
    cleaned = cleaned.slice(0, stemMax) + ext;
  }

  return cleaned;
}

/**
 * 解碼文字 Buffer（自動辨識 UTF-8 BOM、UTF-8 與台灣常用 Big5）
 */
function decodeTextBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return '';
  }
  // 去除 UTF-8 BOM
  let slice = buffer;
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    slice = buffer.subarray(3);
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    try {
      return new TextDecoder('utf-16le').decode(buffer.subarray(2));
    } catch {
      // fallback
    }
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be').decode(buffer.subarray(2));
    } catch {
      // fallback
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice);
  } catch {
    try {
      return new TextDecoder('big5').decode(slice);
    } catch {
      return new TextDecoder('utf-8').decode(slice);
    }
  }
}

/**
 * 解碼常見 XML / HTML 命名實體與數值實體
 */
function decodeXmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      if (Number.isNaN(code) || code <= 0 || code > 0x10ffff) return '';
      try {
        return String.fromCodePoint(code);
      } catch {
        return '';
      }
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      if (Number.isNaN(code) || code <= 0 || code > 0x10ffff) return '';
      try {
        return String.fromCodePoint(code);
      } catch {
        return '';
      }
    });
}

// ============================================================
// 安全 ZIP 解析器（支援 Store=0 與 Deflate=8，雙層防 ZIP Bomb）
// ============================================================
function readZipEntries(buffer, filterFn = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('ZIP_INVALID');
  }

  // 從尾端搜尋 EOCD signature (0x06054b50)
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let pos = buffer.length - 22; pos >= minOffset; pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP_INVALID');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('ZIP_BOMB_ENTRIES');
  }
  if (centralDirOffset + centralDirSize > buffer.length) {
    throw new Error('ZIP_INVALID');
  }

  const entriesMeta = [];
  let cursor = centralDirOffset;
  let declaredTotal = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('ZIP_INVALID');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buffer.length) {
      throw new Error('ZIP_INVALID');
    }
    const name = buffer.subarray(cursor + 46, nameEnd).toString('utf8');

    // 第一道防線：宣告的解壓總大小超標立即攔截
    declaredTotal += uncompressedSize;
    if (uncompressedSize > MAX_ZIP_TOTAL_UNCOMPRESSED || declaredTotal > MAX_ZIP_TOTAL_UNCOMPRESSED) {
      throw new Error('ZIP_BOMB_SIZE');
    }

    entriesMeta.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  const files = new Map();
  let actualTotalUncompressed = 0;

  for (const meta of entriesMeta) {
    if (filterFn && !filterFn(meta.name)) {
      continue;
    }
    if (meta.localHeaderOffset + 30 > buffer.length) {
      throw new Error('ZIP_INVALID');
    }
    if (buffer.readUInt32LE(meta.localHeaderOffset) !== 0x04034b50) {
      throw new Error('ZIP_INVALID');
    }
    const localNameLen = buffer.readUInt16LE(meta.localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(meta.localHeaderOffset + 28);
    const dataStart = meta.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > buffer.length) {
      throw new Error('ZIP_INVALID');
    }

    const compSlice = buffer.subarray(dataStart, dataEnd);
    const remainingBudget = MAX_ZIP_TOTAL_UNCOMPRESSED - actualTotalUncompressed;
    if (remainingBudget <= 0) {
      throw new Error('ZIP_BOMB_SIZE');
    }

    let contentBuf;
    if (meta.method === 0) {
      if (compSlice.length > remainingBudget) {
        throw new Error('ZIP_BOMB_SIZE');
      }
      contentBuf = Buffer.from(compSlice);
    } else if (meta.method === 8) {
      try {
        // 第二道防線：真正 inflate 時強制 maxOutputLength，防範偽造檔頭的 ZIP Bomb
        contentBuf = zlib.inflateRawSync(compSlice, { maxOutputLength: remainingBudget });
      } catch (err) {
        if (err && err.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error('ZIP_BOMB_SIZE');
        }
        throw new Error('ZIP_INVALID');
      }
    } else {
      continue;
    }

    actualTotalUncompressed += contentBuf.length;
    if (actualTotalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED) {
      throw new Error('ZIP_BOMB_SIZE');
    }
    files.set(meta.name, contentBuf);
  }

  return files;
}

// ============================================================
// 各式檔案解析器
// ============================================================

/** 1. DOCX 解析（保留段落與表格列結構） */
function parseDocx(buffer) {
  const files = readZipEntries(buffer, (name) => name === 'word/document.xml');
  const xmlBuf = files.get('word/document.xml');
  if (!xmlBuf) {
    return { text: '', tableBlocks: [] };
  }
  const xml = xmlBuf.toString('utf8');
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i);
  const body = bodyMatch ? bodyMatch[1] : xml;

  const extractParagraphText = (pXml) => {
    const parts = [];
    const pieceRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(br|cr|tab)\b[^>]*\/>/gi;
    let m;
    while ((m = pieceRegex.exec(pXml)) !== null) {
      if (m[1] !== undefined) {
        parts.push(decodeXmlEntities(m[1]));
      } else if (m[2]) {
        const tag = m[2].toLowerCase();
        parts.push(tag === 'tab' ? '\t' : '\n');
      }
    }
    return parts.join('').trim();
  };

  // 掃描頂層 <w:tbl> 與表格外的 <w:p>，保持文件順序
  const lines = [];
  const tokenRegex = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi;
  let token;
  while ((token = tokenRegex.exec(body)) !== null) {
    const block = token[0];
    if (/^<w:tbl\b/i.test(block)) {
      const trRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi;
      let tr;
      const rows = [];
      while ((tr = trRegex.exec(block)) !== null) {
        const tcRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi;
        let tc;
        const cells = [];
        while ((tc = tcRegex.exec(tr[1])) !== null) {
          const pRegex = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi;
          let pm;
          const cellLines = [];
          while ((pm = pRegex.exec(tc[1])) !== null) {
            const pt = extractParagraphText(pm[0]);
            if (pt) cellLines.push(pt);
          }
          cells.push(cellLines.join(' ').trim());
        }
        if (cells.some((c) => c.length > 0)) {
          rows.push(cells);
        }
      }
      formatTableRowsIntoLines(rows, lines);
    } else {
      const pText = extractParagraphText(block);
      if (pText) {
        lines.push(pText);
      }
    }
  }

  return { text: lines.join('\n') };
}

/** 將二維表格列整理為結構化文字行（若有表頭自動以「表頭：值」呈現） */
function formatTableRowsIntoLines(rows, outputLines) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  if (rows.length === 1) {
    const joined = rows[0].filter(Boolean).join(' ｜ ');
    if (joined) outputLines.push(joined);
    return;
  }

  const headerRow = rows[0].map((c) => toSafeString(c).trim());
  const nonEmptyHeaders = headerRow.filter(Boolean);
  const useHeader = nonEmptyHeaders.length >= 2;

  for (let r = useHeader ? 1 : 0; r < rows.length; r += 1) {
    const row = rows[r];
    if (!row.some((c) => toSafeString(c).trim().length > 0)) {
      continue;
    }
    if (useHeader) {
      const pairs = [];
      for (let c = 0; c < row.length; c += 1) {
        const val = toSafeString(row[c]).trim();
        if (!val) continue;
        const h = headerRow[c] || '';
        pairs.push(h ? `${h}：${val}` : val);
      }
      if (pairs.length > 0) {
        outputLines.push(pairs.join(' ｜ '));
      }
    } else {
      outputLines.push(row.map((c) => toSafeString(c).trim()).filter(Boolean).join(' ｜ '));
    }
  }
}

/** 2. XLSX 解析（sharedStrings + 所有工作表排序 + 表頭配對 + 防超大欄座標 OOM） */
function colLettersToIndex(letters) {
  if (!letters || letters.length > 3 || !/^[A-Z]+$/.test(letters)) {
    return -1;
  }
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  const zeroBased = idx - 1;
  if (zeroBased < 0 || zeroBased > MAX_XLSX_COL_INDEX) {
    return -1;
  }
  return zeroBased;
}

function parseXlsx(buffer) {
  const files = readZipEntries(
    buffer,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)
  );

  const sharedStrings = [];
  const ssBuf = files.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let siMatch;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tMatch;
      const parts = [];
      while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
        parts.push(decodeXmlEntities(tMatch[1]));
      }
      sharedStrings.push(parts.join(''));
    }
  }

  const sheetNames = Array.from(files.keys())
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = parseInt((a.match(/sheet(\d+)\.xml/i) || [])[1] || '0', 10);
      const nb = parseInt((b.match(/sheet(\d+)\.xml/i) || [])[1] || '0', 10);
      return na - nb;
    });

  const outputLines = [];
  for (const sheetName of sheetNames) {
    const xml = files.get(sheetName).toString('utf8');
    const rows = [];
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(xml)) !== null) {
      const rowCells = [];
      // 支援自閉合空白樣式儲存格（如 <c r="A2" s="2"/>），避免吞併下一格
      const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let cellMatch;
      let sequentialCol = 0;
      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1] || '';
        const inner = cellMatch[2];
        const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
        const colIndex = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : sequentialCol;
        if (colIndex < 0 || colIndex > MAX_XLSX_COL_INDEX) {
          continue;
        }
        sequentialCol = colIndex + 1;

        let val = '';
        if (inner !== undefined) {
          const typeMatch = attrs.match(/\bt="([^"]+)"/i);
          const cellType = typeMatch ? typeMatch[1] : '';

          if (cellType === 's') {
            const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
            const idx = vMatch ? parseInt(vMatch[1].trim(), 10) : -1;
            val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
          } else if (cellType === 'inlineStr') {
            const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
            let tm;
            const parts = [];
            while ((tm = tRegex.exec(inner)) !== null) {
              parts.push(decodeXmlEntities(tm[1]));
            }
            val = parts.join('');
          } else if (cellType === 'b') {
            const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
            val = vMatch && vMatch[1].trim() === '1' ? '是' : '否';
          } else {
            const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
            val = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          }
        }

        while (rowCells.length <= colIndex) {
          rowCells.push('');
        }
        rowCells[colIndex] = val.trim();
      }
      if (rowCells.some((c) => c.length > 0)) {
        rows.push(rowCells);
      }
    }
    formatTableRowsIntoLines(rows, outputLines);
  }

  return { text: outputLines.join('\n') };
}

/** 3. PPTX 解析（依投影片順序抽取文字） */
function parsePptx(buffer) {
  const files = readZipEntries(buffer, (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
  const slideNames = Array.from(files.keys()).sort((a, b) => {
    const na = parseInt((a.match(/slide(\d+)\.xml/i) || [])[1] || '0', 10);
    const nb = parseInt((b.match(/slide(\d+)\.xml/i) || [])[1] || '0', 10);
    return na - nb;
  });

  const lines = [];
  for (const name of slideNames) {
    const xml = files.get(name).toString('utf8');
    const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
    let pm;
    while ((pm = pRegex.exec(xml)) !== null) {
      const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
      let tm;
      const parts = [];
      while ((tm = tRegex.exec(pm[1])) !== null) {
        parts.push(decodeXmlEntities(tm[1]));
      }
      const line = parts.join('').trim();
      if (line) lines.push(line);
    }
  }

  return { text: lines.join('\n') };
}

/** 4. ODF (.odt / .ods / .odp) 解析（台灣學校公文標準格式） */
function parseOdf(buffer, ext) {
  const files = readZipEntries(buffer, (name) => name === 'content.xml');
  const xmlBuf = files.get('content.xml');
  if (!xmlBuf) {
    return { text: '' };
  }
  const xml = xmlBuf.toString('utf8');

  const extractOdfParagraphs = (fragment) => {
    const pRegex = /<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/gi;
    const out = [];
    let pm;
    while ((pm = pRegex.exec(fragment)) !== null) {
      const clean = decodeXmlEntities(
        pm[1]
          .replace(/<text:tab\b[^>]*\/>/gi, '\t')
          .replace(/<text:line-break\b[^>]*\/>/gi, '\n')
          .replace(/<text:s\b[^>]*\/>/gi, ' ')
          .replace(/<[^>]+>/g, '')
      ).trim();
      if (clean) out.push(clean);
    }
    return out;
  };

  const extractOdfTable = (tableXml) => {
    const rows = [];
    const rowRegex = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/gi;
    let rm;
    while ((rm = rowRegex.exec(tableXml)) !== null) {
      const cells = [];
      const cellRegex = /<table:table-cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/gi;
      let cm;
      while ((cm = cellRegex.exec(rm[1])) !== null) {
        const attrs = cm[1] || '';
        const body = cm[2] || '';
        const repMatch = attrs.match(/table:number-columns-repeated="(\d+)"/i);
        const repeat = repMatch ? Math.min(parseInt(repMatch[1], 10) || 1, 50) : 1;
        const text = extractOdfParagraphs(body).join(' ').trim();
        if (!text && repeat > 10) {
          // 忽略尾端大量重複空白欄
          continue;
        }
        for (let r = 0; r < repeat; r += 1) {
          cells.push(text);
        }
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }
    return rows;
  };

  const lines = [];
  if (ext === '.ods') {
    const tblRegex = /<table:table\b[^>]*>[\s\S]*?<\/table:table>/gi;
    let tm;
    while ((tm = tblRegex.exec(xml)) !== null) {
      formatTableRowsIntoLines(extractOdfTable(tm[0]), lines);
    }
    return { text: lines.join('\n') };
  }

  // .odt / .odp：保持表格與段落順序
  const tokenRegex = /<table:table\b[^>]*>[\s\S]*?<\/table:table>|<text:(?:p|h)\b[^>]*>[\s\S]*?<\/text:(?:p|h)>/gi;
  let tk;
  while ((tk = tokenRegex.exec(xml)) !== null) {
    const block = tk[0];
    if (/^<table:table\b/i.test(block)) {
      formatTableRowsIntoLines(extractOdfTable(block), lines);
    } else {
      const pList = extractOdfParagraphs(block);
      for (const p of pList) lines.push(p);
    }
  }
  return { text: lines.join('\n') };
}

/** 5. CSV / TSV 解析（支援 UTF-8、Big5 與完整引號跳脫） */
function parseDelimitedText(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseCsv(buffer, ext) {
  const text = decodeTextBuffer(buffer);
  const delimiter = ext === '.tsv' ? '\t' : ',';
  const rows = parseDelimitedText(text, delimiter);
  const lines = [];
  formatTableRowsIntoLines(rows, lines);
  return { text: lines.join('\n') };
}

/** 6. PDF 解析（支援未壓縮與 FlateDecode 串流 + ToUnicode CMap UTF-16BE 中文解碼） */
function decodeUtf16BeHex(hexStr) {
  const clean = hexStr.replace(/\s+/g, '');
  if (clean.length < 2) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  if (padded.length % 4 === 0) {
    let out = '';
    for (let i = 0; i < padded.length; i += 4) {
      const code = parseInt(padded.slice(i, i + 4), 16);
      if (!Number.isNaN(code) && code > 0) {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }
  return Buffer.from(padded, 'hex').toString('latin1');
}

function parseToUnicodeCMap(streamText, cmapMap) {
  if (cmapMap.size >= MAX_CMAP_ENTRIES) {
    return;
  }
  if (!streamText.includes('beginbfchar') && !streamText.includes('beginbfrange')) {
    return;
  }

  // 線性掃描 beginbfchar ... endbfchar（防 ReDoS 與記憶體上限 65536）
  let pos = 0;
  while (cmapMap.size < MAX_CMAP_ENTRIES) {
    const startIdx = streamText.indexOf('beginbfchar', pos);
    if (startIdx === -1) break;
    const endIdx = streamText.indexOf('endbfchar', startIdx + 11);
    if (endIdx === -1) break;
    const section = streamText.slice(startIdx + 11, endIdx);
    const pairRegex = /<([0-9a-fA-F]{1,8})>\s*<([0-9a-fA-F]{1,32})>/g;
    let pm;
    while ((pm = pairRegex.exec(section)) !== null && cmapMap.size < MAX_CMAP_ENTRIES) {
      const srcHex = pm[1].toUpperCase();
      const dstStr = decodeUtf16BeHex(pm[2]);
      if (dstStr) {
        cmapMap.set(srcHex, dstStr);
      }
    }
    pos = endIdx + 9;
  }

  // 線性掃描 beginbfrange ... endbfrange（限制 hex 長度 <= 8、單區段 <= 2048、總表 <= 65536）
  pos = 0;
  while (cmapMap.size < MAX_CMAP_ENTRIES) {
    const startIdx = streamText.indexOf('beginbfrange', pos);
    if (startIdx === -1) break;
    const endIdx = streamText.indexOf('endbfrange', startIdx + 12);
    if (endIdx === -1) break;
    const section = streamText.slice(startIdx + 12, endIdx);
    const rangeRegex = /<([0-9a-fA-F]{1,8})>\s*<([0-9a-fA-F]{1,8})>\s*<([0-9a-fA-F]{1,8})>/g;
    let rm;
    while ((rm = rangeRegex.exec(section)) !== null && cmapMap.size < MAX_CMAP_ENTRIES) {
      const start = parseInt(rm[1], 16);
      const end = parseInt(rm[2], 16);
      const dstStart = parseInt(rm[3], 16);
      if (Number.isNaN(start) || Number.isNaN(end) || Number.isNaN(dstStart) || end < start) {
        continue;
      }
      const padLen = rm[1].length;
      const span = Math.min(end - start, 2048);
      for (let i = 0; i <= span && cmapMap.size < MAX_CMAP_ENTRIES; i += 1) {
        const srcHex = (start + i).toString(16).toUpperCase().padStart(padLen, '0');
        const dstCode = dstStart + i;
        if (dstCode > 0 && dstCode <= 0xffff) {
          cmapMap.set(srcHex, String.fromCharCode(dstCode));
        }
      }
    }
    pos = endIdx + 10;
  }
}

function decodePdfLiteralString(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') {
        bytes.push(10);
        i += 1;
      } else if (next === 'r') {
        bytes.push(13);
        i += 1;
      } else if (next === 't') {
        bytes.push(9);
        i += 1;
      } else if (next === 'b') {
        bytes.push(8);
        i += 1;
      } else if (next === 'f') {
        bytes.push(12);
        i += 1;
      } else if (next === '(' || next === ')' || next === '\\') {
        bytes.push(next.charCodeAt(0));
        i += 1;
      } else if (/[0-7]/.test(next)) {
        let oct = next;
        if (/[0-7]/.test(raw[i + 2] || '')) {
          oct += raw[i + 2];
          if (/[0-7]/.test(raw[i + 3] || '')) {
            oct += raw[i + 3];
          }
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
      } else {
        i += 1;
      }
    } else {
      bytes.push(raw.charCodeAt(i) & 0xff);
    }
  }
  const buf = Buffer.from(bytes);
  // 若為 UTF-16BE BOM
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be').decode(buf.subarray(2));
    } catch {
      return buf.toString('latin1');
    }
  }
  return decodeTextBuffer(buf);
}

function decodePdfHexString(hexRaw, cmapMap) {
  const hex = hexRaw.replace(/\s+/g, '').toUpperCase();
  if (!hex) return '';

  // 優先使用 ToUnicode CMap（4-hex / 2-hex 雙重支援）
  if (cmapMap.size > 0) {
    let out = '';
    let matched = 0;
    const step = hex.length % 4 === 0 ? 4 : 2;
    for (let i = 0; i < hex.length; i += step) {
      const chunk = hex.slice(i, i + step);
      if (cmapMap.has(chunk)) {
        out += cmapMap.get(chunk);
        matched += 1;
      }
    }
    if (matched > 0) {
      return out;
    }
  }

  // 若含 UTF-16BE BOM
  if (hex.startsWith('FEFF') && hex.length >= 8) {
    return decodeUtf16BeHex(hex.slice(4));
  }

  // 回退為 ASCII / UTF-8
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const buf = Buffer.from(padded, 'hex');
  const decoded = decodeTextBuffer(buf);
  return decoded.replace(/[^\x20-\x7e\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\s]/g, '');
}

/**
 * 單趟 O(N) 線性掃描 PDF 內容串流中的 BT...ET 文字（徹底杜絕 ReDoS 回溯）
 */
function extractTextFromPdfContent(contentText, cmapMap) {
  const lines = [];
  const len = contentText.length;
  let cursor = 0;

  while (cursor < len) {
    const btIdx = contentText.indexOf('BT', cursor);
    if (btIdx === -1) break;
    // 確認 BT 前後為空白或邊界
    const beforeBt = btIdx === 0 ? ' ' : contentText[btIdx - 1];
    const afterBt = btIdx + 2 < len ? contentText[btIdx + 2] : ' ';
    if (/[A-Za-z0-9]/.test(beforeBt) || /[A-Za-z0-9]/.test(afterBt)) {
      cursor = btIdx + 2;
      continue;
    }

    const etIdx = contentText.indexOf('ET', btIdx + 2);
    if (etIdx === -1) break;

    let i = btIdx + 2;
    let lastScalarText = '';
    let inArray = false;
    let arrayPieces = '';
    let lastArrayText = '';
    let currentLine = '';

    const pushPiece = (piece) => {
      if (piece && piece.trim()) {
        if (currentLine) {
          lines.push(currentLine.trim());
        }
        currentLine = piece;
      }
    };

    while (i < etIdx) {
      const ch = contentText[i];

      // 1. PDF 括號字串 (...)（支援轉義與巢狀括號，單趟 O(N)）
      if (ch === '(') {
        let depth = 1;
        let j = i + 1;
        while (j < etIdx && depth > 0) {
          const c = contentText[j];
          if (c === '\\') {
            j += 2;
            continue;
          }
          if (c === '(') depth += 1;
          else if (c === ')') depth -= 1;
          j += 1;
        }
        const rawInner = contentText.slice(i + 1, depth === 0 ? j - 1 : j);
        const decoded = decodePdfLiteralString(rawInner);
        if (inArray) {
          arrayPieces += decoded;
        } else {
          lastScalarText = decoded;
        }
        i = j;
        continue;
      }

      // 2. PDF 十六進位字串 <HEX>（排除字典 <<）
      if (ch === '<') {
        if (contentText[i + 1] === '<') {
          i += 2;
          continue;
        }
        const closeIdx = contentText.indexOf('>', i + 1);
        if (closeIdx === -1 || closeIdx >= etIdx) {
          i += 1;
          continue;
        }
        const hexRaw = contentText.slice(i + 1, closeIdx);
        const decoded = decodePdfHexString(hexRaw, cmapMap);
        if (inArray) {
          arrayPieces += decoded;
        } else {
          lastScalarText = decoded;
        }
        i = closeIdx + 1;
        continue;
      }

      // 3. TJ 陣列開關（單趟線性，遇到重複未閉合 '[' 絕不回溯）
      if (ch === '[') {
        inArray = true;
        arrayPieces = '';
        i += 1;
        continue;
      }
      if (ch === ']') {
        inArray = false;
        lastArrayText = arrayPieces;
        arrayPieces = '';
        i += 1;
        continue;
      }

      // 4. 文字繪製運算子 Tj / TJ / ' / "
      if (ch === 'T' && i + 1 < etIdx) {
        const next = contentText[i + 1];
        const after = i + 2 < etIdx ? contentText[i + 2] : ' ';
        if (next === 'j' && !/[A-Za-z0-9]/.test(after)) {
          // 若前面有未閉合 '[' 但直接出現 (...) Tj，仍可從 arrayPieces 救回文字
          pushPiece(lastScalarText || arrayPieces);
          lastScalarText = '';
          arrayPieces = '';
          inArray = false;
          i += 2;
          continue;
        }
        if (next === 'J' && !/[A-Za-z0-9]/.test(after)) {
          pushPiece(lastArrayText);
          lastArrayText = '';
          i += 2;
          continue;
        }
      }

      if (ch === "'" || ch === '"') {
        pushPiece(lastScalarText || arrayPieces);
        lastScalarText = '';
        arrayPieces = '';
        inArray = false;
        i += 1;
        continue;
      }

      i += 1;
    }

    if (currentLine.trim()) {
      lines.push(currentLine.trim());
    }
    cursor = etIdx + 2;
  }

  return lines;
}

function parsePdf(buffer) {
  const latin = buffer.toString('latin1');
  if (!latin.includes('%PDF-')) {
    return { text: '', isEncrypted: false };
  }
  const isEncrypted = /\/Encrypt\b/.test(latin);

  const decodedStreams = [];
  let cursor = 0;
  let totalInflated = 0;

  while (cursor < buffer.length) {
    const streamPos = buffer.indexOf('stream', cursor, 'latin1');
    if (streamPos === -1) break;

    // 確認 stream 後方緊接 \r\n 或 \n
    let dataStart = streamPos + 6;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (buffer[dataStart] === 0x0a) {
      dataStart += 1;
    } else {
      cursor = streamPos + 6;
      continue;
    }

    const endStreamPos = buffer.indexOf('endstream', dataStart, 'latin1');
    if (endStreamPos === -1) break;

    // 取得 stream 之前的物件字典判斷是否為 FlateDecode
    const dictStart = Math.max(0, streamPos - 512);
    const dictStr = buffer.subarray(dictStart, streamPos).toString('latin1');
    const isFlate = /\/FlateDecode\b|\/Fl\b/.test(dictStr);

    let rawSlice = buffer.subarray(dataStart, endStreamPos);
    // 去除尾端換行
    while (rawSlice.length > 0 && (rawSlice[rawSlice.length - 1] === 0x0a || rawSlice[rawSlice.length - 1] === 0x0d)) {
      rawSlice = rawSlice.subarray(0, rawSlice.length - 1);
    }

    if (isFlate && rawSlice.length > 0) {
      const budget = MAX_PDF_INFLATE_BYTES - totalInflated;
      if (budget > 0) {
        try {
          const inflated = zlib.inflateSync(rawSlice, { maxOutputLength: budget });
          totalInflated += inflated.length;
          decodedStreams.push(inflated.toString('latin1'));
        } catch {
          try {
            const inflatedRaw = zlib.inflateRawSync(rawSlice, { maxOutputLength: budget });
            totalInflated += inflatedRaw.length;
            decodedStreams.push(inflatedRaw.toString('latin1'));
          } catch {
            // 忽略無法解壓的影像或非文字串流
          }
        }
      }
    } else if (rawSlice.length > 0 && rawSlice.length <= 2 * 1024 * 1024) {
      decodedStreams.push(rawSlice.toString('latin1'));
    }

    cursor = endStreamPos + 9;
  }

  // 第一輪：蒐集所有 ToUnicode CMap
  const cmapMap = new Map();
  for (const s of decodedStreams) {
    parseToUnicodeCMap(s, cmapMap);
  }

  // 第二輪：抽取所有 BT...ET 文字
  const allLines = [];
  for (const s of decodedStreams) {
    if (s.includes('BT') && s.includes('ET')) {
      const extracted = extractTextFromPdfContent(s, cmapMap);
      for (const l of extracted) allLines.push(l);
    }
  }

  return { text: allLines.join('\n'), isEncrypted };
}

/** 7. HTML / XML / JSON / RTF 解析（線性掃描防 ReDoS + 遞迴深度上限） */
function stripTagBlocksLinear(html, tagName) {
  const lower = html.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  const out = [];
  let cursor = 0;

  while (cursor < html.length) {
    const start = lower.indexOf(openToken, cursor);
    if (start === -1) {
      out.push(html.slice(cursor));
      break;
    }
    // 確認標籤名稱後為空白、'>' 或 '/'
    const boundary = lower[start + openToken.length] || '';
    if (boundary && !/[\s>/]/.test(boundary)) {
      out.push(html.slice(cursor, start + openToken.length));
      cursor = start + openToken.length;
      continue;
    }
    out.push(html.slice(cursor, start));
    const closeStart = lower.indexOf(closeToken, start + openToken.length);
    if (closeStart === -1) {
      // 未閉合標籤：直接結束剩餘 script/style，嚴格 O(N)
      break;
    }
    const closeEnd = lower.indexOf('>', closeStart + closeToken.length);
    if (closeEnd === -1) {
      break;
    }
    out.push('\n');
    cursor = closeEnd + 1;
  }

  return out.join('');
}

function stripHtmlCommentsLinear(html) {
  const out = [];
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf('<!--', cursor);
    if (start === -1) {
      out.push(html.slice(cursor));
      break;
    }
    out.push(html.slice(cursor, start));
    const end = html.indexOf('-->', start + 4);
    if (end === -1) {
      break;
    }
    cursor = end + 3;
  }
  return out.join('');
}

function parseHtml(buffer) {
  const raw = decodeTextBuffer(buffer);
  let cleaned = stripTagBlocksLinear(raw, 'script');
  cleaned = stripTagBlocksLinear(cleaned, 'style');
  cleaned = stripHtmlCommentsLinear(cleaned);

  const stripped = cleaned
    .replace(/<\/(?:td|th)>/gi, ' ｜ ')
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|dd|dt)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decoded = decodeXmlEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s*｜\s*$/, '').trim())
    .filter(Boolean)
    .join('\n');
  return { text: decoded };
}

function parseJsonFile(buffer, sourceFilename) {
  const raw = decodeTextBuffer(buffer);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { text: raw, directTasks: null };
  }

  // 若本身已是校園交接清冊格式（含 tasks 陣列），直接轉換為候選任務
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tasks) && parsed.tasks.length > 0) {
    const directTasks = [];
    for (const t of parsed.tasks) {
      if (!t || typeof t !== 'object') continue;
      const title = toSafeString(t.title).trim();
      if (!title) continue;
      directTasks.push({
        title,
        category: VALID_CATEGORIES.includes(t.category) ? t.category : inferCategory(`${title} ${toSafeString(t.detail)}`),
        priority: VALID_PRIORITIES.includes(t.priority) ? t.priority : inferPriority(`${title} ${toSafeString(t.detail)}`),
        status: 'todo',
        location: toSafeString(t.location).trim() || `來源檔案：${sourceFilename}`,
        detail: toSafeString(t.detail).trim()
      });
    }
    if (directTasks.length > 0) {
      const preview = directTasks.map((t) => `${t.title}${t.detail ? `（${t.detail}）` : ''}`).join('\n');
      return { text: preview, directTasks };
    }
  }

  // 一般 JSON：展開為易讀條列文字（限制最大遞迴深度 24 層防堆疊溢位）
  const lines = [];
  const flatten = (val, prefix = '', depth = 0) => {
    if (val === null || val === undefined || depth > MAX_JSON_DEPTH) return;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      const s = String(val).trim();
      if (s) lines.push(prefix ? `${prefix}：${s}` : s);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const pairs = Object.entries(item)
            .map(([k, v]) => {
              const sv = toSafeString(v).trim();
              return sv ? `${k}：${sv}` : '';
            })
            .filter(Boolean);
          if (pairs.length > 0) lines.push(pairs.join(' ｜ '));
        } else {
          flatten(item, prefix, depth + 1);
        }
      }
      return;
    }
    if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val)) {
        flatten(v, prefix ? `${prefix}／${k}` : k, depth + 1);
      }
    }
  };
  flatten(parsed, '', 0);
  return { text: lines.join('\n'), directTasks: null };
}

/** 單趟 O(N) 過濾 RTF 非正文群組（徹底移除巢狀回溯正則） */
const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'listtable',
  'listoverridetable',
  'revtbl'
]);

function stripRtfSkipGroupsLinear(raw) {
  const out = [];
  let depth = 0;
  let skipAtDepth = -1;
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < len && (raw[i + 1] === '{' || raw[i + 1] === '}' || raw[i + 1] === '\\')) {
      if (skipAtDepth === -1) {
        out.push(raw[i], raw[i + 1]);
      }
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      if (skipAtDepth === -1) {
        // 向前查看群組開頭是否為 \* 或非正文控制字
        const head = raw.slice(i + 1, i + 28);
        const destMatch = head.match(/^\s*\\(\*|[a-z]+)/i);
        if (destMatch) {
          const dest = destMatch[1].toLowerCase();
          if (dest === '*' || RTF_SKIP_DESTINATIONS.has(dest)) {
            skipAtDepth = depth;
          }
        }
      }
      if (skipAtDepth === -1) {
        out.push('{');
      }
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (skipAtDepth === depth) {
        skipAtDepth = -1;
      } else if (skipAtDepth === -1) {
        out.push('}');
      }
      if (depth > 0) depth -= 1;
      i += 1;
      continue;
    }
    if (skipAtDepth === -1) {
      out.push(ch);
    }
    i += 1;
  }

  return out.join('');
}

function parseRtf(buffer) {
  const raw = buffer.toString('latin1');
  // 單趟 O(N) 移除非正文群組
  let cleaned = stripRtfSkipGroupsLinear(raw);
  // 轉換換行控制字
  cleaned = cleaned.replace(/\\(?:par|line)\b\s?/gi, '\n').replace(/\\tab\b\s?/gi, '\t');
  // 解碼 \uN? Unicode 跳脫（支援 16-bit 負數補數）
  cleaned = cleaned.replace(/\\u(-?\d+)[?]?/g, (_, numStr) => {
    let code = parseInt(numStr, 10);
    if (Number.isNaN(code)) return '';
    if (code < 0) code += 65536;
    if (code <= 0 || code > 0xffff) return '';
    return String.fromCharCode(code);
  });
  // 解碼 \'hh 十六進位字元
  cleaned = cleaned.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  // 移除其餘控制字與大括號
  cleaned = cleaned
    .replace(/\\[a-z]+-?\d*\s?/gi, '')
    .replace(/[{}]/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { text: cleaned };
}

// ============================================================
// 智慧分類、優先級推斷與條列拆解引擎（絕不限制筆數上限）
// ============================================================
const VALID_CATEGORIES = ['系統帳號', '實體物品', '文件檔案', '例行業務', '特殊提醒'];
const VALID_PRIORITIES = ['high', 'normal', 'low'];

const CATEGORY_RULES = [
  {
    category: '特殊提醒',
    pattern: /過敏|用藥|餵藥|託藥|接送|緊急|保密|機密|高關懷|認輔|霸凌|性平|兒保|家防|停課|防災|消防|禁忌|醫療|務必|切勿|提醒|注意/
  },
  {
    category: '系統帳號',
    pattern: /系統|帳號|密碼|權限|登入|平台|網站|SSO|sso|公文系統|校務|幼生系統|特教通報|雲端|LINE|line|群組|憑證|網路|信箱/
  },
  {
    category: '實體物品',
    pattern: /鑰匙|印章|職章|關防|磁扣|遙控器|冷氣卡|隨身碟|財產|器材|教具|繪本|寢具|對講機|急救箱|電腦|平板|投影機|保險箱|設備|印表機|麥克風|背心/
  },
  {
    category: '文件檔案',
    pattern: /清冊|名冊|表單|紀錄|合約|計畫|收據|單據|發票|證書|學籍|IEP|iep|B卡|評鑑|簡章|報表|公文|核銷|結算|明細|檔案|手冊|菜單|會議|課表|座位表|輪值表/
  }
];

const HIGH_PRIORITY_PATTERN =
  /急件|緊急|必做|務必|截止|逾期|法定|24\s*小時|過敏|用藥|餵藥|託藥|接送|保密|機密|權限|鑰匙|印章|關防|零用金|消防|高關懷|班費|校安|立刻|重要|停課/;
const LOW_PRIORITY_PATTERN = /參考|備查|歷史|舊版|範本|附錄|可選|選修/;

function inferCategory(text) {
  // 特別處理：同時出現「系統」與「務必」時，優先看具體業務歸屬（如系統帳號／實體物品）
  if (/系統|帳號|密碼|權限|平台|SSO|登入/.test(text) && !/過敏|用藥|餵藥|接送|保密|高關懷|性平|兒保/.test(text)) {
    return '系統帳號';
  }
  if (/鑰匙|印章|職章|關防|磁扣|遙控器|冷氣卡|隨身碟|保險箱|對講機/.test(text) && !/過敏|用藥|餵藥|接送/.test(text)) {
    return '實體物品';
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) {
      return rule.category;
    }
  }
  return '例行業務';
}

function inferPriority(text) {
  if (HIGH_PRIORITY_PATTERN.test(text)) return 'high';
  if (LOW_PRIORITY_PATTERN.test(text)) return 'low';
  return 'normal';
}

/** 去除常見條列前綴（一、、（一）、1.、1)、•、-、*、# 等） */
function stripBulletPrefix(line) {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*•·▪▫◦☐☑✓✔]\s+|\[\s?[xX]?\s?\]\s+)/, '')
    .replace(/^(?:[一二三四五六七八九十百]+[、.．]\s*)/, '')
    .replace(/^(?:[（(][一二三四五六七八九十百\d]+[）)]\s*)/, '')
    .replace(/^(?:\d+[.、)）]\s*)/, '')
    .trim();
}

function isDecorativeLine(line) {
  return /^[-=_*─═—~•·\s]+$/.test(line);
}

/**
 * 將純文字智慧編寫為結構化交接項目清單（不限制回傳筆數上限）
 * @param {string} text
 * @param {string} [sourceFilename='']
 * @returns {Array<{ title: string, category: string, priority: string, status: 'todo', location: string, detail: string }>}
 */
export function generateTasksFromText(text, sourceFilename = '') {
  const safeText = toSafeString(text).replace(/\r\n?/g, '\n');
  const safeFile = sanitizeFilename(sourceFilename || '');
  const defaultLocation = sourceFilename ? `來源檔案：${safeFile}` : '';

  const rawLines = safeText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isDecorativeLine(l));

  if (rawLines.length === 0) {
    return [];
  }

  const tasks = [];

  for (const rawLine of rawLines) {
    // 情況 1：表格配對列（含 ｜ 或 \t 分隔）
    if (rawLine.includes('｜') || rawLine.includes('\t')) {
      const segments = rawLine
        .split(/[｜\t]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length === 0) continue;

      const firstSeg = segments[0];
      // 若第一段為「表頭：值」，取其值作為乾淨標題，其餘全部放 detail
      const colonIdx = firstSeg.indexOf('：');
      let title = colonIdx > 0 && colonIdx < firstSeg.length - 1 ? firstSeg.slice(colonIdx + 1).trim() : firstSeg;
      title = stripBulletPrefix(title);
      if (!title) title = firstSeg;
      if (title.length > 60) {
        title = `${title.slice(0, 57)}...`;
      }

      const detail = segments.join('｜');
      const combinedForInfer = `${title} ${detail}`;

      tasks.push({
        title,
        category: inferCategory(combinedForInfer),
        priority: inferPriority(combinedForInfer),
        status: 'todo',
        location: defaultLocation,
        detail
      });
      continue;
    }

    // 情況 2：一般條列或段落
    const cleaned = stripBulletPrefix(rawLine);
    if (!cleaned || cleaned.length < 2) {
      continue;
    }

    let title = cleaned;
    let detail = '';

    if (cleaned.length > 60) {
      // 嘗試擷取第一句或冒號前段當精簡標題，完整內文放進 detail
      const splitMatch = cleaned.match(/^(.{6,52}?)[：:。；;！!？?]/);
      if (splitMatch) {
        title = splitMatch[1].trim();
      } else {
        title = `${cleaned.slice(0, 48).trim()}...`;
      }
      detail = cleaned;
    }

    const combined = `${title} ${detail}`;
    tasks.push({
      title,
      category: inferCategory(combined),
      priority: inferPriority(combined),
      status: 'todo',
      location: defaultLocation,
      detail
    });
  }

  return tasks;
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildFallbackResult(filename, ext, buffer, notice) {
  const sizeLabel = formatFileSize(buffer.length);
  const isImage = IMAGE_EXTENSIONS.has(ext);
  const labelPrefix = isImage ? '檢視並移交圖片檔案' : '檢視並移交檔案';
  const taskTitle = `${labelPrefix}：${filename}`;
  const detail = `附件大小：${sizeLabel}。${notice}`;

  return {
    ok: true,
    filename,
    ext,
    parserType: 'binary_fallback',
    extractedTextLength: 0,
    previewText: '',
    notice,
    suggestedTasks: [
      {
        title: taskTitle,
        category: isImage ? '文件檔案' : inferCategory(filename),
        priority: inferPriority(filename),
        status: 'todo',
        location: `來源檔案：${filename}`,
        detail
      }
    ]
  };
}

/**
 * 自動辨識上傳的各式校園檔案並編寫成交接項目候選清單
 * @param {Buffer|Uint8Array} buffer
 * @param {string} originalFilename
 * @param {string} [mimeType='']
 */
export function parseUploadedFile(buffer, originalFilename, mimeType = '') {
  const safeInputBuf = Buffer.isBuffer(buffer)
    ? buffer
    : buffer instanceof Uint8Array
      ? Buffer.from(buffer)
      : null;

  if (!safeInputBuf) {
    return { ok: false, error: '檔案資料格式無效，請重新選擇檔案上傳。' };
  }
  if (isBlockedExecutable(originalFilename)) {
    return { ok: false, error: '基於資安考量，不支援上傳可執行程式檔。' };
  }
  if (safeInputBuf.length > MAX_UPLOAD_BYTES) {
    return { ok: false, error: '單一檔案大小不可超過 20MB。' };
  }

  const filename = sanitizeFilename(originalFilename);
  const ext = getExtension(filename);

  let parserType = 'binary_fallback';
  let extractedText = '';
  let directTasks = null;
  let notice = '';

  try {
    if (ext === '.docx') {
      parserType = 'docx';
      extractedText = parseDocx(safeInputBuf).text;
      notice = '已自動解析 Word（.docx）文件段落與表格內容。';
    } else if (ext === '.xlsx') {
      parserType = 'xlsx';
      extractedText = parseXlsx(safeInputBuf).text;
      notice = '已自動解析 Excel（.xlsx）工作表並依表頭配對各列資料。';
    } else if (ext === '.pptx') {
      parserType = 'pptx';
      extractedText = parsePptx(safeInputBuf).text;
      notice = '已自動解析 PowerPoint（.pptx）各頁投影片文字內容。';
    } else if (ext === '.odt' || ext === '.ods' || ext === '.odp') {
      parserType = 'odf';
      extractedText = parseOdf(safeInputBuf, ext).text;
      notice = `已自動解析開放文件格式（${ext}）內容。`;
    } else if (ext === '.csv' || ext === '.tsv') {
      parserType = 'csv';
      extractedText = parseCsv(safeInputBuf, ext).text;
      notice = `已自動解析表格檔（${ext}，支援 UTF-8 與 Big5）並配對欄位名稱。`;
    } else if (ext === '.pdf') {
      const pdfRes = parsePdf(safeInputBuf);
      if (pdfRes.text && pdfRes.text.replace(/\s+/g, '').length >= 2) {
        parserType = 'pdf';
        extractedText = pdfRes.text;
        notice = '已自動解析 PDF 文字內容並編寫為交接項目。';
      } else {
        const reason = pdfRes.isEncrypted
          ? '此 PDF 設有加密保護，無法自動讀取內文；已安全保留檔案並建立交接草稿，您可直接補充重點。'
          : '此 PDF 可能為純紙本掃描圖片檔（不含可選取文字層）；已安全保留檔案並建立交接草稿，您可直接補充重點。';
        return buildFallbackResult(filename, ext, safeInputBuf, reason);
      }
    } else if (ext === '.html' || ext === '.htm') {
      parserType = 'html';
      extractedText = parseHtml(safeInputBuf).text;
      notice = '已自動去除網頁標籤與腳本並抽取文字內容。';
    } else if (ext === '.json') {
      parserType = 'json';
      const jsonRes = parseJsonFile(safeInputBuf, filename);
      extractedText = jsonRes.text;
      directTasks = jsonRes.directTasks;
      notice = '已自動解析 JSON 結構化檔案內容。';
    } else if (ext === '.rtf') {
      parserType = 'rtf';
      extractedText = parseRtf(safeInputBuf).text;
      notice = '已自動解析 RTF 富文字文件內容。';
    } else if (ext === '.txt' || ext === '.md' || ext === '.log' || ext === '.xml' || ext === '.ini' || ext === '.yaml' || ext === '.yml') {
      parserType = 'text';
      const rawTxt = decodeTextBuffer(safeInputBuf);
      extractedText = ext === '.xml' ? decodeXmlEntities(rawTxt.replace(/<[^>]+>/g, '\n')) : rawTxt;
      notice = `已自動讀取純文字檔案（${ext}）內容。`;
    } else if (IMAGE_EXTENSIONS.has(ext) || /^image\//i.test(toSafeString(mimeType))) {
      return buildFallbackResult(
        filename,
        ext,
        safeInputBuf,
        '已安全上傳圖片附件並建立交接草稿，您可以直接編輯項目標題與說明（如鑰匙配置、教室現況等）。'
      );
    } else {
      return buildFallbackResult(
        filename,
        ext,
        safeInputBuf,
        '此檔案格式已安全保留為組別附件並建立交接草稿，您可以補充此檔案的交接說明與注意事項。'
      );
    }
  } catch (err) {
    const code = err && err.message ? err.message : '';
    if (code === 'ZIP_BOMB_SIZE' || code === 'ZIP_BOMB_ENTRIES') {
      return {
        ok: false,
        error: '檔案壓縮結構超過安全上限（疑似異常壓縮檔），基於系統安全已攔截此檔案。'
      };
    }
    return buildFallbackResult(
      filename,
      ext,
      safeInputBuf,
      '檔案結構較特殊或受損，無法自動抽出內文；已安全保留檔案並建立交接草稿供您手動補充。'
    );
  }

  const suggestedTasks =
    Array.isArray(directTasks) && directTasks.length > 0
      ? directTasks
      : generateTasksFromText(extractedText, filename);

  if (suggestedTasks.length === 0) {
    return buildFallbackResult(
      filename,
      ext,
      safeInputBuf,
      '檔案內未偵測到可拆解的文字項目，已為您保留檔案並建立 1 筆交接草稿供補充。'
    );
  }

  return {
    ok: true,
    filename,
    ext,
    parserType,
    extractedTextLength: extractedText.length,
    previewText: extractedText.slice(0, PREVIEW_MAX_CHARS),
    notice: `${notice} 共自動編寫 ${suggestedTasks.length} 項候選交接項目。`,
    suggestedTasks
  };
}

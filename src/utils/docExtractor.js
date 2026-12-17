import * as pdfjsNamespace from 'pdfjs-dist';
const pdfjsLib = pdfjsNamespace?.getDocument ? pdfjsNamespace : pdfjsNamespace?.default || pdfjsNamespace;
import {
  decodeAndNormalizeText,
  detectBookLanguage,
  detectLegacyTamilFontName,
  detectTextEncoding,
  analyzeTextQuality
} from './tamilEncoding.js';

// Configure local worker so PDF extraction works offline and without CDN/CORS issues
if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.js';
}

const CHAPTER_HEADING_RE = /^(?:chapter|chap\.?|part|unit|section|lesson|prologue|epilogue|preface|introduction|அத்தியாயம்|இயல்|பகுதி|அதிகாரம்|படலம்|பாடல்|முன்னுரை|அறிமுகம்|பிரிவு)(?=$|[\s:.\-–—0-9IVXLCDM௧-௲])/iu;
const PAGE_NUMBER_ONLY_RE = /^(?:page\s*)?[-–—•.\s]*\d{1,4}[-–—•.\s]*$/i;
const COMBINING_START_RE = /^[\u0300-\u036F\u0B82\u0BBE-\u0BCD\u0BD7\p{M}]/u;
const CLOSING_PUNCT_RE = /^[.,;:!?)\]\}»”’%]/;
const OPENING_PUNCT_RE = /[\(\[\{«“‘]$/;
const LEFT_MATRA_END_RE = /[\u0BC6\u0BC7\u0BC8]$/;
const TAMIL_OR_LETTER_RE = /[\p{L}\p{N}]/u;

function cleanParagraphString(str) {
  return String(str || '')
    .replace(/[\u0000\uFEFF\u200B]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function getMedian(values, fallback = 12) {
  if (!values || values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function shouldInsertSpaceBetweenItems(prevText, nextText, gap, fontSize, hadSpaceItem) {
  if (!prevText || !nextText) return false;
  if (prevText.endsWith(' ') || nextText.startsWith(' ')) return false;
  if (COMBINING_START_RE.test(nextText)) return false;
  if (CLOSING_PUNCT_RE.test(nextText)) return false;
  if (OPENING_PUNCT_RE.test(prevText)) return false;
  if (LEFT_MATRA_END_RE.test(prevText) && gap < fontSize * 0.65) return false;

  const spaceThreshold = Math.max(1.1, fontSize * 0.22);
  if (hadSpaceItem && gap > -fontSize * 0.08) return true;
  return gap > spaceThreshold;
}

function resolvePdfFontFamily(page, styles, fontName) {
  const styleFamily = styles?.[fontName]?.fontFamily || '';
  let objName = '';
  try {
    if (fontName && page?.commonObjs?.has(fontName)) {
      const fontObj = page.commonObjs.get(fontName);
      objName = fontObj?.name || fontObj?.loadedName || '';
    }
  } catch {
    // Ignore if font object is not loaded
  }
  return `${objName} ${styleFamily} ${fontName || ''}`.trim();
}

/**
 * Reconstructs cleanly ordered text lines from pdf.js textContent items,
 * using X-coordinate gap geometry instead of forcing spaces between glyph runs.
 */
function buildLinesFromTextItems(page, textContent, encodingMode = 'auto', detectedFonts = null) {
  const styles = textContent?.styles || {};
  const rawItems = (textContent?.items || []).filter(item => typeof item.str === 'string' && item.str.length > 0);
  if (rawItems.length === 0) return [];

  const positioned = rawItems.map((item, idx) => {
    const t = item.transform || [12, 0, 0, 12, 0, 0];
    const fontSize = Math.hypot(t[0], t[1]) || item.height || 12;
    const fontFamily = resolvePdfFontFamily(page, styles, item.fontName);
    const legacyFont = detectLegacyTamilFontName(fontFamily);
    if (legacyFont && detectedFonts) detectedFonts.add(legacyFont);
    return {
      idx,
      str: item.str,
      x: t[4] || 0,
      y: t[5] || 0,
      width: Number.isFinite(item.width) ? item.width : 0,
      fontSize,
      hasEOL: !!item.hasEOL,
      legacyFont
    };
  });

  // Strict transitive sort by Y descending (top-to-bottom)
  positioned.sort((a, b) => {
    const dy = b.y - a.y;
    if (dy !== 0) return dy;
    return a.x - b.x;
  });

  // Cluster items into visual horizontal lines using proportional Y tolerance
  const lineClusters = [];
  for (const item of positioned) {
    const currentCluster = lineClusters[lineClusters.length - 1];
    if (!currentCluster) {
      lineClusters.push({
        anchorY: item.y,
        avgFontSize: item.fontSize,
        items: [item]
      });
      continue;
    }

    const tol = Math.max(2.5, Math.min(currentCluster.avgFontSize, item.fontSize) * 0.48);
    if (Math.abs(item.y - currentCluster.anchorY) <= tol) {
      currentCluster.items.push(item);
      currentCluster.avgFontSize =
        (currentCluster.avgFontSize * (currentCluster.items.length - 1) + item.fontSize) /
        currentCluster.items.length;
    } else {
      lineClusters.push({
        anchorY: item.y,
        avgFontSize: item.fontSize,
        items: [item]
      });
    }
  }

  const lines = [];
  for (const cluster of lineClusters) {
    // Strict transitive left-to-right sort within the line
    cluster.items.sort((a, b) => {
      const dx = a.x - b.x;
      if (dx !== 0) return dx;
      return a.idx - b.idx;
    });

    let lineText = '';
    let prevEndX = null;
    let pendingSpace = false;
    let xStart = null;
    let xEnd = 0;

    let hadLegacyFont = false;
    for (const item of cluster.items) {
      if (item.str.trim().length === 0) {
        if (lineText.length > 0) {
          pendingSpace = true;
        }
        if (item.width > 0 && prevEndX !== null) {
          prevEndX = Math.max(prevEndX, item.x + item.width);
        }
        continue;
      }

      let piece = item.str;
      if (encodingMode === 'auto' && item.legacyFont) {
        piece = decodeAndNormalizeText(piece, item.legacyFont);
        hadLegacyFont = true;
      }

      if (xStart === null) xStart = item.x;
      const gap = prevEndX === null ? 0 : item.x - prevEndX;

      if (shouldInsertSpaceBetweenItems(lineText, piece, gap, item.fontSize, pendingSpace)) {
        lineText += ' ';
      }

      lineText += piece;
      const itemEnd = item.x + Math.max(0, item.width);
      prevEndX = prevEndX === null ? itemEnd : Math.max(prevEndX, itemEnd);
      xEnd = Math.max(xEnd, itemEnd);
      pendingSpace = false;
    }

    const normalizedLine = decodeAndNormalizeText(lineText.replace(/[ \t]+/g, ' ').trim(), 'unicode');
    if (normalizedLine) {
      lines.push({
        text: normalizedLine,
        y: cluster.anchorY,
        xStart: xStart ?? 0,
        xEnd,
        width: Math.max(0, xEnd - (xStart ?? 0)),
        fontSize: cluster.avgFontSize,
        hadLegacyFont
      });
    }
  }

  return lines;
}

/**
 * Joins wrapped visual lines into natural paragraphs using vertical spacing, font changes,
 * list markers, and line width cues (never breaking mid-paragraph on every period).
 */
function groupLinesIntoParagraphs(lines) {
  if (!lines || lines.length === 0) return [];

  const bodyLines = lines.filter(l => !PAGE_NUMBER_ONLY_RE.test(l.text));
  const workingLines = bodyLines.length > 0 ? bodyLines : lines;

  const yGaps = [];
  for (let i = 1; i < workingLines.length; i++) {
    const g = workingLines[i - 1].y - workingLines[i].y;
    if (g > 1 && g < workingLines[i].fontSize * 3) {
      yGaps.push(g);
    }
  }
  const medianLineGap = getMedian(yGaps, 14);
  const medianFontSize = getMedian(workingLines.map(l => l.fontSize), 12);
  const maxLineWidth = Math.max(...workingLines.map(l => l.width), 1);

  const paragraphs = [];
  let buffer = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    let combined = '';
    for (let i = 0; i < buffer.length; i++) {
      const part = buffer[i].text;
      if (i === 0) {
        combined = part;
      } else if (/^[A-Za-z0-9].*[A-Za-z]-$/.test(combined) && /^[a-z]/.test(part)) {
        // De-hyphenate wrapped ASCII English words
        combined = combined.slice(0, -1) + part;
      } else {
        combined += ' ' + part;
      }
    }
    const clean = cleanParagraphString(combined);
    if (clean) paragraphs.push(clean);
    buffer = [];
  };

  for (let i = 0; i < workingLines.length; i++) {
    const line = workingLines[i];
    const prev = buffer[buffer.length - 1];

    if (!prev) {
      buffer.push(line);
      continue;
    }

    const verticalGap = prev.y - line.y;
    const largeVerticalGap = verticalGap > Math.max(medianLineGap * 1.4, line.fontSize * 1.65);
    const fontSizeChanged = Math.abs(line.fontSize - prev.fontSize) >= Math.max(1.8, medianFontSize * 0.16);
    const isListOrHeading =
      CHAPTER_HEADING_RE.test(line.text) ||
      /^([•●▪◦\-–—*]|\d{1,3}[.)]|[அ-ஔ][.)]|\([0-9அ-ஔ]+\))\s+/.test(line.text);
    const prevWasHeading =
      CHAPTER_HEADING_RE.test(prev.text) ||
      (prev.fontSize > medianFontSize * 1.15 && prev.text.length <= 90);
    const prevEndedShortSentence =
      prev.width > 0 &&
      prev.width < maxLineWidth * 0.72 &&
      /[.!?।॥:…»”"')\]]$/.test(prev.text);

    if (largeVerticalGap || fontSizeChanged || isListOrHeading || prevWasHeading || prevEndedShortSentence) {
      flushBuffer();
    }

    buffer.push(line);
  }

  flushBuffer();
  return paragraphs;
}

function inferPageTitle(lines, pageNum) {
  if (!lines || lines.length === 0) return `Page ${pageNum}`;
  const candidateLines = lines.filter(l => !PAGE_NUMBER_ONLY_RE.test(l.text));
  if (candidateLines.length === 0) return `Page ${pageNum}`;

  const medianFont = getMedian(candidateLines.map(l => l.fontSize), 12);
  const first = candidateLines[0];

  if (CHAPTER_HEADING_RE.test(first.text) && first.text.length <= 90) {
    return first.text;
  }
  if (first.fontSize >= medianFont * 1.15 && first.text.length >= 2 && first.text.length <= 80) {
    return first.text;
  }
  if (first.text.length >= 3 && first.text.length <= 65 && !/[.,;]$/.test(first.text) && TAMIL_OR_LETTER_RE.test(first.text)) {
    return first.text;
  }
  return `Page ${pageNum}`;
}

/**
 * Splits a long list of paragraphs into manageable chapter/section objects
 * when headings are absent (for DOCX / TXT imports).
 */
function chunkParagraphsIntoChapters(paragraphs, chunkSize = 18, basePrefix = 'Section') {
  const result = [];
  for (let i = 0; i < paragraphs.length; i += chunkSize) {
    const slice = paragraphs.slice(i, i + chunkSize);
    const idx = result.length + 1;
    result.push({
      id: `chapter_${idx}`,
      order: idx,
      title: `${basePrefix} ${idx}`,
      content: slice
    });
  }
  return result;
}

/**
 * Extracts pages/chapters and language diagnostics from a PDF ArrayBuffer.
 */
export async function extractPDFWithMetadata(arrayBuffer, options = {}) {
  const {
    encoding = 'auto',
    cMapUrl = typeof window !== 'undefined' ? '/pdfjs/cmaps/' : undefined,
    standardFontDataUrl = typeof window !== 'undefined' ? '/pdfjs/standard_fonts/' : undefined
  } = options;

  const docParams = {
    data: arrayBuffer,
    cMapPacked: true,
    useSystemFonts: true
  };
  if (cMapUrl) docParams.cMapUrl = cMapUrl;
  if (standardFontDataUrl) docParams.standardFontDataUrl = standardFontDataUrl;

  const loadingTask = pdfjsLib.getDocument(docParams);
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  const rawPagesData = [];
  let combinedRawText = '';
  const detectedEncodings = new Set();

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent({ normalizeWhitespace: false, includeMarkedContent: false });

    const lines = buildLinesFromTextItems(page, textContent, encoding, detectedEncodings);
    const rawPageText = lines.map(l => l.text).join('\n');
    combinedRawText += '\n' + rawPageText;
    rawPagesData.push({ pageNum, lines, rawPageText });
  }

  const docDetectedEncoding = encoding === 'auto' ? detectTextEncoding(combinedRawText) : encoding;
  if (docDetectedEncoding !== 'unicode') {
    detectedEncodings.add(docDetectedEncoding);
  }

  const formattedPages = [];
  let textPages = 0;
  let emptyPages = 0;
  let allExtractedText = '';

  for (const { pageNum, lines, rawPageText } of rawPagesData) {
    let effectiveEncoding = encoding;
    if (encoding === 'auto') {
      const pageDetected = detectTextEncoding(rawPageText);
      effectiveEncoding = pageDetected !== 'unicode' ? pageDetected : docDetectedEncoding;
      if (effectiveEncoding !== 'unicode') {
        detectedEncodings.add(effectiveEncoding);
      }
    }

    const normalizedLines =
      effectiveEncoding !== 'unicode'
        ? lines.map(l => (l.hadLegacyFont ? l : { ...l, text: decodeAndNormalizeText(l.text, effectiveEncoding) }))
        : lines;

    const paragraphs = groupLinesIntoParagraphs(normalizedLines)
      .map(p => decodeAndNormalizeText(p, 'unicode'))
      .filter(Boolean);

    if (paragraphs.length > 0) {
      textPages++;
      allExtractedText += ' ' + paragraphs.join(' ');
      formattedPages.push({
        id: `page_${pageNum}`,
        pageNum,
        order: pageNum,
        title: inferPageTitle(normalizedLines, pageNum),
        content: paragraphs
      });
    } else {
      emptyPages++;
      formattedPages.push({
        id: `page_${pageNum}`,
        pageNum,
        order: pageNum,
        title: `Book Cover / Artwork (Page ${pageNum})`,
        content: [`[Book Cover & Title Artwork - Page ${pageNum}]`]
      });
    }
  }

  const language = detectBookLanguage(allExtractedText);
  const quality = analyzeTextQuality(allExtractedText);
  const isLikelyScanned = totalPages > 0 && textPages === 0;
  const warnings = [];

  if (isLikelyScanned) {
    warnings.push(
      'No selectable text found in this PDF. It appears to be a scanned/image-only PDF. Please upload a text-based PDF, .docx, or .txt file.'
    );
  } else if (emptyPages > totalPages * 0.5 && totalPages > 2) {
    warnings.push(
      `${emptyPages} of ${totalPages} pages had no extractable text (possibly scanned images or custom embedded glyphs).`
    );
  }
  if (quality.isGarbled) {
    warnings.push(
      'Extracted text contains unreadable glyph codes (missing Unicode ToUnicode map in the PDF font). Try switching encoding or uploading .docx / .txt.'
    );
  }

  const resolvedEncoding =
    encoding !== 'auto'
      ? encoding
      : detectedEncodings.size > 0
        ? Array.from(detectedEncodings)[0]
        : 'unicode';

  return {
    chapters: formattedPages,
    metadata: buildMetadataSummary(formattedPages, {
      format: 'pdf',
      language,
      encoding: resolvedEncoding,
      totalPages,
      textPages,
      emptyPages,
      isLikelyScanned,
      hasGarbledEncoding: quality.isGarbled,
      warnings
    })
  };
}

/**
 * Backward-compatible helper returning only the chapters array.
 */
export async function extractChaptersFromPDF(arrayBuffer, options = {}) {
  const { chapters } = await extractPDFWithMetadata(arrayBuffer, options);
  return chapters;
}

/**
 * Indexes all entries in a ZIP archive (.docx / .epub) from the Central Directory.
 */
function indexZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (signature 0x06054b50) scanning backwards
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid archive file (missing ZIP central directory).');
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map();

  let ptr = cdOffset;
  const cdEnd = Math.min(bytes.length, cdOffset + cdSize);

  while (ptr + 46 <= cdEnd) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;

    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const fileNameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const fileName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
    ptr += 46 + fileNameLen + extraLen + commentLen;

    entries.set(fileName, {
      fileName,
      compressionMethod,
      compressedSize,
      localHeaderOffset
    });
  }

  return entries;
}

async function readZipEntryText(arrayBuffer, entry) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder('utf-8');

  if (view.getUint32(entry.localHeaderOffset, true) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP header for ${entry.fileName}.`);
  }
  const localNameLen = view.getUint16(entry.localHeaderOffset + 26, true);
  const localExtraLen = view.getUint16(entry.localHeaderOffset + 28, true);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  const compressedSlice = bytes.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return decoder.decode(compressedSlice);
  }
  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is not supported in this environment.');
    }
    const stream = new Blob([compressedSlice]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const decompressedBuffer = await new Response(stream).arrayBuffer();
    return decoder.decode(decompressedBuffer);
  }
  throw new Error(`Unsupported ZIP compression method: ${entry.compressionMethod}`);
}

function findZipEntry(entries, targetPath) {
  if (!targetPath) return null;
  const clean = targetPath.replace(/^\.?\//, '');
  if (entries.has(clean)) return entries.get(clean);
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // keep clean
  }
  if (entries.has(decoded)) return entries.get(decoded);
  const lower = decoded.toLowerCase();
  for (const [key, val] of entries.entries()) {
    if (key.toLowerCase() === lower) return val;
  }
  return null;
}

async function readFileFromZipBuffer(arrayBuffer, targetPath) {
  const entries = indexZipEntries(arrayBuffer);
  const entry = findZipEntry(entries, targetPath);
  if (!entry) {
    throw new Error(`Could not find ${targetPath} inside archive.`);
  }
  return readZipEntryText(arrayBuffer, entry);
}

const NAMED_HTML_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  bull: '•',
  middot: '·'
};

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&([a-zA-Z]+);/g, (m, name) => (NAMED_HTML_ENTITIES[name] !== undefined ? NAMED_HTML_ENTITIES[name] : m))
    .replace(/&#(\d+);/g, (_, code) => {
      const cp = Number(code);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : '';
    });
}

function parseDocxParagraphsFromXml(xmlText, encodingMode = 'auto') {
  const paragraphs = [];
  const pMatches = xmlText.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) || [];

  for (const pXml of pMatches) {
    const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
    const style = styleMatch ? styleMatch[1] : '';
    const isHeadingStyle = /^(Heading1|Heading2|Title|Subtitle|TOC1)$/i.test(style);

    // Check runs for legacy font names if auto mode
    const runMatches = pXml.match(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g) || [];
    let pText = '';
    for (const rXml of runMatches) {
      const fontMatch = rXml.match(/<w:rFonts\b[^>]*(?:w:ascii|w:hAnsi|w:cs)="([^"]+)"/);
      const legacyFont = encodingMode === 'auto' && fontMatch ? detectLegacyTamilFontName(fontMatch[1]) : null;
      const tMatches = rXml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>/g) || [];
      let runText = '';
      for (const node of tMatches) {
        if (node.startsWith('<w:tab')) {
          runText += ' ';
        } else if (node.startsWith('<w:br')) {
          runText += '\n';
        } else {
          const inner = node.replace(/^<w:t\b[^>]*>/, '').replace(/<\/w:t>$/, '');
          runText += decodeXmlEntities(inner);
        }
      }
      if (legacyFont) {
        runText = decodeAndNormalizeText(runText, legacyFont);
      }
      pText += runText;
    }

    const cleaned = cleanParagraphString(decodeAndNormalizeText(pText, encodingMode));
    if (cleaned) {
      paragraphs.push({
        text: cleaned,
        isHeading: isHeadingStyle || (CHAPTER_HEADING_RE.test(cleaned) && cleaned.length <= 90)
      });
    }
  }

  return paragraphs;
}

function resolveZipRelativePath(baseDir, relPath) {
  const cleanRel = String(relPath || '').split('#')[0].trim();
  if (!cleanRel) return '';
  if (cleanRel.startsWith('/')) return cleanRel.slice(1);
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const seg of cleanRel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.join('/');
}

function parseXmlAttr(tagStr, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = tagStr.match(re);
  return m ? decodeXmlEntities(m[1] ?? m[2] ?? '') : '';
}

function extractEpubBlocksFromHtml(htmlText, encodingMode = 'auto') {
  const htmlTitleMatch = htmlText.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const docHtmlTitle = htmlTitleMatch
    ? cleanParagraphString(decodeAndNormalizeText(decodeXmlEntities(htmlTitleMatch[1].replace(/<[^>]+>/g, ' ')), encodingMode))
    : '';

  // Strip head, scripts, styles, svg, and inline TOC nav blocks
  let body = htmlText;
  const bodyMatch = htmlText.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) body = bodyMatch[1];

  body = body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, ' ');

  // Normalize <br> inside blocks to newline markers, and close-tags of block elements to block separators
  const blockTagRe = /<(h[1-6]|p|li|blockquote|pre|dt|dd)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const blocks = [];
  let match;
  while ((match = blockTagRe.exec(body)) !== null) {
    const tag = match[1].toLowerCase();
    const innerRaw = match[2]
      .replace(/<br\b[^>]*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    const lines = innerRaw
      .split('\n')
      .map(line => cleanParagraphString(decodeAndNormalizeText(decodeXmlEntities(line), encodingMode)))
      .filter(Boolean);

    for (let li = 0; li < lines.length; li++) {
      blocks.push({
        tag,
        isMajorHeading: tag === 'h1' || tag === 'h2',
        isHeading: /^h[1-4]$/.test(tag) || (CHAPTER_HEADING_RE.test(lines[li]) && lines[li].length <= 90),
        text: lines[li]
      });
    }
  }

  // Fallback for EPUBs that use <div> instead of <p>
  if (blocks.length === 0) {
    const stripped = body
      .replace(/<\/(div|section|article|tr|p|h[1-6])>/gi, '\n\n')
      .replace(/<br\b[^>]*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    const fallbackParas = stripped
      .split(/\n\s*\n+/)
      .map(p => cleanParagraphString(decodeAndNormalizeText(decodeXmlEntities(p.replace(/\n+/g, ' ')), encodingMode)))
      .filter(Boolean);
    for (const text of fallbackParas) {
      blocks.push({
        tag: 'p',
        isMajorHeading: false,
        isHeading: CHAPTER_HEADING_RE.test(text) && text.length <= 90,
        text
      });
    }
  }

  return { docHtmlTitle, blocks };
}

/**
 * Extracts structured chapters & metadata from an .epub ArrayBuffer (EPUB 2 & EPUB 3).
 */
export async function extractEPUBWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const entries = indexZipEntries(arrayBuffer);

  // 1. Locate OPF package file via META-INF/container.xml (or fallback scan)
  let opfPath = '';
  const containerEntry = findZipEntry(entries, 'META-INF/container.xml');
  if (containerEntry) {
    const containerXml = await readZipEntryText(arrayBuffer, containerEntry);
    const rootfileMatch = containerXml.match(/<rootfile\b[^>]*>/i);
    if (rootfileMatch) {
      opfPath = parseXmlAttr(rootfileMatch[0], 'full-path');
    }
  }
  if (!opfPath) {
    for (const key of entries.keys()) {
      if (key.toLowerCase().endsWith('.opf')) {
        opfPath = key;
        break;
      }
    }
  }
  const opfEntry = findZipEntry(entries, opfPath);
  if (!opfEntry) {
    throw new Error('Invalid .epub file: could not locate OPF package manifest.');
  }

  const opfXml = await readZipEntryText(arrayBuffer, opfEntry);
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  // 2. Parse DC metadata
  const readDcTag = (tag) => {
    const m = opfXml.match(new RegExp(`<(?:dc:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:dc:)?${tag}>`, 'i'));
    if (!m) return undefined;
    const cleaned = cleanParagraphString(
      decodeAndNormalizeText(decodeXmlEntities(m[1].replace(/<[^>]+>/g, ' ')), encoding)
    );
    return cleaned || undefined;
  };

  const importedTitle = readDcTag('title');
  const importedAuthor = readDcTag('creator');
  const importedDescription = readDcTag('description');
  const rawDcLang = readDcTag('language');

  // 3. Parse manifest items & spine order
  const manifestById = new Map();
  let ncxPath = '';
  let navPath = '';

  const itemTags = opfXml.match(/<item\b[^>]*\/?>/gi) || [];
  for (const tag of itemTags) {
    const id = parseXmlAttr(tag, 'id');
    const href = parseXmlAttr(tag, 'href');
    const mediaType = parseXmlAttr(tag, 'media-type').toLowerCase();
    const props = parseXmlAttr(tag, 'properties').toLowerCase();
    if (!id || !href) continue;

    const fullPath = resolveZipRelativePath(opfDir, href);
    manifestById.set(id, { id, href, fullPath, mediaType, props });

    if (mediaType === 'application/x-dtbncx+xml') {
      ncxPath = fullPath;
    }
    if (props.split(/\s+/).includes('nav')) {
      navPath = fullPath;
    }
  }

  // 4. Build TOC title lookup from NCX or EPUB3 nav
  const tocTitleByPath = new Map();
  if (ncxPath) {
    const ncxEntry = findZipEntry(entries, ncxPath);
    if (ncxEntry) {
      const ncxXml = await readZipEntryText(arrayBuffer, ncxEntry);
      const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '';
      const navPoints = ncxXml.match(/<navPoint\b[\s\S]*?<content\b[^>]*\/?>/gi) || [];
      for (const np of navPoints) {
        const labelMatch = np.match(/<navLabel\b[^>]*>[\s\S]*?<text\b[^>]*>([\s\S]*?)<\/text>/i);
        const contentMatch = np.match(/<content\b[^>]*>/i);
        if (labelMatch && contentMatch) {
          const label = cleanParagraphString(decodeAndNormalizeText(decodeXmlEntities(labelMatch[1]), encoding));
          const src = parseXmlAttr(contentMatch[0], 'src');
          const resolved = resolveZipRelativePath(ncxDir, src).toLowerCase();
          if (label && resolved && !tocTitleByPath.has(resolved)) {
            tocTitleByPath.set(resolved, label);
          }
        }
      }
    }
  }
  if (navPath) {
    const navEntry = findZipEntry(entries, navPath);
    if (navEntry) {
      const navHtml = await readZipEntryText(arrayBuffer, navEntry);
      const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '';
      const linkRe = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
      let lm;
      while ((lm = linkRe.exec(navHtml)) !== null) {
        const href = lm[1] ?? lm[2] ?? '';
        const label = cleanParagraphString(
          decodeAndNormalizeText(decodeXmlEntities(lm[3].replace(/<[^>]+>/g, ' ')), encoding)
        );
        const resolved = resolveZipRelativePath(navDir, href).toLowerCase();
        if (label && resolved && !tocTitleByPath.has(resolved)) {
          tocTitleByPath.set(resolved, label);
        }
      }
    }
  }

  // 5. Walk spine in exact reading order
  const spineMatch = opfXml.match(/<spine\b[^>]*>([\s\S]*?)<\/spine>/i);
  const spineXml = spineMatch ? spineMatch[1] : '';
  const itemrefTags = spineXml.match(/<itemref\b[^>]*\/?>/gi) || [];
  let spineItems = itemrefTags
    .map(tag => manifestById.get(parseXmlAttr(tag, 'idref')))
    .filter(item => item && (!item.mediaType || /html|xhtml|xml/.test(item.mediaType)));

  // Fallback if spine was empty
  if (spineItems.length === 0) {
    spineItems = Array.from(manifestById.values()).filter(item =>
      /\.(xhtml|html|htm)$/i.test(item.fullPath)
    );
  }

  const rawSpineChapters = [];
  let combinedSample = '';

  for (const item of spineItems) {
    // Skip dedicated EPUB3 nav-only page if there are other content files
    if (navPath && item.fullPath === navPath && spineItems.length > 1) {
      continue;
    }
    const zipEntry = findZipEntry(entries, item.fullPath);
    if (!zipEntry) continue;

    const htmlText = await readZipEntryText(arrayBuffer, zipEntry);
    const { docHtmlTitle, blocks } = extractEpubBlocksFromHtml(htmlText, encoding);
    if (blocks.length === 0) continue;

    combinedSample += ' ' + blocks.slice(0, 10).map(b => b.text).join(' ');
    const tocTitle = tocTitleByPath.get(item.fullPath.toLowerCase());

    // Split giant single-file EPUBs on major <h1>/<h2> headings; otherwise keep one clean chapter per spine file
    const majorCount = blocks.filter(b => b.isMajorHeading).length;
    if (majorCount >= 2 && blocks.length > 30) {
      let currentTitle = tocTitle || docHtmlTitle || `Chapter ${rawSpineChapters.length + 1}`;
      let currentParas = [];
      for (const b of blocks) {
        if (b.isMajorHeading && currentParas.length > 0) {
          rawSpineChapters.push({ title: currentTitle, content: currentParas });
          currentTitle = b.text;
          currentParas = [];
        } else if (b.isMajorHeading && currentParas.length === 0) {
          currentTitle = b.text;
        } else {
          currentParas.push(b.text);
        }
      }
      if (currentParas.length > 0) {
        rawSpineChapters.push({ title: currentTitle, content: currentParas });
      }
    } else {
      const firstHeading = blocks.find(b => b.isHeading)?.text;
      const resolvedTitle = tocTitle || firstHeading || docHtmlTitle || `Chapter ${rawSpineChapters.length + 1}`;
      let content = blocks.map(b => b.text);
      if (content.length > 1 && content[0] === resolvedTitle) {
        content = content.slice(1);
      }
      rawSpineChapters.push({ title: resolvedTitle, content });
    }
  }

  // Normalize encoding across all chapters if auto-detected legacy encoding inside EPUB
  const detectedEnc = encoding === 'auto' ? detectTextEncoding(combinedSample) : encoding;
  const chapters = rawSpineChapters.map((ch, idx) => ({
    id: `chapter_${idx + 1}`,
    order: idx + 1,
    title: cleanParagraphString(decodeAndNormalizeText(ch.title, detectedEnc)),
    content: ch.content
      .map(p => cleanParagraphString(decodeAndNormalizeText(p, detectedEnc)))
      .filter(Boolean)
  }));

  const fullText = chapters.map(c => `${c.title} ${c.content.join(' ')}`).join(' ');
  const language = detectBookLanguage(fullText);
  const mappedDcLang =
    rawDcLang && /^ta/i.test(rawDcLang)
      ? 'ta'
      : rawDcLang && /^en/i.test(rawDcLang)
        ? 'en'
        : undefined;

  return {
    chapters,
    importedTitle,
    importedAuthor,
    importedDescription,
    importedLanguage: language.code === 'ta-en' ? 'ta-en' : mappedDcLang || language.code,
    metadata: buildMetadataSummary(chapters, {
      format: 'epub',
      language,
      encoding: detectedEnc === 'auto' ? 'unicode' : detectedEnc,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['No readable text chapters found in this .epub file.'] : []
    })
  };
}

/**
 * Extracts structured chapters JSON from an .html / .htm / .xhtml ArrayBuffer.
 */
export async function extractHTMLWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const rawHtml = decodeTextBufferWithBom(arrayBuffer);
  const { docHtmlTitle, blocks } = extractEpubBlocksFromHtml(rawHtml, encoding);

  const combinedText = blocks.map(b => b.text).join(' ');
  const detectedEnc = encoding === 'auto' ? detectTextEncoding(combinedText) : encoding;
  const normalizedBlocks =
    detectedEnc !== encoding && detectedEnc !== 'unicode'
      ? blocks.map(b => ({ ...b, text: decodeAndNormalizeText(b.text, detectedEnc) }))
      : blocks;

  const chapters = groupStructuredParagraphsIntoChapters(normalizedBlocks);
  const fullText = chapters.map(c => c.content.join(' ')).join(' ');
  const language = detectBookLanguage(fullText);

  return {
    chapters,
    importedTitle: docHtmlTitle || undefined,
    metadata: buildMetadataSummary(chapters, {
      format: 'html',
      language,
      encoding: detectedEnc === 'auto' ? 'unicode' : detectedEnc,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['No readable text paragraphs found in this HTML document.'] : []
    })
  };
}

/**
 * Extracts structured chapters JSON from an .rtf ArrayBuffer (handles \uN Unicode & \'hh escapes).
 */
export async function extractRTFWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const rawRtf = decodeTextBufferWithBom(arrayBuffer);

  // Strip non-body header groups
  let text = rawRtf
    .replace(/\{\\\*?[^{}]*(fonttbl|colortbl|stylesheet|info|pict|object|header|footer)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/gi, '')
    .replace(/\\par\b\s?|\\line\b\s?/gi, '\n\n')
    .replace(/\\tab\b\s?/gi, ' ')
    // RTF Unicode escape \uN followed by single-byte replacement char (e.g. \u2980?)
    .replace(/\\u(-?\d+)\s?.?/g, (_, num) => {
      const n = Number(num);
      const cp = n < 0 ? 65536 + n : n;
      return cp > 0 ? String.fromCodePoint(cp) : '';
    })
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[a-zA-Z]+-?\d*\s?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\r\n?/g, '\n');

  const detectedEnc = encoding === 'auto' ? detectTextEncoding(text) : encoding;
  text = decodeAndNormalizeText(text, detectedEnc);

  const blocks = text
    .split(/\n\s*\n+/)
    .map(b => cleanParagraphString(b.replace(/\n+/g, ' ')))
    .filter(Boolean)
    .map(p => ({
      text: p,
      isHeading: CHAPTER_HEADING_RE.test(p) && p.length <= 90
    }));

  const chapters = groupStructuredParagraphsIntoChapters(blocks);
  const fullText = chapters.map(c => c.content.join(' ')).join(' ');
  const language = detectBookLanguage(fullText);

  return {
    chapters,
    metadata: buildMetadataSummary(chapters, {
      format: 'rtf',
      language,
      encoding: detectedEnc === 'auto' ? 'unicode' : detectedEnc,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['No readable text found in this RTF document.'] : []
    })
  };
}

/**
 * Extracts structured chapters JSON from a .docx ArrayBuffer.
 */
export async function extractDOCXWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const xmlText = await readFileFromZipBuffer(arrayBuffer, 'word/document.xml');
  const rawParagraphs = parseDocxParagraphsFromXml(xmlText, encoding);

  const combinedText = rawParagraphs.map(p => p.text).join(' ');
  const detectedEnc = encoding === 'auto' ? detectTextEncoding(combinedText) : encoding;
  const normalizedParagraphs =
    detectedEnc !== encoding && detectedEnc !== 'unicode'
      ? rawParagraphs.map(p => ({ ...p, text: decodeAndNormalizeText(p.text, detectedEnc) }))
      : rawParagraphs;

  const chapters = groupStructuredParagraphsIntoChapters(normalizedParagraphs);
  const fullText = chapters.map(c => c.content.join(' ')).join(' ');
  const language = detectBookLanguage(fullText);

  return {
    chapters,
    metadata: buildMetadataSummary(chapters, {
      format: 'docx',
      language,
      encoding: detectedEnc === 'auto' ? 'unicode' : detectedEnc,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['No readable text paragraphs found in this .docx document.'] : []
    })
  };
}

function decodeTextBufferWithBom(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function groupStructuredParagraphsIntoChapters(paraObjects) {
  if (!paraObjects || paraObjects.length === 0) return [];

  const hasExplicitHeadings = paraObjects.some(p => p.isHeading);
  if (!hasExplicitHeadings) {
    return chunkParagraphsIntoChapters(
      paraObjects.map(p => p.text),
      18,
      'Section'
    );
  }

  const chapters = [];
  let current = null;

  for (const item of paraObjects) {
    if (item.isHeading) {
      if (current && current.content.length > 0) {
        chapters.push(current);
      }
      const nextIdx = chapters.length + 1;
      current = {
        id: `chapter_${nextIdx}`,
        order: nextIdx,
        title: item.text,
        content: []
      };
    } else {
      if (!current) {
        current = {
          id: 'chapter_1',
          order: 1,
          title: 'Introduction',
          content: []
        };
      }
      current.content.push(item.text);
    }
  }

  if (current && (current.content.length > 0 || chapters.length === 0)) {
    if (current.content.length === 0) current.content = [current.title];
    chapters.push(current);
  }

  return chapters;
}

/**
 * Extracts structured chapters JSON from plain text / Markdown buffers.
 */
export async function extractTextWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const rawStr = decodeTextBufferWithBom(arrayBuffer).replace(/\r\n?/g, '\n');
  const detectedEnc = encoding === 'auto' ? detectTextEncoding(rawStr) : encoding;
  const decoded = decodeAndNormalizeText(rawStr, detectedEnc);

  const blocks = decoded
    .split(/\n\s*\n+/)
    .map(b => cleanParagraphString(b.replace(/\n+/g, ' ')))
    .filter(Boolean);

  const paraObjects = blocks.map(text => {
    const cleanHeading = text.replace(/^#{1,4}\s+/, '').trim();
    const isMdHeading = /^#{1,4}\s+/.test(text);
    const isNamedHeading = CHAPTER_HEADING_RE.test(cleanHeading) && cleanHeading.length <= 90;
    return {
      text: isMdHeading ? cleanHeading : text,
      isHeading: isMdHeading || isNamedHeading
    };
  });

  const chapters = groupStructuredParagraphsIntoChapters(paraObjects);
  const fullText = chapters.map(c => c.content.join(' ')).join(' ');
  const language = detectBookLanguage(fullText);

  return {
    chapters,
    metadata: buildMetadataSummary(chapters, {
      format: 'txt',
      language,
      encoding: detectedEnc === 'auto' ? 'unicode' : detectedEnc,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['The uploaded text file was empty.'] : []
    })
  };
}

/**
 * Imports and normalizes an existing JSON book/chapters file.
 * Supports full book objects ({ title, author, chapters, quizzes, words, ... }),
 * chapter arrays ([{ title, content }]), { pages: [...] }, { sections: [...] },
 * or key-value chapter maps ({ "Chapter 1": [...] }).
 */
export async function extractJSONWithMetadata(arrayBuffer, options = {}) {
  const { encoding = 'auto' } = options;
  const rawStr = decodeTextBufferWithBom(arrayBuffer);
  const parsed = JSON.parse(rawStr);
  const rootObj = parsed?.book && typeof parsed.book === 'object' ? parsed.book : parsed;

  let rawChapters = Array.isArray(rootObj)
    ? rootObj
    : Array.isArray(rootObj?.chapters)
      ? rootObj.chapters
      : Array.isArray(rootObj?.pages)
        ? rootObj.pages
        : Array.isArray(rootObj?.sections)
          ? rootObj.sections
          : Array.isArray(rootObj?.data?.chapters)
            ? rootObj.data.chapters
            : null;

  // Fallback: object map like { "Chapter 1": ["para 1", "para 2"], "Chapter 2": "..." }
  if (!rawChapters && rootObj && typeof rootObj === 'object') {
    const entries = Object.entries(rootObj).filter(
      ([k, v]) =>
        !['id', 'title', 'author', 'category', 'price', 'description', 'language', 'cover', 'pdfUrl', 'status', 'hasTextJson'].includes(k) &&
        (Array.isArray(v) || typeof v === 'string')
    );
    if (entries.length > 0) {
      rawChapters = entries.map(([title, content], idx) => ({
        id: `chapter_${idx + 1}`,
        order: idx + 1,
        title,
        content
      }));
    }
  }

  if (!rawChapters) {
    throw new Error('JSON must be an array of chapters or an object containing a "chapters" or "pages" array.');
  }

  const chapters = rawChapters
    .map((ch, idx) => {
      if (typeof ch === 'string') {
        const paras = ch
          .split(/\n\s*\n+/)
          .map(p => cleanParagraphString(decodeAndNormalizeText(p, encoding)))
          .filter(Boolean);
        return {
          id: `chapter_${idx + 1}`,
          order: idx + 1,
          title: `Chapter ${idx + 1}`,
          content: paras
        };
      }

      const sourceField = ch?.content ?? ch?.paragraphs ?? ch?.lines ?? ch?.text ?? ch?.body;
      const rawContent = Array.isArray(sourceField)
        ? sourceField
        : typeof sourceField === 'string'
          ? sourceField.split(/\n\s*\n+/)
          : [];

      const cleanContent = rawContent
        .map(p => cleanParagraphString(decodeAndNormalizeText(String(p || ''), encoding)))
        .filter(Boolean);

      return {
        id: String(ch?.id || `chapter_${idx + 1}`),
        order: Number(ch?.order || idx + 1),
        ...(ch?.pageNum ? { pageNum: Number(ch.pageNum) } : ch?.page ? { pageNum: Number(ch.page) } : {}),
        title: cleanParagraphString(
          decodeAndNormalizeText(String(ch?.title || ch?.heading || ch?.name || `Chapter ${idx + 1}`), encoding)
        ),
        content: cleanContent
      };
    })
    .filter(ch => ch.content.length > 0);

  const fullText = chapters.map(c => `${c.title} ${c.content.join(' ')}`).join(' ');
  const language = detectBookLanguage(fullText);

  const cleanStr = (val) =>
    typeof val === 'string' && val.trim() ? decodeAndNormalizeText(val.trim(), encoding) : undefined;

  return {
    chapters,
    importedTitle: cleanStr(rootObj?.title),
    importedAuthor: cleanStr(rootObj?.author),
    importedCategory: cleanStr(rootObj?.category),
    importedPrice:
      rootObj?.price !== undefined && rootObj?.price !== null && rootObj?.price !== '' && !Number.isNaN(Number(rootObj.price))
        ? String(Number(rootObj.price))
        : undefined,
    importedLanguage: cleanStr(rootObj?.language),
    importedCover: typeof rootObj?.cover === 'string' && rootObj.cover.startsWith('http') ? rootObj.cover : undefined,
    importedPdfUrl: typeof rootObj?.pdfUrl === 'string' && rootObj.pdfUrl.startsWith('http') ? rootObj.pdfUrl : undefined,
    importedDescription: cleanStr(rootObj?.description),
    importedQuizzes: Array.isArray(rootObj?.quizzes) ? rootObj.quizzes : undefined,
    importedWords: Array.isArray(rootObj?.words) ? rootObj.words : undefined,
    metadata: buildMetadataSummary(chapters, {
      format: 'json',
      language,
      encoding: encoding === 'auto' ? 'unicode' : encoding,
      totalPages: chapters.length,
      textPages: chapters.length,
      emptyPages: 0,
      isLikelyScanned: chapters.length === 0,
      hasGarbledEncoding: false,
      warnings: chapters.length === 0 ? ['No non-empty chapters found in uploaded JSON.'] : []
    })
  };
}

function buildMetadataSummary(chapters, base) {
  let totalParagraphs = 0;
  let totalWords = 0;

  for (const ch of chapters) {
    const paras = Array.isArray(ch.content) ? ch.content : [];
    totalParagraphs += paras.length;
    for (const p of paras) {
      totalWords += p.trim() ? p.trim().split(/\s+/).length : 0;
    }
  }

  const jsonString = JSON.stringify(chapters);
  const jsonBytes =
    typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(jsonString).length : jsonString.length * 2;

  const warnings = [...(base.warnings || [])];
  if (jsonBytes > 900 * 1024) {
    warnings.push(
      `Chapters JSON size is ${(jsonBytes / 1024).toFixed(0)} KB (close to Firestore's 1 MB document limit). Chapters will still stream via subcollection, or you can trim large filler pages.`
    );
  }

  return {
    ...base,
    totalParagraphs,
    totalWords,
    jsonBytes,
    warnings
  };
}

/**
 * Repairs & normalizes an already-extracted chapters array (e.g. fixing broken Tamil spacing,
 * visual-order vowel signs, or legacy Bamini/TSCII encoding on previously uploaded books).
 */
export function normalizeChaptersArray(chapters = [], encodingMode = 'auto') {
  let effectiveEncoding = encodingMode;
  if (encodingMode === 'auto') {
    const combinedText = (chapters || [])
      .slice(0, 20)
      .map(ch => `${ch?.title || ''} ${Array.isArray(ch?.content) ? ch.content.join(' ') : String(ch?.content || '')}`)
      .join('\n');
    effectiveEncoding = detectTextEncoding(combinedText);
  }

  return (chapters || []).map((ch, idx) => {
    const rawParas = Array.isArray(ch?.content)
      ? ch.content
      : String(ch?.content || '').split(/\n\s*\n+/);
    const fixedParas = rawParas
      .map(p => cleanParagraphString(decodeAndNormalizeText(String(p || ''), effectiveEncoding)))
      .filter(Boolean);

    return {
      id: ch?.id || `chapter_${idx + 1}`,
      order: idx + 1,
      ...(ch?.pageNum ? { pageNum: ch.pageNum } : {}),
      title: cleanParagraphString(decodeAndNormalizeText(String(ch?.title || `Chapter ${idx + 1}`), effectiveEncoding)),
      content: fixedParas.length > 0 ? fixedParas : ['']
    };
  });
}

/**
 * Unified document-to-JSON extractor supporting PDF, EPUB, DOCX, HTML, RTF, TXT/MD, and JSON files.
 */
export async function extractDocumentToBookJson(arrayBuffer, fileName = '', options = {}) {
  const lower = String(fileName || '').toLowerCase();

  if (lower.endsWith('.epub')) {
    return extractEPUBWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.docx')) {
    return extractDOCXWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.xhtml')) {
    return extractHTMLWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.rtf')) {
    return extractRTFWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.json')) {
    return extractJSONWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.text') || lower.endsWith('.csv')) {
    return extractTextWithMetadata(arrayBuffer, options);
  }
  if (lower.endsWith('.doc')) {
    throw new Error(
      'Legacy binary .doc (Word 97-2003) files cannot be parsed directly in the browser. Please Save As .docx, .epub, .rtf, or Unicode PDF and upload again.'
    );
  }
  if (lower.endsWith('.pdf')) {
    return extractPDFWithMetadata(arrayBuffer, options);
  }

  // Fallback by file header magic bytes if extension is missing/unusual
  const head = new Uint8Array(arrayBuffer.slice(0, 8));
  const headStr = String.fromCharCode(...head);
  if (headStr.startsWith('%PDF')) {
    return extractPDFWithMetadata(arrayBuffer, options);
  }
  if (head[0] === 0x50 && head[1] === 0x4b) {
    // ZIP container: distinguish EPUB vs DOCX
    const entries = indexZipEntries(arrayBuffer);
    if (findZipEntry(entries, 'META-INF/container.xml') || findZipEntry(entries, 'mimetype')) {
      return extractEPUBWithMetadata(arrayBuffer, options);
    }
    if (findZipEntry(entries, 'word/document.xml')) {
      return extractDOCXWithMetadata(arrayBuffer, options);
    }
  }
  if (headStr.trimStart().startsWith('{') || headStr.trimStart().startsWith('[')) {
    return extractJSONWithMetadata(arrayBuffer, options);
  }
  return extractTextWithMetadata(arrayBuffer, options);
}

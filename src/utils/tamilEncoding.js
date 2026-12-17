/**
 * Tamil & Multilingual Text Encoding, Visual-to-Logical Reordering,
 * Broken-Spacing Repair, and Language Detection Utilities.
 */

const TAMIL_CONSONANTS = '[\u0B95-\u0BB9]';
const TAMIL_LEFT_MATRAS = '[\u0BC6\u0BC7\u0BC8]';
const TAMIL_CHAR_RE = /[\u0B80-\u0BFF]/g;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;

// Windows-1252 high-byte (0x80-0x9F) -> raw byte normalization for TSCII
const WIN1252_TO_BYTE = new Map([
  ['\u20AC', 0x80], ['\u201A', 0x82], ['\u0192', 0x83], ['\u201E', 0x84],
  ['\u2026', 0x85], ['\u2020', 0x86], ['\u2021', 0x87], ['\u02C6', 0x88],
  ['\u2030', 0x89], ['\u0160', 0x8A], ['\u2039', 0x8B], ['\u0152', 0x8C],
  ['\u017D', 0x8E], ['\u2018', 0x91], ['\u2019', 0x92], ['\u201C', 0x93],
  ['\u201D', 0x94], ['\u2022', 0x95], ['\u2013', 0x96], ['\u2014', 0x97],
  ['\u02DC', 0x98], ['\u2122', 0x99], ['\u0161', 0x9A], ['\u203A', 0x9B],
  ['\u0153', 0x9C], ['\u017E', 0x9E], ['\u0178', 0x9F]
]);

// Standard TSCII 1.7 codepoint table (0x80..0xFE)
const TSCII_MAP = {
  0x80: '\u0BE6', 0x81: '\u0BE7', 0x82: '\u0BB8\u0BCD\u0BB0\u0BC0',
  0x83: '\u0B9C', 0x84: '\u0BB7', 0x85: '\u0BB8', 0x86: '\u0BB9',
  0x87: '\u0B95\u0BCD\u0BB7', 0x88: '\u0B9C\u0BCD', 0x89: '\u0BB7\u0BCD',
  0x8A: '\u0BB8\u0BCD', 0x8B: '\u0BB9\u0BCD', 0x8C: '\u0B95\u0BCD\u0BB7\u0BCD',
  0x8D: '\u0BE8', 0x8E: '\u0BE9', 0x8F: '\u0BEA', 0x90: '\u0BEB',
  0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201C', 0x94: '\u201D',
  0x95: '\u0BEC', 0x96: '\u0BED', 0x97: '\u0BEE', 0x98: '\u0BEF',
  0x99: '\u0B99\u0BC1', 0x9A: '\u0B9E\u0BC1', 0x9B: '\u0B99\u0BC2', 0x9C: '\u0B9E\u0BC2',
  0x9D: '\u0BF0', 0x9E: '\u0BF1', 0x9F: '\u0BF2',
  0xA1: '\u0BBE', 0xA2: '\u0BBF', 0xA3: '\u0BC0', 0xA4: '\u0BC1',
  0xA5: '\u0BC2', 0xA6: '\u0BC6', 0xA7: '\u0BC7', 0xA8: '\u0BC8',
  0xA9: '\u00A9', 0xAA: '\u0BD7', 0xAB: '\u0B85', 0xAC: '\u0B86',
  0xAD: '\u0B87', 0xAE: '\u0B88', 0xAF: '\u0B89', 0xB0: '\u0B8A',
  0xB1: '\u0B8E', 0xB2: '\u0B8F', 0xB3: '\u0B90', 0xB4: '\u0B92',
  0xB5: '\u0B93', 0xB6: '\u0B94', 0xB7: '\u0B83',
  0xB8: '\u0B95', 0xB9: '\u0B99', 0xBA: '\u0B9A', 0xBB: '\u0B9E',
  0xBC: '\u0B9F', 0xBD: '\u0BA3', 0xBE: '\u0BA4', 0xBF: '\u0BA8',
  0xC0: '\u0BAA', 0xC1: '\u0BAE', 0xC2: '\u0BAF', 0xC3: '\u0BB0',
  0xC4: '\u0BB2', 0xC5: '\u0BB5', 0xC6: '\u0BB4', 0xC7: '\u0BB3',
  0xC8: '\u0BB1', 0xC9: '\u0BA9',
  0xCA: '\u0B9F\u0BBF', 0xCB: '\u0B9F\u0BC0',
  0xCC: '\u0B95\u0BC1', 0xCD: '\u0B9A\u0BC1', 0xCE: '\u0B9F\u0BC1', 0xCF: '\u0BA3\u0BC1',
  0xD0: '\u0BA4\u0BC1', 0xD1: '\u0BA8\u0BC1', 0xD2: '\u0BAA\u0BC1', 0xD3: '\u0BAE\u0BC1',
  0xD4: '\u0BAF\u0BC1', 0xD5: '\u0BB0\u0BC1', 0xD6: '\u0BB2\u0BC1', 0xD7: '\u0BB5\u0BC1',
  0xD8: '\u0BB4\u0BC1', 0xD9: '\u0BB3\u0BC1', 0xDA: '\u0BB1\u0BC1', 0xDB: '\u0BA9\u0BC1',
  0xDC: '\u0B95\u0BC2', 0xDD: '\u0B9A\u0BC2', 0xDE: '\u0B9F\u0BC2', 0xDF: '\u0BA3\u0BC2',
  0xE0: '\u0BA4\u0BC2', 0xE1: '\u0BA8\u0BC2', 0xE2: '\u0BAA\u0BC2', 0xE3: '\u0BAE\u0BC2',
  0xE4: '\u0BAF\u0BC2', 0xE5: '\u0BB0\u0BC2', 0xE6: '\u0BB2\u0BC2', 0xE7: '\u0BB5\u0BC2',
  0xE8: '\u0BB4\u0BC2', 0xE9: '\u0BB3\u0BC2', 0xEA: '\u0BB1\u0BC2', 0xEB: '\u0BA9\u0BC2',
  0xEC: '\u0B95\u0BCD', 0xED: '\u0B99\u0BCD', 0xEE: '\u0B9A\u0BCD', 0xEF: '\u0B9E\u0BCD',
  0xF0: '\u0B9F\u0BCD', 0xF1: '\u0BA3\u0BCD', 0xF2: '\u0BA4\u0BCD', 0xF3: '\u0BA8\u0BCD',
  0xF4: '\u0BAA\u0BCD', 0xF5: '\u0BAE\u0BCD', 0xF6: '\u0BAF\u0BCD', 0xF7: '\u0BB0\u0BCD',
  0xF8: '\u0BB2\u0BCD', 0xF9: '\u0BB5\u0BCD', 0xFA: '\u0BB4\u0BCD', 0xFB: '\u0BB3\u0BCD',
  0xFC: '\u0BB1\u0BCD', 0xFD: '\u0BA9\u0BCD', 0xFE: '\u0B87'
};

// Bamini multi-char & single-char mappings (ordered longest-first for multi-char combos)
const BAMINI_MULTI_MAP = [
  ['xs', 'ஔ'],
  ['n[s', 'ஷௌ'],
  ['n]s', 'ஜௌ'],
  ['n\\s', 'ஸௌ'],
  ['n"s', 'ஹௌ'],
  ['n~s', 'க்ஷௌ'],
  ['Z}', 'ணூ'],
  ['J}', 'தூ'],
  ['E}', 'நூ'],
  ['Y}', 'லூ'],
  ['W}', 'றூ'],
  ['D}', 'னூ'],
  ['G+', 'பூ'],
  ['K+', 'மூ'],
  ['A+', 'யூ'],
  ['U+', 'ரூ'],
  ['T+', 'வூ'],
  ['O+', 'ழூ'],
  ['S+', 'ளூ'],
  ['G_', 'பூ'],
  ['K_', 'மூ'],
  ['A_', 'யூ'],
  ['U_', 'ரூ'],
  ['T_', 'வூ'],
  ['O_', 'ழூ'],
  ['S_', 'ளூ']
];

const BAMINI_CHAR_MAP = {
  // Vowels
  'm': 'அ', 'M': 'ஆ', ',': 'இ', '<': 'ஈ', 'c': 'உ', 'C': 'ஊ',
  'v': 'எ', 'V': 'ஏ', 'I': 'ஐ', 'x': 'ஒ', 'X': 'ஓ', '/': 'ஃ',
  // Vowel signs & pulli
  ';': '்', 'h': 'ா', 'p': 'ி', 'P': 'ீ',
  'n': 'ெ', 'N': 'ே', 'i': 'ை',
  // Base consonants
  'f': 'க', 'q': 'ங', 'r': 'ச', 'Q': 'ஞ', 'l': 'ட', 'z': 'ண',
  'j': 'த', 'e': 'ந', 'g': 'ப', 'k': 'ம', 'a': 'ய', 'u': 'ர',
  'y': 'ல', 't': 'வ', 'o': 'ழ', 's': 'ள', 'w': 'ற', 'd': 'ன',
  // Grantha consonants
  ']': 'ஜ', '[': 'ஷ', '\\': 'ஸ', '"': 'ஹ', '~': 'க்ஷ', '`': 'ஸ்ரீ',
  // Ligature syllables
  'F': 'கு', '$': 'கூ',
  'R': 'சு', '#': 'சூ',
  'b': 'டி', 'B': 'டீ', 'L': 'டு', '^': 'டூ',
  'Z': 'ணு', 'J': 'து', 'E': 'நு',
  'G': 'பு', '>': 'பூ',
  'K': 'மு', '%': 'மூ',
  'A': 'யு', 'U': 'ரு', '&': 'ரூ',
  'Y': 'லு', 'T': 'வு', 'O': 'ழு', '*': 'ழூ',
  'S': 'ளு', 'W': 'று', 'D': 'னு'
};

// TAB (Tamil Bilingual) 0xA1..0xFF basic mapping
const TAB_MAP = {
  0xA1: 'ி', 0xA2: 'ீ', 0xA3: 'ு', 0xA4: 'ூ', 0xA6: 'ெ', 0xA7: 'ே', 0xA8: 'ை',
  0xAA: 'ா', 0xAC: '்', 0xAD: 'ௗ',
  0xD0: 'அ', 0xD1: 'ஆ', 0xD2: 'இ', 0xD3: 'ஈ', 0xD4: 'உ', 0xD5: 'ஊ',
  0xD6: 'எ', 0xD7: 'ஏ', 0xD8: 'ஐ', 0xD9: 'ஒ', 0xDA: 'ஓ', 0xDB: 'ஔ', 0xDC: 'ஃ',
  0xDD: 'க', 0xDE: 'ங', 0xDF: 'ச', 0xE0: 'ஞ', 0xE1: 'ட', 0xE2: 'ண',
  0xE3: 'த', 0xE4: 'ந', 0xE5: 'ப', 0xE6: 'ம', 0xE7: 'ய', 0xE8: 'ர',
  0xE9: 'ல', 0xEA: 'வ', 0xEB: 'ழ', 0xEC: 'ள', 0xED: 'ற', 0xEE: 'ன',
  0xEF: 'ஸ', 0xF0: 'ஷ', 0xF1: 'ஜ', 0xF2: 'ஹ', 0xF3: 'க்ஷ', 0xF4: 'ஸ்ரீ'
};

/**
 * Converts TSCII-encoded text to logical Tamil Unicode.
 */
export function convertTsciiToUnicode(text) {
  if (!text) return '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = WIN1252_TO_BYTE.has(ch) ? WIN1252_TO_BYTE.get(ch) : ch.charCodeAt(0);
    if (code >= 0x80 && code <= 0xFE && TSCII_MAP[code]) {
      out += TSCII_MAP[code];
    } else {
      out += ch;
    }
  }
  return reorderAndNormalizeTamil(out);
}

/**
 * Converts Bamini-encoded text to logical Tamil Unicode.
 */
export function convertBaminiToUnicode(text) {
  if (!text) return '';
  let out = '';
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (const [seq, repl] of BAMINI_MULTI_MAP) {
      if (text.startsWith(seq, i)) {
        out += repl;
        i += seq.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = text[i];
    // Preserve numbers and normal whitespace
    if (BAMINI_CHAR_MAP[ch] !== undefined) {
      out += BAMINI_CHAR_MAP[ch];
    } else {
      out += ch;
    }
    i++;
  }
  return reorderAndNormalizeTamil(out);
}

// Vanavil-Avvaiyar / STMZH legacy Tamil font mapping
// Note: Unlike Bamini, Vanavil keeps ',' as comma, uses 'b' for ெ, 'H' for ழ,
// and uses Windows-1252 high-bytes (¡, ¥, ©, «, ®, ‰, Š, ‹, œ, Ä, Ç, á, â, ü, etc.) for மெய் & உயிர்மெய் glyphs.
const VANAVIL_MULTI_MAP = [
  ['jÄ¿P®', 'தமிழறிஞர்'],
  ['jÄ¿', 'தமிழு'],
  ['xs', 'ஔ'],
  ['Z}', 'ணூ'],
  ['J}', 'தூ'],
  ['E}', 'நூ'],
  ['Y}', 'லூ'],
  ['W}', 'றூ'],
  ['D}', 'னூ'],
  ['G+', 'பூ'],
  ['K+', 'மூ'],
  ['A+', 'யூ'],
  ['U+', 'ரூ'],
  ['T+', 'வூ'],
  ['O+', 'ழூ'],
  ['S+', 'ளூ']
];

const VANAVIL_CHAR_MAP = {
  // Vowels
  'm': 'அ', 'M': 'ஆ', 'Ï': 'இ', 'ï': 'இ', '<': 'ஈ', 'c': 'உ', 'C': 'ஊ',
  'v': 'எ', 'V': 'ஏ', 'I': 'ஐ', 'x': 'ஒ', 'X': 'ஓ',
  // Vowel signs
  'h': 'ா', 'b': 'ெ', 'n': 'ே', 'i': 'ை',
  // Base consonants
  'f': 'க', 'q': 'ங', 'r': 'ச', 'Q': 'ஞ', 'l': 'ட', 'z': 'ண',
  'j': 'த', 'e': 'ந', 'g': 'ப', 'k': 'ம', 'a': 'ய', 'u': 'ர',
  'y': 'ல', 't': 'வ', 'H': 'ழ', 's': 'ள', 'w': 'ற', 'd': 'ன',
  'P': 'ஞ',
  // High-byte / Windows-1252 pulli consonants (மெய்)
  '¡': 'க்', '¢': 'ச்', '£': 'ட்', '¤': 'த்', '¥': 'ப்',
  'ª': 'ந்', '©': 'ண்', '«': 'ம்', '®': 'ர்',
  '‰': 'ற்', 'Š': 'ஞ்', '‹': 'ன்', 'Œ': 'ய்', 'œ': 'ழ்', 'š': 'ல்', 'Ÿ': 'ள்',
  // High-byte / Windows-1252 precomposed syllables
  'Ä': 'மி', 'Æ': 'யி', 'Ç': 'ரி', 'È': 'லி', 'Ë': 'ளி',
  'Ó': 'சீ', 'á': 'சி', 'â': 'தி',
  'î': 'வு', 'ò': 'பு', 'ü': 'நூ',
  '¿': 'றி',
  // Syllables in Vanavil/STMZH
  'O': 'டி', '\u039F': 'டி', '\u041E': 'டி',
  'F': 'கு', '$': 'கூ',
  'R': 'சு', '#': 'சூ',
  'L': 'டு', '^': 'டூ',
  'Z': 'ணு', 'J': 'து', 'E': 'நு',
  'G': 'பு', '>': 'பூ',
  'K': 'மு', '%': 'மூ',
  'A': 'யு', 'U': 'ரு', '&': 'ரூ',
  'Y': 'லு', 'T': 'வு', '*': 'ழூ',
  'S': 'ளு', 'W': 'று', 'D': 'னு'
};

const PARTIAL_VANAVIL_HIGH_MAP = {
  'Ï': 'இ', 'ï': 'இ', 'ª': 'ந்', 'ò': 'பு', 'š': 'ல்', 'Ÿ': 'ள்',
  'Æ': 'யி', 'Ë': 'ளி', 'È': 'லி', 'î': 'வு', 'Œ': 'ய்', 'Ó': 'சீ',
  'Ä': 'மி', 'Ç': 'ரி', 'á': 'சி', 'â': 'தி', 'ü': 'நூ',
  '¥': 'ப்', '©': 'ண்', '«': 'ம்', '®': 'ர்',
  '‰': 'ற்', 'Š': 'ஞ்', '‹': 'ன்', 'œ': 'ழ்'
};

/**
 * Repairs leftover Vanavil/STMZH legacy glyphs inside already-partially-converted Tamil Unicode text
 * without touching valid English words.
 */
export function repairPartialVanavilInTamil(text) {
  if (!text || !/[\u0B80-\u0BFF]/.test(text)) return text;
  let fixed = text;

  // Context-sensitive multi-char fixes first
  fixed = fixed.replace(/தமி¿[Pஞ]/g, 'தமிழறிஞ');
  fixed = fixed.replace(/தமி¿/g, 'தமிழு');
  fixed = fixed.replace(/எ[¡\u01C3]தி/g, 'எழுதி');
  // Standalone 2+ high-byte Vanavil tokens inside Tamil prose (e.g. "ïª" -> "இந்")
  fixed = fixed.replace(/[ÏïªòšŸÆËÈîŒÓÄÇáâü¥©«®‰Š‹œ]{2,}/g, seq =>
    Array.from(seq, c => PARTIAL_VANAVIL_HIGH_MAP[c] || c).join('')
  );

  const highGlyphRe =
    /([\u0B80-\u0BFF])[ÏïªòšŸÆËÈîŒÓÄÇáâü¥©«®‰Š‹œ]|([ÏïªòšŸÆËÈîŒÓÄÇáâü¥©«®‰Š‹œ])(?=[\u0B80-\u0BFF])/g;
  const replaceHighGlyphs = (input) =>
    input.replace(highGlyphRe, (m, prevTamil, leadingGlyph) => {
      if (prevTamil) {
        const g = m.slice(prevTamil.length);
        return prevTamil + (PARTIAL_VANAVIL_HIGH_MAP[g] || g);
      }
      return PARTIAL_VANAVIL_HIGH_MAP[leadingGlyph] || leadingGlyph;
    });

  // Pass 1 & 2: expand adjacent high-byte glyphs
  fixed = replaceHighGlyphs(fixed);
  fixed = replaceHighGlyphs(fixed);

  // Replace '¿' -> 'றி', 'P' -> 'ஞ', 'O'/'Ο'/'О' -> 'டி' ONLY when attached directly to Tamil letters
  fixed = fixed.replace(/([\u0B80-\u0BFF])¿|¿(?=[\u0B80-\u0BFFPî])/g, (_, prev) => (prev ? `${prev}றி` : 'றி'));
  fixed = fixed.replace(/([\u0B80-\u0BFF])P(?=[\u0B80-\u0BFF])/g, '$1ஞ');
  fixed = fixed.replace(/([\u0B80-\u0BFF])[O\u039F\u041E](?=[\u0B80-\u0BFFš\s\p{P}]|$)/gu, '$1டி');

  // Pass 3: resolve any remaining high-byte glyphs now adjacent to newly converted Tamil (e.g. 'î' after 'றி', 'š' after 'டி')
  fixed = replaceHighGlyphs(fixed);

  return fixed;
}

/**
 * Converts Vanavil-Avvaiyar / STMZH legacy Tamil text to logical Tamil Unicode.
 */
export function convertVanavilToUnicode(text) {
  if (!text) return '';
  let out = '';
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (const [seq, repl] of VANAVIL_MULTI_MAP) {
      if (text.startsWith(seq, i)) {
        out += repl;
        i += seq.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = text[i];
    if (VANAVIL_CHAR_MAP[ch] !== undefined) {
      out += VANAVIL_CHAR_MAP[ch];
    } else {
      out += ch;
    }
    i++;
  }
  return reorderAndNormalizeTamil(out);
}

/**
 * Converts TAB-encoded text to logical Tamil Unicode.
 */
export function convertTabToUnicode(text) {
  if (!text) return '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = WIN1252_TO_BYTE.has(ch) ? WIN1252_TO_BYTE.get(ch) : ch.charCodeAt(0);
    if (code >= 0xA1 && code <= 0xFF && TAB_MAP[code]) {
      out += TAB_MAP[code];
    } else {
      out += ch;
    }
  }
  return reorderAndNormalizeTamil(out);
}

/**
 * Reorders visual-order Tamil left-side vowel signs (ெ, ே, ை) to logical Unicode order,
 * merges split two-part vowel signs (ெ+ா->ொ, ே+ா->ோ, ெ+ௗ->ௌ), and applies NFC normalization.
 */
export function reorderAndNormalizeTamil(text) {
  if (!text || typeof text !== 'string') return '';

  // Remove stray BOM, null bytes, and zero-width space noise (preserve ZWJ/ZWNJ)
  let cleaned = text.replace(/[\u0000\uFEFF\u200B]/g, '');
  cleaned = repairPartialVanavilInTamil(cleaned);

  // Remove illegal spaces before non-left combining vowel signs / pulli
  // (Do not strip space before ெ/ே/ை when followed by a consonant, because visual-order Tamil words start with ெ/ே/ை!)
  cleaned = cleaned.replace(/([\u0B85-\u0BB9])\s+([\u0B82\u0BBE-\u0BC2\u0BCA-\u0BCD\u0BD7])/g, '$1$2');
  cleaned = cleaned.replace(/\s+([\u0B82\u0BBE-\u0BC2\u0BCA-\u0BCD\u0BD7])/g, '$1');
  cleaned = cleaned.replace(/([\u0B95-\u0BB9])\s+([\u0BC6\u0BC7\u0BC8])(?![\u0B95-\u0BB9])/g, '$1$2');

  // If no Tamil characters exist, still apply NFC for any other Unicode script (e.g., accented Latin, Devanagari)
  if (!/[\u0B80-\u0BFF]/.test(cleaned)) {
    return cleaned.normalize('NFC');
  }

  // Detect visual-order Tamil: left matra (ெ, ே, ை) appearing at word start or after vowel/matra/pulli before consonant
  const invalidLogicalMatches = cleaned.match(
    /(?:^|[\s\p{P}\u0B85-\u0B94\u0BBE-\u0BCD\u0BD7])[\u0BC6\u0BC7\u0BC8](?=[\u0B95-\u0BB9])/gu
  );
  const validWordEndMatraMatches = cleaned.match(
    /[\u0B95-\u0BB9][\u0BC6\u0BC7\u0BC8](?=[\s\p{P}]|$)/gu
  );

  const invalidCount = invalidLogicalMatches ? invalidLogicalMatches.length : 0;
  const validEndCount = validWordEndMatraMatches ? validWordEndMatraMatches.length : 0;

  // Remove space between a misplaced leading left-matra and its consonant
  cleaned = cleaned.replace(
    new RegExp(`(^|[\\s\\p{P}\\u0B85-\\u0B94\\u0BBE-\\u0BCD\\u0BD7])(${TAMIL_LEFT_MATRAS})\\s+(${TAMIL_CONSONANTS})`, 'gu'),
    '$1$2$3'
  );

  if (invalidCount > 0 && (validEndCount === 0 || invalidCount >= validEndCount)) {
    // Document/chunk is visual-order: swap all left matra + (க்ஷ | consonant)
    cleaned = cleaned.replace(
      new RegExp(`(${TAMIL_LEFT_MATRAS})(\\u0B95\\u0BCD\\u0BB7|${TAMIL_CONSONANTS})`, 'g'),
      '$2$1'
    );
  } else if (invalidCount > 0) {
    // Mixed or partial visual-order: only fix unambiguously invalid logical positions
    cleaned = cleaned.replace(
      new RegExp(`(^|[\\s\\p{P}\\u0B85-\\u0B94\\u0BBE-\\u0BCD\\u0BD7])(${TAMIL_LEFT_MATRAS})(\\u0B95\\u0BCD\\u0BB7|${TAMIL_CONSONANTS})`, 'gu'),
      '$1$3$2'
    );
  }

  // Combine split two-part Tamil vowel signs into canonical Unicode forms
  cleaned = cleaned
    .replace(new RegExp(`(${TAMIL_CONSONANTS})\\u0BC6\\u0BBE`, 'g'), '$1\u0BCA') // கொ
    .replace(new RegExp(`(${TAMIL_CONSONANTS})\\u0BC7\\u0BBE`, 'g'), '$1\u0BCB') // கோ
    .replace(new RegExp(`(${TAMIL_CONSONANTS})\\u0BC6\\u0BD7`, 'g'), '$1\u0BCC') // கௌ
    .replace(/\u0B92\u0BD7/g, '\u0B94'); // ஒ + ௗ -> ஔ

  return cleaned.normalize('NFC');
}

const VALID_SINGLE_AKSHARA_WORDS = new Set([
  'அ', 'ஆ', 'இ', 'ஈ', 'உ', 'ஊ', 'எ', 'ஏ', 'ஐ', 'ஒ', 'ஓ',
  'கை', 'தை', 'நை', 'பை', 'மை', 'வை', 'வா', 'தா', 'போ', 'நீ',
  'தீ', 'பூ', 'கோ', 'மா', 'பா', 'நா', 'சீ', 'சே', 'வே', 'நோ',
  'கா', 'சா', 'யா', 'தூ', 'மூ', 'பீ', 'நீ'
]);

/**
 * Repairs Tamil text where PDF extraction inserted spaces between individual syllables/letters
 * (e.g. "த மி ழ் பு த் த க ம்" -> "தமிழ் புத்தகம்").
 */
export function repairBrokenTamilSpacing(text) {
  if (!text || !/[\u0B80-\u0BFF]/.test(text)) return text;

  let fixed = reorderAndNormalizeTamil(text);

  // Rule 1: A bare consonant+pulli (e.g. "ழ்", "க்", "ட்") is never a standalone word in Tamil; attach to previous Tamil char
  fixed = fixed.replace(/([\u0B85-\u0BC8\u0BCA-\u0BCD])\s+([\u0B95-\u0BB9]\u0BCD)(?=[\s\p{P}]|$)/gu, '$1$2');

  // Rule 2: If a line/text has fragmented single-syllable Tamil tokens (not valid 1-syllable Tamil words),
  // rejoin them cleanly while preserving real word boundaries (e.g. after a pulli-ended multi-char word unless followed by a broken syllable).
  const singleAksharaRe = /^(?:[\u0B85-\u0B94]|[\u0B95-\u0BB9][\u0BBE-\u0BCC\u0BD7]?)$/;
  const aksharaPlusPulliRe = /^[\u0B95-\u0BB9][\u0BBE-\u0BCC\u0BD7]?[\u0B95-\u0BB9]\u0BCD$/;
  const hasBrokenTokens = fixed
    .split(/\s+/)
    .filter(t => singleAksharaRe.test(t) && !VALID_SINGLE_AKSHARA_WORDS.has(t)).length >= 2;

  if (hasBrokenTokens) {
    const parts = fixed.split(/(\s+)/);
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (/^\s+$/.test(part)) {
        const prev = out[out.length - 1] || '';
        const next = parts[i + 1] || '';
        const prevIsBrokenSingle = singleAksharaRe.test(prev) && !VALID_SINGLE_AKSHARA_WORDS.has(prev);
        const nextIsBrokenSingle = singleAksharaRe.test(next) && !VALID_SINGLE_AKSHARA_WORDS.has(next);
        const prevEndsPulli = /[\u0B95-\u0BB9]\u0BCD$/.test(prev);
        const nextIsShortPulliFragment = aksharaPlusPulliRe.test(next);

        if (prevIsBrokenSingle && /[\u0B80-\u0BFF]/.test(next)) {
          continue; // drop space after broken single syllable like "த மிழ்"
        }
        if (prevEndsPulli && (nextIsBrokenSingle || (nextIsShortPulliFragment && out.length >= 1 && !/[\u0B95-\u0BB9]\u0BCD$/.test(prev.slice(0, -2))))) {
          // Join "புத்" + "த" or "புத்த" + "கம்" when inside a broken-token sequence
          if (nextIsBrokenSingle) continue;
        }
        if (nextIsShortPulliFragment && prevIsBrokenSingle) {
          continue;
        }
        // Also if prev ended with a non-pulli Tamil syllable and next is a short pulli fragment ("த" + "கம்")
        if (prev && /[\u0B85-\u0BCC\u0BD7]$/.test(prev) && nextIsShortPulliFragment && prev.length <= 4) {
          continue;
        }
        out.push(part);
      } else {
        out.push(part);
      }
    }
    fixed = out.join('');
    // Inside fragmented lines, rejoin geminate consonant splits (e.g. "கொடுக் கப் பட் டது" -> "கொடுக்கப்பட்டது", "வணக் கம்" -> "வணக்கம்")
    fixed = fixed.replace(/([\u0B95-\u0BB9])\u0BCD\s+(?=\1)/g, '$1\u0BCD');
  }

  return fixed.normalize('NFC');
}

/**
 * Detects whether a font name indicates a legacy Tamil encoding.
 * @returns {'bamini'|'vanavil'|'tscii'|'tab'|null}
 */
export function detectLegacyTamilFontName(fontName = '') {
  const lower = String(fontName).toLowerCase();
  if (!lower) return null;
  if (/(vanavil|avvaiyar|stmzh|senthamil|sr-tamil|shree-tam|gee_tamil|lt-tm|dinamani|murasoli)/i.test(lower)) {
    return 'vanavil';
  }
  if (/(bamini|baamini|kalaham|inaimathi|anjal)/i.test(lower)) {
    return 'bamini';
  }
  if (/tscii|mylai|tsc_/i.test(lower)) {
    return 'tscii';
  }
  if (/\btab\b|\btam\b|tab_|tam_/i.test(lower)) {
    return 'tab';
  }
  return null;
}

/**
 * Heuristically detects legacy Tamil encoding from raw extracted text when Unicode Tamil is absent.
 * @returns {'unicode'|'vanavil'|'tscii'|'bamini'|'tab'}
 */
export function detectTextEncoding(text = '') {
  if (!text) return 'unicode';
  // If valid Unicode Tamil is already present, check if it still contains mixed Vanavil high-byte leftovers
  const tamilMatches = text.match(TAMIL_CHAR_RE);
  if (tamilMatches && tamilMatches.length >= 5) {
    if (
      /([\u0B80-\u0BFF][ÏïªòšŸÆËÈîŒÓ¿]|[ÏïªòšŸÆËÈîŒÓ¿][\u0B80-\u0BFF]|[\u0B80-\u0BFF][O\u039F\u041E]|[\u0B80-\u0BFF]P[\u0B80-\u0BFF]|எ¡தி)/.test(
        text
      )
    ) {
      return 'vanavil-partial';
    }
    return 'unicode';
  }

  // Check TSCII first: TSCII uses high-byte 0xA1..0xFE for almost every Tamil letter with almost no ASCII a-z letters
  const tsciiChars = text.match(/[\u00A1-\u00AB\u00B8-\u00FE]/g) || [];
  const asciiLetters = text.match(/[a-zA-Z]/g) || [];
  if (
    tsciiChars.length >= 12 &&
    tsciiChars.length / Math.max(1, text.length) > 0.25 &&
    asciiLetters.length <= tsciiChars.length * 0.25
  ) {
    return 'tscii';
  }

  // Check Vanavil / STMZH signature: pulli symbols (®, «, ¥, ©, ¡, ‰, Š, ‹, œ, š, Ÿ, ª, Œ) + ASCII base consonants
  const vanavilPulliMatches = text.match(/[a-zA-Z\u00C0-\u00FF][®«¥©¡‰Š‹œšŸªŒ]/g);
  const vanavilSyllables = text.match(/[ÄÇáâüÆËÈÏïîòÓ]/g);
  if (
    asciiLetters.length >= 4 &&
    ((vanavilPulliMatches && vanavilPulliMatches.length >= 2) ||
      (vanavilSyllables && vanavilSyllables.length >= 2 && /[®«¥©¡‰Š‹œšŸªŒ]/.test(text)))
  ) {
    return 'vanavil';
  }

  if (tsciiChars.length >= 12 && tsciiChars.length / Math.max(1, text.length) > 0.12) {
    return 'tscii';
  }

  // Check Bamini signature: ";" right after Bamini consonant keys [fqrjklzmegaytsodw]
  // combined with near-zero common English words (semicolons in English never occur mid-word multiple times without English stopwords)
  const baminiPulliMatches = text.match(/[fqrjklzmegaytsodw];/g);
  if (baminiPulliMatches && baminiPulliMatches.length >= 3) {
    const words = text.match(LATIN_WORD_RE) || [];
    const commonEnglish = new Set([
      'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'are', 'was',
      'not', 'you', 'but', 'all', 'is', 'in', 'to', 'of', 'it', 'on', 'as', 'be', 'at', 'by', 'or'
    ]);
    const englishHits = words.filter(w => commonEnglish.has(w.toLowerCase())).length;
    if ((englishHits === 0 && baminiPulliMatches.length >= 3) || (baminiPulliMatches.length >= 6 && englishHits < words.length * 0.08)) {
      return 'bamini';
    }
  }

  return 'unicode';
}

/**
 * Normalizes text according to the specified or auto-detected encoding.
 */
export function decodeAndNormalizeText(text, encodingMode = 'auto') {
  if (!text || typeof text !== 'string') return '';

  const mode = encodingMode === 'auto' ? detectTextEncoding(text) : encodingMode;

  if (mode === 'vanavil-partial') return repairBrokenTamilSpacing(repairPartialVanavilInTamil(text));
  if (mode === 'vanavil') return convertVanavilToUnicode(text);
  if (mode === 'bamini') return convertBaminiToUnicode(text);
  if (mode === 'tscii') return convertTsciiToUnicode(text);
  if (mode === 'tab') return convertTabToUnicode(text);

  return repairBrokenTamilSpacing(text);
}

/**
 * Detects the dominant language(s) of a book text.
 * @returns {{ code: string, label: string, tamilChars: number, latinChars: number, otherScriptChars: number }}
 */
export function detectBookLanguage(text = '') {
  if (!text) {
    return { code: 'en', label: 'English', tamilChars: 0, latinChars: 0, otherScriptChars: 0 };
  }

  const tamilChars = (text.match(/[\u0B80-\u0BFF]/g) || []).length;
  const latinChars = (text.match(/[A-Za-z]/g) || []).length;
  const otherScriptChars = (text.match(/[\u0900-\u0D7F\u0600-\u06FF\u4E00-\u9FFF]/g) || []).length - tamilChars;

  const totalLetters = Math.max(1, tamilChars + latinChars + Math.max(0, otherScriptChars));
  const tamilRatio = tamilChars / totalLetters;
  const latinRatio = latinChars / totalLetters;

  if (tamilChars > 20 && tamilRatio >= 0.65) {
    return { code: 'ta', label: 'Tamil', tamilChars, latinChars, otherScriptChars };
  }
  if (tamilChars > 20 && latinChars > 20 && tamilRatio >= 0.15 && latinRatio >= 0.15) {
    return { code: 'ta-en', label: 'Tamil + English', tamilChars, latinChars, otherScriptChars };
  }
  if (otherScriptChars > tamilChars && otherScriptChars > latinChars) {
    return { code: 'multilingual', label: 'Multilingual Unicode', tamilChars, latinChars, otherScriptChars };
  }
  return { code: 'en', label: 'English', tamilChars, latinChars, otherScriptChars };
}

/**
 * Checks whether extracted text shows signs of missing ToUnicode CMap / garbled glyphs.
 */
export function analyzeTextQuality(text = '') {
  if (!text) return { replacementCount: 0, puaCount: 0, controlCount: 0, isGarbled: false };
  const replacementCount = (text.match(/\uFFFD/g) || []).length;
  const puaCount = (text.match(/[\uE000-\uF8FF]/g) || []).length;
  const controlCount = (text.match(/[\u0001-\u0008\u000E-\u001F]/g) || []).length;
  const badRatio = (replacementCount + puaCount + controlCount) / Math.max(1, text.length);
  return {
    replacementCount,
    puaCount,
    controlCount,
    isGarbled: badRatio > 0.08 && (replacementCount + puaCount + controlCount) > 10
  };
}

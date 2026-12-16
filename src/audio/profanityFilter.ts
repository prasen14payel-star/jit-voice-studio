export interface CensoredPart {
  type: 'text' | 'beep';
  value: string;
}

export interface CensorResult {
  maskedText: string;
  parts: CensoredPart[];
  censoredCount: number;
  hasProfanity: boolean;
}

// Multilingual profanity & abusive terms list (English, Bengali, Hindi + common transliterations)
const ENGLISH_PROFANITY = [
  'fuck',
  'fucking',
  'fucked',
  'fucker',
  'shit',
  'shitty',
  'bullshit',
  'bitch',
  'bitches',
  'bastard',
  'asshole',
  'dick',
  'cock',
  'pussy',
  'cunt',
  'whore',
  'slut',
  'motherfucker',
  'mf',
  'damn',
  'bloodyhell',
  'idiot',
  'moron',
  'dumbass',
  'jackass',
  'douchebag',
  'scumbag',
  'wanker',
  'prick',
];

const ROMANIZED_INDIC_PROFANITY = [
  'madarchod',
  'behenchod',
  'bhenchod',
  'bhosdike',
  'bhosadi',
  'chutiya',
  'chutiyapa',
  'chut',
  'lund',
  'lauda',
  'lawda',
  'gaand',
  'gandu',
  'harami',
  'haramkhor',
  'kamina',
  'kamine',
  'kutta',
  'kutti',
  'kutte',
  'saala',
  'sala',
  'saali',
  'randi',
  'suar',
  'ullu',
  'gadha',
  'bokachoda',
  'boka choda',
  'khankir',
  'khanki',
  'magi',
  'choda',
  'chudi',
  'bara',
  'bal',
  'baal',
  'shuor',
  'haramjada',
  'haramzadi',
  'khankirchhele',
  'gud',
  'dhon',
];

const BENGALI_PROFANITY = [
  'বোকাচোদা',
  'চোদা',
  'চুদ',
  'চুদি',
  'খানকি',
  'খানকির',
  'মাগী',
  'মাগি',
  'হারামি',
  'হারামজাদা',
  'হারামজাদী',
  'শুয়োর',
  'কুত্তা',
  'কুত্তার',
  'শালার',
  'শালা',
  'বাড়া',
  'ধোন',
  'গুদ',
  'বালের',
  'মাদারচোদ',
  'বাইনচোদ',
  'গান্ডু',
  'চুতিয়া',
];

const HINDI_PROFANITY = [
  'मादरचोद',
  'बहनचोद',
  'भोसड़ीके',
  'भोसडीके',
  'चूतिया',
  'चूत',
  'लंड',
  'लौड़ा',
  'गांडू',
  'गांड',
  'हरामी',
  'हरामखोर',
  'कमीना',
  'कमीने',
  'कुत्ता',
  'कुत्ते',
  'रंडी',
  'साला',
  'साली',
  'सुअर',
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ASCII_WORDS = [...ENGLISH_PROFANITY, ...ROMANIZED_INDIC_PROFANITY]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegex);

const UNICODE_WORDS = [...BENGALI_PROFANITY, ...HINDI_PROFANITY]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegex);

const ASCII_REGEX = new RegExp(`\\b(${ASCII_WORDS.join('|')})\\b`, 'gi');
// For Bengali/Devanagari scripts, match bounded by whitespace, punctuation, or string edges
const UNICODE_REGEX = new RegExp(
  `(?<=^|[\\s।,.;:!?'"“”‘’()\\-–—])(${UNICODE_WORDS.join('|')})(?=$|[\\s।,.;:!?'"“”‘’()\\-–—])`,
  'gu'
);

export function censorProfanity(inputText: string): CensorResult {
  if (!inputText || !inputText.trim()) {
    return {
      maskedText: inputText,
      parts: [{ type: 'text', value: inputText }],
      censoredCount: 0,
      hasProfanity: false,
    };
  }

  // Collect all match intervals [start, end, original]
  const matches: Array<{ start: number; end: number; original: string }> = [];

  for (const m of inputText.matchAll(ASCII_REGEX)) {
    if (m.index !== undefined) {
      matches.push({ start: m.index, end: m.index + m[0].length, original: m[0] });
    }
  }

  for (const m of inputText.matchAll(UNICODE_REGEX)) {
    if (m.index !== undefined) {
      matches.push({ start: m.index, end: m.index + m[0].length, original: m[0] });
    }
  }

  if (matches.length === 0) {
    return {
      maskedText: inputText,
      parts: [{ type: 'text', value: inputText }],
      censoredCount: 0,
      hasProfanity: false,
    };
  }

  // Sort and deduplicate overlapping matches
  matches.sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number; original: string }> = [];
  for (const m of matches) {
    const prev = merged[merged.length - 1];
    if (!prev || m.start >= prev.end) {
      merged.push(m);
    }
  }

  const parts: CensoredPart[] = [];
  let cursor = 0;
  let maskedText = '';

  for (const m of merged) {
    if (m.start > cursor) {
      const chunk = inputText.slice(cursor, m.start);
      parts.push({ type: 'text', value: chunk });
      maskedText += chunk;
    }
    parts.push({ type: 'beep', value: m.original });
    maskedText += '[BEEP]';
    cursor = m.end;
  }

  if (cursor < inputText.length) {
    const tail = inputText.slice(cursor);
    parts.push({ type: 'text', value: tail });
    maskedText += tail;
  }

  return {
    maskedText,
    parts,
    censoredCount: merged.length,
    hasProfanity: merged.length > 0,
  };
}

// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import type { SfxType } from '../types/studio';

/**
 * Matches bracketed or parenthesized SFX / stage-direction cues such as:
 * - [SFX: ঝিঁঝিঁ... হু... হু... বাতাসের শব্দ...]
 * - [SFX: বিকট চিৎকার...]
 * - [SFX: ঝন... ঝন... হা... হা... হা...]
 * - [Sound: ...]
 * - (SFX: ...) or (দরজা খোলার শব্দ)
 */
export const WRITTEN_SFX_TAG_REGEX =
  /(?:\[\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?\s*([^\]]+?)\s*\]|\(\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?\s*([^)]+?)\s*\)|\(\s*([^)]*?(?:শব্দ|আওয়াজ|আওয়াজ|চিৎকার|হাসি|অট্টহাসি|কান্না|বাতাস|বৃষ্টি|বজ্রপাত|দরজা|ঝনঝন|ঝন|ঝিঁঝিঁ|পায়ের|পায়ের|হু\s*হু|হা\s*হা|sound|sfx|creak|scream|shatter|crash|thunder|wind|rain|splash|footstep|laugh)[^)]*?)\s*\)|\[\s*([^\]]*?(?:শব্দ|আওয়াজ|আওয়াজ|চিৎকার|হাসি|অট্টহাসি|কান্না|বাতাস|বৃষ্টি|বজ্রপাত|দরজা|ঝনঝন|ঝন|ঝিঁঝিঁ|পায়ের|পায়ের|হু\s*হু|হা\s*হা|sound|sfx|creak|scream|shatter|crash|thunder|wind|rain|splash|footstep|laugh)[^\]]*?)\s*\])/gi;

/**
 * Classifies a written SFX description (Bengali, Hindi, or English) into 1 or more procedural Foley cues.
 * Supports compound descriptions like "[SFX: ঝন... ঝন... হা... হা... হা...]" -> ['glass_shatter', 'ghost_laugh'].
 */
export function classifySfxDescription(description: string): SfxType[] {
  const d = description.toLowerCase();
  const matched: SfxType[] = [];

  const pushUnique = (sfx: SfxType) => {
    if (!matched.includes(sfx)) {
      matched.push(sfx);
    }
  };

  if (/(ঝন|ঝন্|কাঁচ|কাচ|ভাঙ|crash|shatter|smash|glass|break|টুকরো|छन|कांच|टूटना)/i.test(d)) {
    pushUnique('glass_shatter');
  }
  if (/(বিকট\s*চিৎকার|চিৎকার|আর্তনাদ|ভৌতিক\s*চিৎকার|scream|shriek|horror|scary|yell|चिल्ला|चीख)/i.test(d)) {
    pushUnique('horror_scream');
  }
  if (/(হা[\s.]*হা|অট্টহাসি|ভৌতিক\s*হাসি|শয়তানি\s*হাসি|ghost.*laugh|evil.*laugh|cackle|laugh|হাসি|হেসে|हंस|अट्टहास)/i.test(d)) {
    pushUnique('ghost_laugh');
  }
  if (/(ঝিঁঝিঁ|ঝিঁঝি|হু[\s.]*হু|বাতাস|হাওয়া|হাওয়া|রাত|নিশুতি|wind|night|cricket|howl|breeze|हवा|रात|झींगुर)/i.test(d)) {
    pushUnique('night_wind');
  }
  if (/(দরজা|কড়া|কড়া|খুল|খোলা|door|creak|knock|latch|दरवाजा|खटखट)/i.test(d)) {
    pushUnique('door');
  }
  if (/(বজ্র|বাজ|বিদ্যুৎ|ঝড়|ঝড়|গর্জন|thunder|storm|lightning|तूफान|बिजली|गड़गड़ाहट)/i.test(d)) {
    pushUnique('thunder');
  }
  if (/(বৃষ্টি|বর্ষা|টিপটিপ|ঝমঝম|rain|drizzle|pour|बारिश|बरसात)/i.test(d)) {
    pushUnique('rain');
  }
  if (/(পুকুর|জল|পানি|নদী|ঢেউ|ঝাঁপ|ছলাৎ|water|splash|river|pond|dive|पानी|तालाब|छपाक)/i.test(d)) {
    pushUnique('water_splash');
  }
  if (/(পায়ের|পায়ের|পদশব্দ|কদম|হাঁটা|পায়ে|footstep|step|walk|कदम|आहट)/i.test(d)) {
    pushUnique('footsteps');
  }
  if (/(কান্না|কাঁদ|ফুঁপিয়ে|sob|cry|weep|रोना|सिसक)/i.test(d)) {
    pushUnique('cry_sfx');
  }

  if (matched.length === 0) {
    pushUnique('night_wind');
  }
  return matched;
}

export function stripWrittenSfxTags(text: string): string {
  const regex = new RegExp(WRITTEN_SFX_TAG_REGEX.source, 'gi');
  return text
    .replace(regex, ' ')
    .replace(/\[(?:sfx|sound|fx)[^\]]*\]/gi, ' ')
    .replace(/\((?:sfx|sound|fx)[^)]*\)/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isInvalidSfxSpeakerName(name: string): boolean {
  const clean = name.trim().toLowerCase();
  return (
    !clean ||
    clean.startsWith('[sfx') ||
    clean.startsWith('(sfx') ||
    clean === 'sfx' ||
    clean === 'sound' ||
    clean === 'effect' ||
    clean === 'fx'
  );
}

export interface ParsedStoryBlock {
  type: 'text' | 'sfx';
  text: string;
  sfxList: SfxType[];
}

/**
 * Splits raw story text into clean spoken/narration blocks and procedural Foley SFX blocks,
 * completely stripping bracketed/parenthesized [SFX: ...] instructions so TTS never reads them.
 */
export function splitTextAndWrittenSfx(rawText: string): ParsedStoryBlock[] {
  const regex = new RegExp(WRITTEN_SFX_TAG_REGEX.source, 'gi');
  const blocks: ParsedStoryBlock[] = [];
  let lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawText)) !== null) {
    if (match.index > lastIndex) {
      const textPart = rawText.slice(lastIndex, match.index).trim();
      if (textPart) {
        blocks.push({ type: 'text', text: textPart, sfxList: [] });
      }
    }
    const desc = (match[1] || match[2] || match[3] || match[4] || match[0]).trim();
    const cues = classifySfxDescription(desc);
    blocks.push({ type: 'sfx', text: desc, sfxList: cues });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < rawText.length) {
    const tail = rawText.slice(lastIndex).trim();
    if (tail) {
      blocks.push({ type: 'text', text: tail, sfxList: [] });
    }
  }

  return blocks;
}

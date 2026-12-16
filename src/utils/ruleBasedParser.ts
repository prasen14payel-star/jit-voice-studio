import { censorProfanity } from '../audio/profanityFilter';
import type {
  CharacterRole,
  DramaScript,
  EmotionType,
  OutputLanguage,
  ReadingMode,
  ScriptLine,
  SfxTiming,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';

function inferStoryAmbience(fullText: string): StoryAmbienceType {
  const t = fullText.toLowerCase();
  if (/(storm|thunder|lightning|ঝড়|ঝড়|বাজ|आंधी|तूफान|बिजली)/i.test(t)) {
    return 'storm';
  }
  if (/(rain|drizzle|raining|বৃষ্টি|বর্ষা|बारिश|बरसात)/i.test(t)) {
    return 'rain';
  }
  if (/(river|stream|ocean|lake|water|নদী|সমুদ্র|জল|পানি|नदी|पानी|समुद्र)/i.test(t)) {
    return 'water';
  }
  if (/(wind|breeze|gust|হাওয়া|হাওয়া|বাতাস|हवा|तेज हवा)/i.test(t)) {
    return 'wind';
  }
  if (/(night|midnight|dark|crickets|অন্ধকার|রাত|নিশুতি|अंधेरा|रात)/i.test(t)) {
    return 'night';
  }
  return 'dramatic_bg';
}

function inferOneShotSfxFromText(text: string): { sfx: SfxType; timing: SfxTiming } {
  const t = text.toLowerCase();
  if (/(pond|water|splash|lake|river|wave|dive|পুকুর|জল|পানি|নদী|ঢেউ|ঝাঁপ|ছলাৎ|नदी|तालाब|पानी|छपाक|लहर)/i.test(t)) {
    return { sfx: 'water_splash', timing: 'before' };
  }
  if (/(door|knock|creak|latch|gate|দরজা|কড়া|কড়া|খুল|दरवाजा|खटखट)/i.test(t)) {
    return { sfx: 'door', timing: 'before' };
  }
  if (/(footstep|walking|corridor|approach|step|এগিয়ে|হাঁট|পায়ের|পায়ের|কদম|कदम|आहट|चल)/i.test(t)) {
    return { sfx: 'footsteps', timing: 'before' };
  }
  if (/(laugh|chuckle|giggle|smil|হেসে|হাসি|হাহা|খিলখিল|हंस|खिलखिला|मुस्कुरा)/i.test(t)) {
    return { sfx: 'laugh_sfx', timing: 'before' };
  }
  if (/(cry|sob|weep|scream|shriek|চিৎকার|কাঁদ|কান্না|আর্তনাদ|রোতে|চেঁচ|रोते|सिसक|चिल्ला)/i.test(t)) {
    return { sfx: 'cry_sfx', timing: 'before' };
  }
  if (/(night|dark|storm|thunder|lightning|eerie|horror|ghost|রাত|অন্ধকার|ঝড়|ঝড়|বাজ|বিদ্যুৎ|ভূত|अंधेरा|रात|तूफान|बिजली)/i.test(t)) {
    return { sfx: 'thunder', timing: 'before' };
  }
  return { sfx: 'none', timing: 'before' };
}

function inferEmotionFromText(context: string): EmotionType {
  const t = context.toLowerCase();
  if (/(whisper|hush|murmur|ফিসফিস|চুপিসারে|ফিসফিসিয়ে|फुसफुसा|धीरे से)/i.test(t)) {
    return 'whisper';
  }
  if (/(cry|sob|weep|tear|sad|কাঁদ|কান্না|রোতে|रोते|रो |आंसू|दुखी)/i.test(t)) {
    return 'crying';
  }
  if (/(laugh|chuckle|smile|joy|cheer|হাস|হেসে|খুশি|हंस|मुस्कुरा|खिलखिला|खुशी)/i.test(t)) {
    return 'laughing';
  }
  if (/(angry|furious|shout|yell|rage|quarrel|রাগ|রেগে|চিৎকার|চেঁচ|गुस्स|चिल्ला)/i.test(t)) {
    return 'angry';
  }
  if (/(scared|fear|nervous|trembl|terrified|ভয়|ভয়|কাঁপ|डर|घबरा|सहम)/i.test(t)) {
    return 'scared';
  }
  if (/(shy|blush|softly|hesitat|লাজুক|লজ্জা|আস্তে|शर्मा|झिझक)/i.test(t)) {
    return 'shy';
  }
  return 'calm';
}

interface RoleMatch {
  role: CharacterRole;
  speakerName: string;
}

const NAMED_CHARACTER_MAP: Array<{ pattern: RegExp; role: CharacterRole; label: string }> = [
  { pattern: /(?:রোহন|রোহান|rohan|रोहन)/i, role: 'young_male', label: 'Rohan' },
  { pattern: /(?:অমন|aman|अमन)/i, role: 'young_male', label: 'Aman' },
  { pattern: /(?:আর্থার|arthur)/i, role: 'young_male', label: 'Arthur' },
  { pattern: /(?:রিনা|rina|रीना)/i, role: 'young_female', label: 'Rina' },
  { pattern: /(?:মীরা|meera|मीरा)/i, role: 'young_female', label: 'Meera' },
  { pattern: /(?:মায়া|মায়া|maya|माया)/i, role: 'young_female', label: 'Maya' },
  { pattern: /(?:রিয়া|রিয়া|riya|रिया)/i, role: 'young_female', label: 'Riya' },
  { pattern: /(?:দাদু|দাদাভাই|দাদাজি|grandpa|grandfather|दादा|नाना)/i, role: 'elderly', label: 'Grandpa' },
  { pattern: /(?:ঠাকুমা|ঠাকুরমা|দিদা|দিদিমা|grandma|grandmother|दादी|नानी)/i, role: 'elderly', label: 'Grandma' },
];

function inferRoleFromContext(context: string): RoleMatch {
  const t = context.toLowerCase();

  for (const entry of NAMED_CHARACTER_MAP) {
    if (entry.pattern.test(context)) {
      return { role: entry.role, speakerName: entry.label };
    }
  }

  if (/(villain|thief|bandit|monster|devil|evil|ভিলেন|খলনায়ক|দুষ্ট|ডাকাত|রাক্ষস|गुंडा|राक्षस|खलनायक|डाकू)/i.test(t)) {
    return { role: 'villain', speakerName: 'Villain' };
  }
  if (/(little|child|kid|baby|ছোট্ট|খোকা|খুকু|বাচ্চা|নन्ही|नन्हे|बच्चा|बिटिया)/i.test(t)) {
    return { role: 'kid', speakerName: 'Child' };
  }
  if (/(elder|old man|old woman|বয়স্ক|বৃদ্ধ|बूढ़)/i.test(t)) {
    return { role: 'elderly', speakerName: 'Old Man' };
  }
  if (/(girl|sister|woman|mother|she |her |দিদি|বোন|মা |মেয়ে|মেয়ে|लड़की|बहन|माँ|वह बोली)/i.test(t)) {
    return { role: 'young_female', speakerName: 'Female' };
  }
  if (/(boy|brother|man|father|he |his |ভাই|ছেলে|বাবা|লড়কা|लड़का|भाई|पिता|वह बोला)/i.test(t)) {
    return { role: 'young_male', speakerName: 'Male' };
  }
  return { role: 'narrator', speakerName: 'Narrator' };
}

function stripLeadingVocative(quoteText: string): string {
  // Remove direct addressee greetings like "আরে দাদু," or "মা দেখো" so addressee isn't mistaken for speaker
  return quoteText
    .replace(/^(?:আরে|ওহে|ওগো|ও|শুনছো?|শোনো|hey|hi|hello|oh|अरे|सुनो)\s+[\p{L}\s]{1,22}[,!?:—-]\s*/iu, '')
    .replace(/^(?:দাদু|ঠাকুমা|দিদা|মা|বাবা|দাদা|দিদি|mom|dad|grandpa|grandma|माँ|पिताजी|दादा|दादी)(?:[,!?:—-]|\s+(?:দেখো|শোনো|বলো|আসো|দেখুন|শুনুন))\s*/iu, '')
    .trim();
}

const SPEECH_VERBS_PATTERN =
  'বলে উঠল|বলে উঠলেন|বলল|বললেন|ডাকল|ডাকলেন|জিজ্ঞাসা করল|জিজ্ঞাসা করলেন|জানতে চাইল|জানতে চাইলেন|উত্তর দিল|উত্তর দিলেন|চেঁচিয়ে উঠল|ফিসফিস করে বলল|হেসে বলল|হেসে বললেন|কাঁদতে কাঁদতে বলল|রেগে বলল|চমকে বলল|said|asked|replied|answered|exclaimed|whispered|shouted|cried|called|cheered|बोला|बोली|कहा|पूछा|जवाब दिया';

function inferSpeakerForQuote(
  prevNarration: string,
  nextNarration: string,
  quoteText: string
): RoleMatch {
  // 1. Check explicit self-identification inside the quote first (e.g. "আরে দাদু, আমি রোহন!")
  const selfIntroMatch = quoteText.match(
    /(?:আমি|আমার নাম|i am|i'm|it's me|this is|my name is|मैं|मेरा नाम)\s+([\p{L}]{2,20})/iu
  );
  if (selfIntroMatch) {
    const introCheck = inferRoleFromContext(selfIntroMatch[0]);
    if (introCheck.role !== 'narrator') {
      return introCheck;
    }
    return { role: 'young_male', speakerName: selfIntroMatch[1] };
  }

  // 2. Check preceding attribution clause right before the quote (e.g. "দাদু বললেন, \"কে ওখানে?\"")
  const prevTail = prevNarration.split(/[.!?।]/).filter((s) => s.trim()).pop() || prevNarration;
  const beforeVerbRegex = new RegExp(
    `([^\\n,]{1,50}?)\\s+(?:${SPEECH_VERBS_PATTERN})[\\s,:—–-]*$`,
    'iu'
  );
  const beforeVerbMatch = prevTail.match(beforeVerbRegex);
  if (beforeVerbMatch) {
    // Check from end of subject phrase backwards in case addressee appeared earlier (e.g. "দাদুর দরজায় দাঁড়িয়ে রোহন ডাকল")
    const subjectTokens = beforeVerbMatch[1].trim().split(/\s+/);
    for (let i = subjectTokens.length - 1; i >= 0; i--) {
      const tokenMatch = inferRoleFromContext(subjectTokens.slice(i).join(' '));
      if (tokenMatch.role !== 'narrator') {
        return tokenMatch;
      }
    }
  }

  // 3. Check trailing attribution clause right after the quote (only first sentence before any comma-intro for next quote)
  const firstAfterSentence = nextNarration.split(/[.!?।]/)[0]?.trim() || '';
  if (firstAfterSentence && !/[,:]\s*$/.test(firstAfterSentence)) {
    const afterVerbRegex = new RegExp(
      `^[\\s,—–-]*(?:(?:${SPEECH_VERBS_PATTERN})\\s+([^\\n.!?।,]+)|([^\\n.!?।,]{2,28}?)\\s+(?:${SPEECH_VERBS_PATTERN}))`,
      'iu'
    );
    const afterVerbMatch = firstAfterSentence.match(afterVerbRegex);
    if (afterVerbMatch) {
      const attrText = (afterVerbMatch[1] || afterVerbMatch[2] || '').trim();
      const attrMatch = inferRoleFromContext(attrText);
      if (attrMatch.role !== 'narrator') {
        return attrMatch;
      }
    }
  }

  // 4. Fallback: strip vocative addressee from quote, then inspect quote & recent narration tail
  const quoteBody = stripLeadingVocative(quoteText);
  const bodyMatch = inferRoleFromContext(quoteBody);
  if (bodyMatch.role !== 'narrator') {
    return bodyMatch;
  }

  const tailMatch = inferRoleFromContext(prevTail);
  if (tailMatch.role !== 'narrator') {
    return tailMatch;
  }

  return { role: 'young_male', speakerName: 'Character' };
}

export function buildRuleBasedScript(
  sourceText: string,
  language: OutputLanguage,
  mode: ReadingMode
): DramaScript {
  const paragraphs = sourceText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const storyAmbience = inferStoryAmbience(sourceText);
  const lines: ScriptLine[] = [];
  let counter = 1;

  for (const para of paragraphs) {
    if (mode === 'host') {
      const sentences = para.match(/[^.!?।]+[.!?।]*/g) || [para];
      for (let i = 0; i < sentences.length; i += 2) {
        const chunk = sentences.slice(i, i + 2).join(' ').trim();
        if (!chunk) continue;
        const { sfx, timing } = inferOneShotSfxFromText(chunk);
        const emotion = inferEmotionFromText(chunk);
        const censored = censorProfanity(chunk);
        lines.push({
          id: `line-${counter++}-${Date.now()}`,
          speakerName: 'Studio Host',
          role: 'narrator',
          emotion,
          text: chunk,
          sfx,
          sfxTiming: timing,
          hasProfanity: censored.hasProfanity,
          censoredCount: censored.censoredCount,
        });
      }
      continue;
    }

    const colonMatch = para.match(/^([^\n:]{2,24}):\s+(.+)$/);
    if (colonMatch) {
      const speakerRaw = colonMatch[1].trim();
      const spoken = colonMatch[2].trim();
      const inferred = inferRoleFromContext(speakerRaw);
      const emotion = inferEmotionFromText(spoken);
      const { sfx, timing } = inferOneShotSfxFromText(spoken);
      const censored = censorProfanity(spoken);
      lines.push({
        id: `line-${counter++}-${Date.now()}`,
        speakerName: speakerRaw,
        role: inferred.role === 'narrator' ? 'young_male' : inferred.role,
        emotion,
        text: spoken,
        sfx,
        sfxTiming: timing,
        hasProfanity: censored.hasProfanity,
        censoredCount: censored.censoredCount,
      });
      continue;
    }

    const quoteRegex = /(["“][^"”]+["”])/g;
    const segments = para.split(quoteRegex).map((s) => s.trim()).filter(Boolean);

    let lastNarrationContext = '';
    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const seg = segments[sIdx];
      const isQuote =
        (seg.startsWith('"') && seg.endsWith('"')) ||
        (seg.startsWith('“') && seg.endsWith('”'));

      if (isQuote) {
        const cleanQuote = seg.slice(1, -1).trim();
        if (!cleanQuote) continue;
        const nextSeg = segments[sIdx + 1] || '';
        const roleInfo = inferSpeakerForQuote(lastNarrationContext, nextSeg, cleanQuote);
        const emotion = inferEmotionFromText(lastNarrationContext + ' ' + cleanQuote);
        const { sfx, timing } = inferOneShotSfxFromText(cleanQuote);
        const censored = censorProfanity(cleanQuote);

        lines.push({
          id: `line-${counter++}-${Date.now()}`,
          speakerName: roleInfo.speakerName,
          role: roleInfo.role === 'narrator' ? 'young_male' : roleInfo.role,
          emotion,
          text: cleanQuote,
          sfx,
          sfxTiming: timing,
          hasProfanity: censored.hasProfanity,
          censoredCount: censored.censoredCount,
        });
      } else {
        lastNarrationContext = seg;
        const { sfx, timing } = inferOneShotSfxFromText(seg);
        const emotion = inferEmotionFromText(seg);
        const censored = censorProfanity(seg);

        lines.push({
          id: `line-${counter++}-${Date.now()}`,
          speakerName: 'Narrator',
          role: 'narrator',
          emotion,
          text: seg,
          sfx,
          sfxTiming: timing,
          hasProfanity: censored.hasProfanity,
          censoredCount: censored.censoredCount,
        });
      }
    }
  }

  if (mode === 'drama' && lines.length > 0 && lines.every((l) => l.sfx === 'none')) {
    lines[0].sfx =
      storyAmbience === 'water'
        ? 'water_splash'
        : storyAmbience === 'night' || storyAmbience === 'storm'
          ? 'thunder'
          : 'footsteps';
    lines[0].sfxTiming = 'before';
  }

  return {
    title: mode === 'host' ? 'Studio Host Broadcast' : 'Radio Drama Storyline',
    summary: 'Studio script directed with continuous background ambience and Foley cues.',
    language,
    mode,
    storyAmbience,
    lines,
  };
}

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

function inferRoleFromContext(context: string): { role: CharacterRole; speakerName: string } {
  const t = context.toLowerCase();
  if (/(villain|thief|bandit|monster|devil|evil|ভিলেন|খলনায়ক|দুষ্ট|ডাকাত|রাক্ষস|गुंडा|राक्षस|खलनायक|डाकू)/i.test(t)) {
    return { role: 'villain', speakerName: 'Villain' };
  }
  if (/(grandpa|grandma|grandfather|grandmother|elder|old man|old woman|দাদু|ঠাকুরমা|দিদা|দাদাভাই|বয়স্ক|दादी|दादा|नाना|नानी|बूढ़)/i.test(t)) {
    return {
      role: 'elderly',
      speakerName: /দাদু|दादा|grandpa/i.test(t) ? 'Old Man' : /দাदी|ঠাকুরমা|grandma/i.test(t) ? 'Grandma' : 'Old Man',
    };
  }
  if (/(little|child|kid|baby|ছোট্ট|খোকা|খুকু|বাচ্চা|নन्ही|नन्हे|बच्चा|বिटिया|बिटिया)/i.test(t)) {
    return { role: 'kid', speakerName: 'Child' };
  }
  if (/(maya|rina|meera|girl|sister|woman|mother|she |her |দিদি|বোন|মা |মেয়ে|রিনা|মীরা|लड़की|बहन|माँ|मीरा|वह बोली)/i.test(t)) {
    return { role: 'young_female', speakerName: 'Female Character' };
  }
  if (/(rohan|aman|arthur|leo|boy|brother|man|father|he |his |ভাই|ছেলে|রোহন|বাবা|অমন|लड़का|भाई|पिता|अमन|वह बोला)/i.test(t)) {
    return { role: 'young_male', speakerName: 'Male Character' };
  }
  return { role: 'narrator', speakerName: 'Narrator' };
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
      const inferred = inferRoleFromContext(speakerRaw + ' ' + spoken);
      const emotion = inferEmotionFromText(spoken);
      const { sfx, timing } = inferOneShotSfxFromText(spoken);
      const censored = censorProfanity(spoken);
      lines.push({
        id: `line-${counter++}-${Date.now()}`,
        speakerName: speakerRaw,
        role: inferred.role,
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

    let lastNarrationContext = para;
    for (const seg of segments) {
      const isQuote =
        (seg.startsWith('"') && seg.endsWith('"')) ||
        (seg.startsWith('“') && seg.endsWith('”'));

      if (isQuote) {
        const cleanQuote = seg.slice(1, -1).trim();
        if (!cleanQuote) continue;
        const roleInfo = inferRoleFromContext(lastNarrationContext + ' ' + cleanQuote);
        const emotion = inferEmotionFromText(lastNarrationContext + ' ' + cleanQuote);
        const { sfx, timing } = inferOneShotSfxFromText(cleanQuote);
        const censored = censorProfanity(cleanQuote);

        lines.push({
          id: `line-${counter++}-${Date.now()}`,
          speakerName: roleInfo.speakerName === 'Narrator' ? 'Character' : roleInfo.speakerName,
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

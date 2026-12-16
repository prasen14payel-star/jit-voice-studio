import { GoogleGenAI, Modality, Type } from '@google/genai';

export function getAiClients() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  const audioAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return { ai, audioAi };
}

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const ALLOWED_LANGUAGES = new Set(['bn', 'hi', 'en']);
export const ALLOWED_ROLES = new Set([
  'narrator',
  'kid',
  'young_male',
  'young_female',
  'elderly',
  'elderly_female',
  'villain',
]);
export const ALLOWED_EMOTIONS = new Set(['calm', 'crying', 'laughing', 'angry', 'shy', 'scared', 'whisper']);
export const ALLOWED_AMBIENCE = new Set(['rain', 'night', 'water', 'storm', 'wind', 'dramatic_bg']);
export const ALLOWED_SFX = new Set([
  'none',
  'door',
  'thunder',
  'footsteps',
  'laugh_sfx',
  'cry_sfx',
  'water_splash',
  'night_wind',
  'horror_scream',
  'glass_shatter',
  'ghost_laugh',
  'rain',
  'storm',
  'water',
  'night',
  'dramatic_bg',
]);

let liteTtsCooldownUntil = 0;
let previewTtsCooldownUntil = 0;
const ttsMemoryCache = new Map<
  string,
  { wavBase64: string; mimeType: string; voice: string; modelUsed: string }
>();

function cacheTtsResult(
  key: string,
  val: { wavBase64: string; mimeType: string; voice: string; modelUsed: string }
) {
  if (ttsMemoryCache.size >= 120) {
    const oldestKey = ttsMemoryCache.keys().next().value;
    if (oldestKey) ttsMemoryCache.delete(oldestKey);
  }
  ttsMemoryCache.set(key, val);
}

export function getLanguageName(lang: string): string {
  if (lang === 'bn') return 'Bengali (বাংলা)';
  if (lang === 'hi') return 'Hindi (हिंदी)';
  return 'English';
}

export function getSpeechLocale(lang: string): string {
  if (lang === 'bn') return 'bn-IN';
  if (lang === 'hi') return 'hi-IN';
  return 'en-IN';
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GenerateRequestsPerDay') || msg.includes('requests per day')) {
    return false;
  }
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET')
  );
}

async function withFastRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts || !isRetryableError(err)) {
        throw err;
      }
      const delayMs = 350 * attempt + Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export async function withModelFallback<T>(
  models: string[],
  runner: (model: string) => Promise<T>,
  timeoutMs = 8500
): Promise<{ result: T; modelUsed: string }> {
  let lastErr: unknown;
  for (const model of models) {
    try {
      const result = await Promise.race([
        runner(model),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error(`503 UNAVAILABLE timeout on ${model}`)), timeoutMs)
        ),
      ]);
      return { result, modelUsed: model };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export function formatApiError(err: unknown): { status: number; message: string; code: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      message: 'Gemini API key is invalid or missing permissions. Check Settings > Secrets.',
    };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: 'Gemini voice API quota limit reached (429 RESOURCE_EXHAUSTED). Please retry shortly or check quota.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      code: 'SERVICE_BUSY',
      message: 'Gemini AI service is temporarily busy (503 UNAVAILABLE). Please retry.',
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: raw || 'An unexpected server error occurred.',
  };
}

export function getVoiceForRole(
  role: string
): 'Puck' | 'Fenrir' | 'Aoede' | 'Charon' | 'Zephyr' | 'Orus' {
  switch (role) {
    case 'kid':
      return 'Puck';
    case 'young_male':
      return 'Fenrir';
    case 'young_female':
      return 'Aoede';
    case 'elderly':
    case 'elderly_female':
      return 'Charon';
    case 'villain':
      return 'Orus';
    case 'narrator':
    default:
      return 'Zephyr';
  }
}

export function ensureWavBase64(audioDataBase64: string, mimeType = ''): string {
  const clean = audioDataBase64.includes(',') ? audioDataBase64.split(',')[1] : audioDataBase64;
  const rawBuf = Buffer.from(clean, 'base64');

  if (rawBuf.length >= 12 && rawBuf.toString('ascii', 0, 4) === 'RIFF') {
    return clean;
  }

  let sampleRate = 24000;
  const rateMatch = mimeType.match(/rate=(\d+)/i);
  if (rateMatch) {
    sampleRate = Number(rateMatch[1]) || 24000;
  }

  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = rawBuf.length;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, rawBuf]).toString('base64');
}

export function getStrictLanguageRule(language: string): string {
  if (language === 'bn') {
    return 'Speak 100% pure, natural Indian Bengali (কলকাতা/পশ্চিমবঙ্গের স্বাভাবিক বাঙালি উচ্চারণ). Never use a Hindi accent or Hindi pronunciation.';
  }
  if (language === 'hi') {
    return 'Speak 100% pure, natural Indian Hindi (शुद्ध स्वाभाविक भारतीय हिंदी उच्चारण). Never mix Bengali or other regional accents.';
  }
  return 'Speak 100% pure, crisp, natural Indian English with neutral articulation. Never mix Hindi or Bengali words or accents.';
}

export function buildTtsStyleDirection(
  role: string,
  emotion: string,
  language: string,
  mode: string,
  speakerName?: string
): string {
  const langLabel = getLanguageName(language);
  const langRule = getStrictLanguageRule(language);

  if (mode === 'host') {
    const tone =
      emotion === 'laughing'
        ? 'warm, cheerful, joyful, smiling podcast host'
        : emotion === 'crying'
          ? 'gentle, sad, deeply empathetic documentary presenter'
          : emotion === 'scared'
            ? 'hushed, fearful, intriguing suspense storyteller'
            : emotion === 'angry'
              ? 'intense, fiery, emphatic broadcast commentator'
              : emotion === 'whisper' || emotion === 'shy'
                ? 'soft, intimate, hushed studio whisper tone'
                : 'warm, articulate, natural human radio host with breathing pauses at punctuation';
    return `${langRule} Clean studio recording in ${langLabel} spoken as a ${tone}.`;
  }

  const roleDescriptions: Record<string, string> = {
    narrator: 'neutral, steady, balanced studio storyteller at a clear 1.0x pace, distinct from characters',
    kid: 'bright, innocent, youthful high-pitched young child speaking with a lively, energetic 1.08x cadence',
    young_male: 'clear, energetic, resonant young adult Indian man speaking at a crisp 1.02x conversational cadence',
    young_female: 'distinct, warm, melodic young Indian woman with expressive feminine timbre',
    elderly: 'deep, mature, slightly gravelly wise grandfather/elderly man speaking at a slow, measured 0.88x pace with thoughtful pauses',
    elderly_female: 'warm, mature, wise elderly grandmother/woman speaking at a gentle, measured 0.90x pace',
    villain: 'menacing, gritty, intimidating villain antagonist',
  };

  const emotionDirections: Record<string, string> = {
    calm: 'calm, steady, conversational tone with natural breathing pauses',
    crying: 'sad, heartbroken, crying, trembling voice with emotional pauses',
    laughing: 'laughing, joyful, bright cheerful delivery with natural warmth',
    angry: 'angry, heated, sharp, assertive quarrel tone',
    shy: 'soft, hesitant, quiet shy whisper',
    whisper: 'low, hushed, secret breathy whisper close to the microphone',
    scared: 'fearful, scared, trembling, breathless suspense tone',
  };

  const persona = roleDescriptions[role] || roleDescriptions.narrator;
  const mood = emotionDirections[emotion] || emotionDirections.calm;
  const nameHint = speakerName ? ` (${speakerName})` : '';

  return `${langRule} ${langLabel} performance as a ${persona}${nameHint} in a ${mood}, crisp studio clarity, completing every word fully.`;
}

export function getNativePhoneticDirective(language: string): string {
  if (language === 'bn') {
    return 'Speak this Bengali dialogue naturally in fluent Indian Bengali accent with appropriate emotion (do not translate or add extra words): ';
  }
  if (language === 'hi') {
    return 'Speak this Hindi dialogue naturally in fluent Indian Hindi accent with appropriate emotion (do not translate or add extra words): ';
  }
  return 'Speak this English dialogue naturally with appropriate emotion: ';
}

export function buildTtsPrompt(
  text: string,
  role: string,
  emotion: string,
  language: string,
  mode: string,
  speakerName?: string
): string {
  const style = buildTtsStyleDirection(role, emotion, language, mode, speakerName);
  const directive = getNativePhoneticDirective(language);
  return `${style}\n${directive}\n\n${text}`;
}

export function stripSfxTagsServer(rawText: string): string {
  return rawText
    .replace(/\[\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^\]]*\]/gi, ' ')
    .replace(/\(\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^)]*\)/gi, ' ')
    .replace(/\([^)]*(?:শব্দ|আওয়াজ|আওয়াজ|চিৎকার|বাতাস|দরজা খোলার)[^)]*\)/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function enrichContextualSfx(text: string): string {
  const t = text.toLowerCase();
  if (/(ঝন|ঝন্|কাঁচ|ভাঙা|shatter|crash|glass)/i.test(t)) return 'glass_shatter';
  if (/(বিকট\s*চিৎকার|ভৌতিক\s*চিৎকার|scream|shriek)/i.test(t)) return 'horror_scream';
  if (/(অট্টহাসি|ভৌতিক\s*হাসি|ghost.*laugh|evil.*laugh|হা[\s.]*হা)/i.test(t)) return 'ghost_laugh';
  if (/(pond|water|splash|lake|river|wave|dive|পুকুর|জল|পানি|নদী|ঢেউ|ঝাঁপ|ছলাৎ|नदी|तालाब|पानी|छपाक|लहर)/i.test(t)) {
    return 'water_splash';
  }
  if (/(door|knock|creak|latch|gate|দরজা|কড়া|কড়া|খুল|दरवाजा|खटखट)/i.test(t)) {
    return 'door';
  }
  if (/(footstep|walk|corridor|approach|step|এগিয়ে|হাঁট|পায়ের|পায়ের|কদম|कदम|आहट|चल)/i.test(t)) {
    return 'footsteps';
  }
  if (/(laugh|chuckle|giggle|smil|হাস|হেসে|খিলখিল|हंस|खिलखिला|मुस्कुरा)/i.test(t)) {
    return 'laugh_sfx';
  }
  if (/(cry|sob|weep|চিৎকার|কাঁদ|কান্না|আর্তনাদ|চেঁচ|रोते|सिसक|चिल्ला)/i.test(t)) {
    return 'cry_sfx';
  }
  if (/(night|dark|ঝিঁঝিঁ|বাতাস|wind|crickets|রাত|অন্ধকার|অন্ধকারে|अंधेरा|रात)/i.test(t)) {
    return 'night_wind';
  }
  if (/(storm|thunder|lightning|ঝড়|ঝড়|বাজ|বিদ্যুৎ|तूफान|बिजली)/i.test(t)) {
    return 'thunder';
  }
  return 'none';
}

export async function handleOcrRequest(body: any): Promise<{ status: number; json: any }> {
  try {
    const clients = getAiClients();
    if (!clients) {
      return { status: 500, json: { error: 'GEMINI_API_KEY is not configured on the server.' } };
    }
    const { imageBase64, mimeType, hint } = body ?? {};
    if (typeof imageBase64 !== 'string' || !imageBase64.length) {
      return { status: 400, json: { error: 'Missing imageBase64 payload.' } };
    }
    if (typeof mimeType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mimeType)) {
      return { status: 400, json: { error: 'Unsupported image format. Use JPG, PNG, or WEBP.' } };
    }
    if (imageBase64.length > 18_000_000) {
      return { status: 400, json: { error: 'Image is too large. Please upload an image under 12 MB.' } };
    }

    const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    const promptText =
      typeof hint === 'string' && hint.trim()
        ? `Extract the clean story or article text from this image (${hint.trim()}) in its original script (Bengali, Hindi, or English). Preserve natural paragraphs and dialogue quotes, omit page numbers or UI chrome, and return ONLY the extracted text.`
        : 'Extract all clean story or article text from this image accurately in its original script (Bengali, Hindi, or English). Preserve natural paragraphs and dialogue quotes, omit page numbers or UI chrome, and return ONLY the extracted text.';

    const { result } = await withModelFallback(
      ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
      async (model) => {
        const response = await clients.ai.models.generateContent({
          model,
          contents: [
            { inlineData: { mimeType, data: cleanBase64 } },
            { text: promptText },
          ],
        });
        return (response.text || '').trim();
      }
    );

    if (!result) {
      return { status: 422, json: { error: 'No readable text was detected in this image.' } };
    }
    return { status: 200, json: { text: result } };
  } catch (err) {
    const formatted = formatApiError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

export async function handleFormatRequest(body: any): Promise<{ status: number; json: any }> {
  try {
    const clients = getAiClients();
    if (!clients) {
      return { status: 500, json: { error: 'GEMINI_API_KEY is not configured on the server.' } };
    }
    const { text, action, language } = body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      return { status: 400, json: { error: 'Please provide text to process.' } };
    }
    if (text.length > 60_000) {
      return { status: 400, json: { error: 'Text exceeds maximum length (60,000 characters).' } };
    }
    if (action !== 'clean' && action !== 'summary') {
      return { status: 400, json: { error: 'Invalid action. Expected "clean" or "summary".' } };
    }

    const targetLang = ALLOWED_LANGUAGES.has(language)
      ? getLanguageName(language)
      : 'the original language of the text';

    const systemInstruction =
      action === 'clean'
        ? 'You are an expert literary editor. Clean messy OCR/PDF text: fix broken line wraps, merge fragmented sentences, normalize quotation marks and dialogue spacing, remove stray page headers/footers, and keep the original meaning and language intact. Return ONLY the cleaned text.'
        : `You are an expert editorial summarizer. Create a vivid, well-structured summary in ${targetLang} capturing the key plot points, characters, and mood for audio narration. Return ONLY the summary text.`;

    const { result } = await withModelFallback(
      ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
      async (model) => {
        const response = await clients.ai.models.generateContent({
          model,
          contents: text.trim(),
          config: { systemInstruction },
        });
        return (response.text || '').trim();
      }
    );

    return { status: 200, json: { text: result || text.trim() } };
  } catch (err) {
    const formatted = formatApiError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

export async function handleScriptRequest(body: any): Promise<{ status: number; json: any }> {
  try {
    const clients = getAiClients();
    if (!clients) {
      return { status: 500, json: { error: 'GEMINI_API_KEY is not configured on the server.' } };
    }
    const { text, language, mode } = body ?? {};
    if (typeof text !== 'string' || text.trim().length < 5) {
      return { status: 400, json: { error: 'Please enter or extract at least a short paragraph first.' } };
    }
    if (text.length > 60_000) {
      return { status: 400, json: { error: 'Text is too long. Please keep under 60,000 characters.' } };
    }

    const targetLang = ALLOWED_LANGUAGES.has(language) ? language : 'en';
    const targetMode = mode === 'host' ? 'host' : 'drama';
    const langLabel = getLanguageName(targetLang);

    const systemInstruction =
      targetMode === 'host'
        ? `You are a broadcast producer at JIT Radio Drama & AI Voice Studio.
Convert the source text into a natural single-host broadcast script in ${langLabel}.
Rules:
- NEVER include written [SFX: ...], [Sound: ...], or (SFX: ...) stage directions inside "text" or create a speaker named "[SFX". Strip all [SFX: ...] cues from spoken text and map them to the matching "sfx" tag instead.
- Set top-level "storyAmbience" to one of: "rain", "night", "water", "storm", "wind", "dramatic_bg" (default "dramatic_bg").
- Every line MUST use role "narrator" and speakerName "Studio Host".
- Pick emotion ("calm", "laughing", "crying", "scared", "angry", "whisper") matching the tone.
- Set per-line "sfx" from ONLY: "none", "door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash", "night_wind", "horror_scream", "glass_shatter", "ghost_laugh", "rain".`
        : `You are a Radio Drama Director at JIT Radio Drama & AI Voice Studio.
Convert the story into an expressive multi-character radio drama script in ${langLabel}.
Rules:
- WRITTEN SFX RULE: NEVER create a character named "[SFX" or put "[SFX: ...]" / "(SFX: ...)" descriptions inside "text" to be read aloud! Instead, strip written SFX descriptions completely and convert them into the matching "sfx" cue attached to the adjacent line ("before" or "after").
- Set top-level "storyAmbience" matching the story's main setting from ONLY: "rain", "night", "water", "storm", "wind", "dramatic_bg".
- SPEAKER ATTRIBUTION RULE: Carefully analyze WHO is actually speaking each quoted dialogue rather than who is being addressed! For example, if a quote says "আরে দাদু, আমি রোহন!...", the speaker is Rohan ("young_male"), NOT Old Man ("elderly").
- Use roles ONLY from: "narrator", "young_male", "young_female", "elderly", "elderly_female", "villain", "kid".
- Assign exact emotion ONLY from: "calm", "angry", "laughing", "scared", "crying", "whisper".
- MANDATORY Action SFX Tagging: NEVER leave all lines as "none". Actively assign matching per-line "sfx" from ONLY: "none", "door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash", "night_wind", "horror_scream", "glass_shatter", "ghost_laugh", "rain".
- Set sfxTiming to "before", "during", or "after".
- Do NOT include speaker names inside the dialogue "text" field.`;

    const { result: rawJson } = await withModelFallback(
      ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
      async (model) => {
        const response = await clients.ai.models.generateContent({
          model,
          contents: `Create a ${targetMode === 'host' ? 'Host Narration' : 'Radio Drama'} JSON script in ${langLabel}:\n\n${text.trim()}`,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                summary: { type: Type.STRING },
                storyAmbience: {
                  type: Type.STRING,
                  enum: ['rain', 'night', 'water', 'storm', 'wind', 'dramatic_bg'],
                },
                lines: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      speakerName: { type: Type.STRING },
                      role: {
                        type: Type.STRING,
                        enum: [
                          'narrator',
                          'young_male',
                          'young_female',
                          'elderly',
                          'elderly_female',
                          'villain',
                          'kid',
                        ],
                      },
                      emotion: {
                        type: Type.STRING,
                        enum: ['calm', 'angry', 'laughing', 'scared', 'crying', 'whisper', 'shy'],
                      },
                      text: { type: Type.STRING },
                      sfx: {
                        type: Type.STRING,
                        enum: [
                          'none',
                          'door',
                          'thunder',
                          'footsteps',
                          'laugh_sfx',
                          'cry_sfx',
                          'water_splash',
                          'night_wind',
                          'horror_scream',
                          'glass_shatter',
                          'ghost_laugh',
                          'rain',
                        ],
                      },
                      sfxTiming: {
                        type: Type.STRING,
                        enum: ['before', 'during', 'after'],
                      },
                    },
                    required: ['speakerName', 'role', 'emotion', 'text', 'sfx', 'sfxTiming'],
                  },
                },
              },
              required: ['title', 'summary', 'storyAmbience', 'lines'],
            },
          },
        });
        return (response.text || '').trim();
      }
    );

    const parsed = JSON.parse(rawJson || '{}');
    const rawLines = Array.isArray(parsed.lines) ? parsed.lines : [];
    const storyAmbience = ALLOWED_AMBIENCE.has(parsed.storyAmbience)
      ? parsed.storyAmbience
      : 'dramatic_bg';

    const sanitizedLines: any[] = [];
    let pendingWrittenSfx: string[] = [];

    for (let idx = 0; idx < rawLines.length; idx++) {
      const l = rawLines[idx];
      if (!l || typeof l.text !== 'string') continue;

      const rawSpeaker = typeof l.speakerName === 'string' ? l.speakerName.trim() : '';
      const isSfxCard = /^\[?\s*(?:sfx|sound|fx)/i.test(rawSpeaker);
      const cleanLineText = stripSfxTagsServer(l.text);

      if (isSfxCard || !cleanLineText) {
        const inferredFromTag = enrichContextualSfx(`${rawSpeaker} ${l.text}`);
        if (inferredFromTag !== 'none') {
          pendingWrittenSfx.push(inferredFromTag);
        } else if (ALLOWED_SFX.has(l.sfx) && l.sfx !== 'none') {
          pendingWrittenSfx.push(l.sfx);
        }
        continue;
      }

      const modelSfx = ALLOWED_SFX.has(l.sfx) ? l.sfx : 'none';
      let finalSfx = modelSfx === 'none' ? enrichContextualSfx(cleanLineText) : modelSfx;
      const extraSfx: string[] = [];

      if (pendingWrittenSfx.length > 0) {
        if (finalSfx === 'none') {
          finalSfx = pendingWrittenSfx[0];
          extraSfx.push(...pendingWrittenSfx.slice(1));
        } else {
          extraSfx.push(...pendingWrittenSfx.slice(1), finalSfx);
          finalSfx = pendingWrittenSfx[0];
        }
        pendingWrittenSfx = [];
      }

      sanitizedLines.push({
        id: `line-${sanitizedLines.length + 1}-${Date.now()}`,
        speakerName:
          targetMode === 'host'
            ? 'Studio Host'
            : rawSpeaker && !isSfxCard
              ? rawSpeaker
              : 'Narrator',
        role: targetMode === 'host' ? 'narrator' : ALLOWED_ROLES.has(l.role) ? l.role : 'narrator',
        emotion: ALLOWED_EMOTIONS.has(l.emotion) ? l.emotion : 'calm',
        text: cleanLineText,
        sfx: finalSfx,
        sfxTiming: l.sfxTiming === 'before' || l.sfxTiming === 'after' ? l.sfxTiming : 'before',
        ...(extraSfx.length > 0 ? { extraSfx } : {}),
      });
    }

    if (pendingWrittenSfx.length > 0 && sanitizedLines.length > 0) {
      sanitizedLines[sanitizedLines.length - 1].trailingSfx = pendingWrittenSfx;
    }

    if (targetMode === 'drama' && sanitizedLines.length > 0 && sanitizedLines.every((l) => l.sfx === 'none')) {
      sanitizedLines[0].sfx =
        storyAmbience === 'water'
          ? 'water_splash'
          : storyAmbience === 'night'
            ? 'night_wind'
            : storyAmbience === 'storm'
              ? 'thunder'
              : 'footsteps';
      sanitizedLines[0].sfxTiming = 'before';
    }

    if (!sanitizedLines.length) {
      return { status: 422, json: { error: 'Could not extract any playable lines from the input.' } };
    }

    return {
      status: 200,
      json: {
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Untitled Studio Production',
        summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
        language: targetLang,
        mode: targetMode,
        storyAmbience,
        lines: sanitizedLines,
      },
    };
  } catch (err) {
    const formatted = formatApiError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

async function synthesizeViaGeminiLive(
  audioAi: GoogleGenAI,
  text: string,
  voice: string,
  styleDirection: string,
  langName: string,
  timeoutMs = 5800
): Promise<string> {
  const chunks: Buffer[] = [];
  let resolved = false;
  let resolveTurn!: () => void;
  let rejectTurn!: (err: unknown) => void;
  const turnPromise = new Promise<void>((res, rej) => {
    resolveTurn = res;
    rejectTurn = rej;
  });

  const langDirective = getNativePhoneticDirective(
    langName.includes('Bengali') ? 'bn' : langName.includes('Hindi') ? 'hi' : 'en'
  );

  const session = await audioAi.live.connect({
    model: 'gemini-4-live',
    config: {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
      },
      systemInstruction: `You are a native ${langName} voice actor. ${styleDirection} ${langDirective} Speak verbatim from the first word to the last syllable without cutting off, and never use a foreign or English accent for Bengali or Hindi words.`,
    },
    callbacks: {
      onmessage: (msg) => {
        for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
          if (part.inlineData?.data) {
            chunks.push(Buffer.from(part.inlineData.data, 'base64'));
          }
        }
        if (msg.serverContent?.turnComplete && !resolved) {
          resolved = true;
          setTimeout(resolveTurn, 160);
        }
      },
      onerror: (err) => {
        if (!resolved) {
          resolved = true;
          rejectTurn(err);
        }
      },
      onclose: () => {
        if (!resolved) {
          resolved = true;
          if (chunks.length > 0) {
            resolveTurn();
          } else {
            rejectTurn(new Error('Gemini Live audio session closed before returning audio.'));
          }
        }
      },
    },
  });

  try {
    session.sendClientContent({
      turns: [{ role: 'user', parts: [{ text }] }],
      turnComplete: true,
    });
    await Promise.race([
      turnPromise,
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error('Gemini Live TTS timed out')), timeoutMs)
      ),
    ]);
  } finally {
    try {
      session.close();
    } catch {
      // ignore close errors
    }
  }

  let pcm = Buffer.concat(chunks);
  if (pcm.length % 2 === 1) {
    pcm = pcm.subarray(0, pcm.length - 1);
  }
  if (pcm.length < 32) {
    throw new Error('Gemini Live audio returned empty PCM payload.');
  }
  return ensureWavBase64(pcm.toString('base64'), 'audio/L16;rate=24000');
}

function splitIntoTtsChunks(text: string, maxLen = 180): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const sentences = normalized
    .split(/(?<=[।!?.,;:])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const pushWordSplit = (segment: string) => {
    const words = segment.split(/\s+/).filter(Boolean);
    for (const w of words) {
      if ((current ? `${current} ${w}` : w).length > maxLen) {
        if (current) chunks.push(current);
        if (w.length > maxLen) {
          for (let i = 0; i < w.length; i += maxLen) {
            chunks.push(w.slice(i, i + maxLen));
          }
          current = '';
        } else {
          current = w;
        }
      } else {
        current = current ? `${current} ${w}` : w;
      }
    }
  };

  for (const s of sentences) {
    if (s.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      pushWordSplit(s);
    } else if ((current ? `${current} ${s}` : s).length > maxLen) {
      if (current) chunks.push(current);
      current = s;
    } else {
      current = current ? `${current} ${s}` : s;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function synthesizeNativeMp3Buffer(text: string, language: string): Promise<Buffer> {
  const tl = language === 'bn' ? 'bn' : language === 'hi' ? 'hi' : 'en-IN';
  const chunks = splitIntoTtsChunks(text, 180);
  const mp3Buffers: Buffer[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunks[i])}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let res: Response;
    try {
      res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.8',
        },
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new Error(`Native TTS stream returned ${res.status}`);
    }
    let buf = Buffer.from(await res.arrayBuffer());
    if (i > 0 && buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') {
      const size =
        ((buf[6] & 0x7f) << 21) |
        ((buf[7] & 0x7f) << 14) |
        ((buf[8] & 0x7f) << 7) |
        (buf[9] & 0x7f);
      buf = buf.subarray(10 + size);
    }
    if (buf.length > 0) {
      mp3Buffers.push(buf);
    }
  }

  const combined = Buffer.concat(mp3Buffers);
  if (combined.length < 64) {
    throw new Error('Native TTS stream returned empty audio.');
  }
  return combined;
}

async function synthesizeViaNativeStreamProxy(text: string, language: string): Promise<string> {
  const combined = await synthesizeNativeMp3Buffer(text, language);
  return combined.toString('base64');
}

export async function handleTtsFallbackRequest(params: {
  lang?: unknown;
  text?: unknown;
}): Promise<{ status: number; contentType?: string; buffer?: Buffer; json?: any }> {
  try {
    const rawText = typeof params.text === 'string' ? params.text : '';
    const trimmed = stripSfxTagsServer(rawText);
    if (!trimmed) {
      return { status: 400, json: { error: 'Missing text for fallback TTS.' } };
    }
    if (trimmed.length > 2500) {
      return { status: 400, json: { error: 'Text too long for fallback TTS.' } };
    }
    const rawLang = typeof params.lang === 'string' ? params.lang.toLowerCase() : 'bn';
    const safeLang = rawLang.startsWith('hi') ? 'hi' : rawLang.startsWith('en') ? 'en' : 'bn';
    const audioBuffer = await synthesizeNativeMp3Buffer(trimmed, safeLang);
    return {
      status: 200,
      contentType: 'audio/mpeg',
      buffer: audioBuffer,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Fallback TTS stream failed.';
    return { status: 502, json: { error: msg } };
  }
}

export async function handleTtsRequest(body: any): Promise<{ status: number; json: any }> {
  try {
    const { text, role, emotion, language, mode, speakerName } = body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      return { status: 400, json: { error: 'Missing text for speech synthesis.' } };
    }
    if (text.length > 2500) {
      return { status: 400, json: { error: 'Dialogue segment is too long for single synthesis.' } };
    }

    const safeRole = ALLOWED_ROLES.has(role) ? role : 'narrator';
    const safeEmotion = ALLOWED_EMOTIONS.has(emotion) ? emotion : 'calm';
    const safeLang = ALLOWED_LANGUAGES.has(language) ? language : 'en';
    const safeMode = mode === 'host' ? 'host' : 'drama';
    const voice = getVoiceForRole(safeRole);
    const trimmedText = stripSfxTagsServer(text);

    if (!trimmedText) {
      return { status: 400, json: { error: 'No speakable dialogue remaining after stripping SFX tags.' } };
    }

    const cacheKey = `${safeLang}::${safeMode}::${safeRole}::${safeEmotion}::${trimmedText}`;
    const cached = ttsMemoryCache.get(cacheKey);
    if (cached) {
      return {
        status: 200,
        json: {
          wavBase64: cached.wavBase64,
          mimeType: cached.mimeType,
          voice: cached.voice,
          modelUsed: cached.modelUsed,
        },
      };
    }

    const clients = getAiClients();
    const styleDirection = buildTtsStyleDirection(safeRole, safeEmotion, safeLang, safeMode, speakerName);
    const ttsPrompt = buildTtsPrompt(trimmedText, safeRole, safeEmotion, safeLang, safeMode, speakerName);

    let wavBase64: string | null = null;
    let modelUsed = 'gemini-3.8-flash-lite-tts';
    let lastError: unknown = null;

    if (clients && Date.now() >= liteTtsCooldownUntil) {
      try {
        const interaction = await Promise.race([
          clients.audioAi.interactions.create({
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text: trimmedText,
                annotations: [{ type: 'speech_metadata', style: styleDirection }],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: getSpeechLocale(safeLang), voice }],
            },
            store: false,
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('429 RESOURCE_EXHAUSTED timeout')), 2400)
          ),
        ]);

        if (!interaction.output_audio?.data) {
          throw new Error('Empty audio payload from gemini-3.8-flash-lite-tts');
        }
        wavBase64 = ensureWavBase64(
          interaction.output_audio.data,
          interaction.output_audio.mime_type || 'audio/wav'
        );
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('timeout')
        ) {
          liteTtsCooldownUntil = Date.now() + 30 * 60 * 1000;
        }
      }
    }

    if (clients && !wavBase64 && Date.now() >= previewTtsCooldownUntil) {
      try {
        const response = await Promise.race([
          clients.ai.models.generateContent({
            model: 'gemini-2.5-flash-preview-tts',
            contents: [{ parts: [{ text: ttsPrompt }] }],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
            },
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('429 RESOURCE_EXHAUSTED timeout')), 2400)
          ),
        ]);
        const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inlineData?.data) {
          throw new Error('Empty audio payload from gemini-2.5-flash-preview-tts');
        }
        wavBase64 = ensureWavBase64(inlineData.data, inlineData.mimeType || 'audio/L16;rate=24000');
        modelUsed = 'gemini-2.5-flash-preview-tts';
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('429') ||
          msg.includes('404') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('timeout')
        ) {
          previewTtsCooldownUntil = Date.now() + 30 * 60 * 1000;
        }
      }
    }

    if (clients && !wavBase64) {
      try {
        wavBase64 = await synthesizeViaGeminiLive(
          clients.audioAi,
          trimmedText,
          voice,
          styleDirection,
          getLanguageName(safeLang),
          5600
        );
        modelUsed = 'gemini-4-live';
      } catch (liveErr) {
        lastError = liveErr;
      }
    }

    let responseMimeType = 'audio/wav';

    // Native bn-IN / hi-IN / en-IN fallback audio stream if Gemini TTS is unavailable
    if (!wavBase64) {
      try {
        wavBase64 = await synthesizeViaNativeStreamProxy(trimmedText, safeLang);
        modelUsed = `native-${safeLang}-tts`;
        responseMimeType = 'audio/mpeg';
      } catch (proxyErr) {
        lastError = proxyErr;
      }
    }

    if (!wavBase64) {
      throw lastError || new Error('Speech synthesis returned empty audio.');
    }

    cacheTtsResult(cacheKey, { wavBase64, mimeType: responseMimeType, voice, modelUsed });

    return {
      status: 200,
      json: {
        wavBase64,
        mimeType: responseMimeType,
        voice,
        modelUsed,
      },
    };
  } catch (err) {
    const formatted = formatApiError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

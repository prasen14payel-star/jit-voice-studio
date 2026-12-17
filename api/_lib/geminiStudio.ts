import { GoogleGenAI, Type } from '@google/genai';
export {
  buildTtsPrompt,
  buildTtsStyleDirection,
  ensureWavBase64,
  getEmotionActingLabel,
  getNativePhoneticDirective,
  getStrictLanguageRule,
  getVoiceForRole,
  handleTtsRequest,
} from './lockedVoiceEngine';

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



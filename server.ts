import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Modality, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Primary Gemini client for gemini-2.5-flash & gemini-2.5-flash-preview-tts
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for fallback TTS models
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_LANGUAGES = new Set(['bn', 'hi', 'en']);
const ALLOWED_ROLES = new Set(['narrator', 'kid', 'young_male', 'young_female', 'elderly', 'villain']);
const ALLOWED_EMOTIONS = new Set(['calm', 'crying', 'laughing', 'angry', 'shy', 'scared', 'whisper']);
const ALLOWED_AMBIENCE = new Set(['rain', 'night', 'water', 'storm', 'wind', 'dramatic_bg']);
const ALLOWED_SFX = new Set([
  'none',
  'door',
  'thunder',
  'footsteps',
  'laugh_sfx',
  'cry_sfx',
  'water_splash',
  'rain',
  'storm',
  'water',
  'night',
  'dramatic_bg',
]);

// Cooldown timestamps if free-tier daily RPD limit (10/day) is hit on TTS models
let liteTtsCooldownUntil = 0;
let previewTtsCooldownUntil = 0;

// In-memory LRU WAV cache (prevents duplicate API calls for repeated plays/edits)
const ttsMemoryCache = new Map<string, { wavBase64: string; voice: string; modelUsed: string }>();

function cacheTtsResult(
  key: string,
  val: { wavBase64: string; voice: string; modelUsed: string }
) {
  if (ttsMemoryCache.size >= 120) {
    const oldestKey = ttsMemoryCache.keys().next().value;
    if (oldestKey) ttsMemoryCache.delete(oldestKey);
  }
  ttsMemoryCache.set(key, val);
}

function getLanguageName(lang: string): string {
  if (lang === 'bn') return 'Bengali (বাংলা)';
  if (lang === 'hi') return 'Hindi (हिंदी)';
  return 'English';
}

function getSpeechLocale(lang: string): string {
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

async function withModelFallback<T>(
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

function formatApiError(err: unknown): { status: number; message: string; code: string } {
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

function getVoiceForRole(role: string): 'Leda' | 'Fenrir' | 'Aoede' | 'Charon' | 'Zephyr' | 'Orus' {
  switch (role) {
    case 'kid':
      return 'Leda';
    case 'young_male':
      return 'Fenrir';
    case 'young_female':
      return 'Aoede';
    case 'elderly':
      return 'Charon';
    case 'villain':
      return 'Orus';
    case 'narrator':
    default:
      return 'Zephyr';
  }
}

function ensureWavBase64(audioDataBase64: string, mimeType = ''): string {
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

function getStrictLanguageRule(language: string): string {
  if (language === 'bn') {
    return 'Speak 100% pure, natural Indian Bengali (কলকাতা/পশ্চিমবঙ্গের স্বাভাবিক বাঙালি উচ্চারণ). Never use a Hindi accent or Hindi pronunciation.';
  }
  if (language === 'hi') {
    return 'Speak 100% pure, natural Indian Hindi (शुद्ध स्वाभाविक भारतीय हिंदी उच्चारण). Never mix Bengali or other regional accents.';
  }
  return 'Speak 100% pure, crisp, natural Indian English with neutral articulation. Never mix Hindi or Bengali words or accents.';
}

function buildTtsStyleDirection(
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
    elderly: 'deep, mature, slightly gravelly wise grandfather/elderly voice speaking at a slow, measured 0.88x pace with thoughtful pauses',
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

function buildTtsPrompt(
  text: string,
  role: string,
  emotion: string,
  language: string,
  mode: string,
  speakerName?: string
): string {
  const style = buildTtsStyleDirection(role, emotion, language, mode, speakerName);
  return `${style}\nSpeak ONLY the exact text below from the first word to the very last syllable without cutting off or reading instructions aloud.\n\nText: ${text}`;
}

function enrichContextualSfx(text: string): 'water_splash' | 'footsteps' | 'laugh_sfx' | 'cry_sfx' | 'door' | 'thunder' | 'none' {
  const t = text.toLowerCase();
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
  if (/(cry|sob|scream|shriek|weep|চিৎকার|কাঁদ|কান্না|আর্তনাদ|চেঁচ|रोते|सिसक|चिल्ला)/i.test(t)) {
    return 'cry_sfx';
  }
  if (/(night|dark|storm|thunder|lightning|eerie|horror|ghost|রাত|অন্ধকার|ঝড়|ঝড়|বাজ|বিদ্যুৎ|ভূত|अंधेरा|रात|तूफान|बिजली)/i.test(t)) {
    return 'thunder';
  }
  return 'none';
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. OCR endpoint using gemini-3.5-flash-lite -> gemini-4-hydrogen
  app.post('/api/ocr', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      }
      const { imageBase64, mimeType, hint } = req.body ?? {};
      if (typeof imageBase64 !== 'string' || !imageBase64.length) {
        return res.status(400).json({ error: 'Missing imageBase64 payload.' });
      }
      if (typeof mimeType !== 'string' || !ALLOWED_IMAGE_MIMES.has(mimeType)) {
        return res.status(400).json({ error: 'Unsupported image format. Use JPG, PNG, or WEBP.' });
      }
      if (imageBase64.length > 18_000_000) {
        return res.status(400).json({ error: 'Image is too large. Please upload an image under 12 MB.' });
      }

      const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      const promptText =
        typeof hint === 'string' && hint.trim()
          ? `Extract the clean story or article text from this image (${hint.trim()}) in its original script (Bengali, Hindi, or English). Preserve natural paragraphs and dialogue quotes, omit page numbers or UI chrome, and return ONLY the extracted text.`
          : 'Extract all clean story or article text from this image accurately in its original script (Bengali, Hindi, or English). Preserve natural paragraphs and dialogue quotes, omit page numbers or UI chrome, and return ONLY the extracted text.';

      const { result } = await withModelFallback(
        ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
        async (model) => {
          const response = await ai.models.generateContent({
            model,
            contents: [
              {
                inlineData: {
                  mimeType,
                  data: cleanBase64,
                },
              },
              { text: promptText },
            ],
          });
          return (response.text || '').trim();
        }
      );

      if (!result) {
        return res.status(422).json({ error: 'No readable text was detected in this image.' });
      }
      return res.json({ text: result });
    } catch (err) {
      const formatted = formatApiError(err);
      return res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // 2. Clean Formatting & Smart Summary using gemini-3.5-flash-lite -> gemini-4-hydrogen
  app.post('/api/format', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      }
      const { text, action, language } = req.body ?? {};
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Please provide text to process.' });
      }
      if (text.length > 60_000) {
        return res.status(400).json({ error: 'Text exceeds maximum length (60,000 characters).' });
      }
      if (action !== 'clean' && action !== 'summary') {
        return res.status(400).json({ error: 'Invalid action. Expected "clean" or "summary".' });
      }

      const targetLang = ALLOWED_LANGUAGES.has(language) ? getLanguageName(language) : 'the original language of the text';

      const systemInstruction =
        action === 'clean'
          ? 'You are an expert literary editor. Clean messy OCR/PDF text: fix broken line wraps, merge fragmented sentences, normalize quotation marks and dialogue spacing, remove stray page headers/footers, and keep the original meaning and language intact. Return ONLY the cleaned text.'
          : `You are an expert editorial summarizer. Create a vivid, well-structured summary in ${targetLang} capturing the key plot points, characters, and mood for audio narration. Return ONLY the summary text.`;

      const { result } = await withModelFallback(
        ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
        async (model) => {
          const response = await ai.models.generateContent({
            model,
            contents: text.trim(),
            config: {
              systemInstruction,
            },
          });
          return (response.text || '').trim();
        }
      );

      return res.json({ text: result || text.trim() });
    } catch (err) {
      const formatted = formatApiError(err);
      return res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // 3. Script Generation using gemini-3.5-flash-lite -> gemini-4-hydrogen with mandatory Foley SFX tags
  app.post('/api/script', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      }
      const { text, language, mode } = req.body ?? {};
      if (typeof text !== 'string' || text.trim().length < 5) {
        return res.status(400).json({ error: 'Please enter or extract at least a short paragraph first.' });
      }
      if (text.length > 60_000) {
        return res.status(400).json({ error: 'Text is too long. Please keep under 60,000 characters.' });
      }

      const targetLang = ALLOWED_LANGUAGES.has(language) ? language : 'en';
      const targetMode = mode === 'host' ? 'host' : 'drama';
      const langLabel = getLanguageName(targetLang);

      const systemInstruction =
        targetMode === 'host'
          ? `You are a broadcast producer at JIT Radio Drama & AI Voice Studio.
Convert the source text into a natural single-host broadcast script in ${langLabel} (keep original language if already in ${langLabel}, or translate cleanly).
Rules:
- Set top-level "storyAmbience" to one of: "rain", "night", "water", "storm", "wind", "dramatic_bg" (default "dramatic_bg").
- Every line MUST use role "narrator" and speakerName "Studio Host".
- Split into natural 1-3 sentence segments for human breathing pauses.
- Pick emotion ("calm", "laughing", "crying", "scared", "angry", "whisper") matching the tone.
- Set per-line one-shot "sfx" to "none" unless a specific cue ("door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash") occurs.
- Keep any profanity/abusive words as-is so our censor engine beeps them.`
          : `You are a Radio Drama Director at JIT Radio Drama & AI Voice Studio.
Convert the story into an expressive multi-character radio drama script in ${langLabel} (keep original language if already in ${langLabel}, or translate naturally).
Rules:
- Set top-level "storyAmbience" matching the story's main setting from ONLY: "rain", "night", "water", "storm", "wind", "dramatic_bg" (default to "dramatic_bg" if no weather or outdoor setting is mentioned, or "night" for night/horror/darkness).
- SPEAKER ATTRIBUTION RULE: Carefully analyze WHO is actually speaking each quoted dialogue rather than who is being addressed! For example, if a quote says "আরে দাদু, আমি রোহন!..." or "Hey Grandpa, it's me Rohan!", the addressee is Grandpa and the actual speaker is Rohan ("young_male"), NOT Old Man ("elderly"). Check surrounding narration verbs (e.g., "রোহন বলল", "দাদু বললেন") and first-person self-identifications before assigning speakerName and role.
- Identify speakers consistently. Use roles ONLY from: "narrator", "young_male", "young_female", "elderly", "villain", "kid".
- Assign exact emotion ONLY from: "calm", "angry", "laughing", "scared", "crying", "whisper".
- MANDATORY Action SFX Tagging: NEVER leave all lines as "none". Actively assign matching per-line "sfx" from ONLY: "none", "door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash" whenever matching story events occur (e.g., "water_splash" for pond/পুকুর/জল/water, "footsteps" for walking/এগিয়ে গিয়ে/steps, "laugh_sfx" for হাসি/laugh, "cry_sfx" for চিৎকার/কান্না/cry/scream, "door" for দরজা/door/knock, "thunder" for রাত/অন্ধকার/ঝড়/night/dark/storm).
- Set sfxTiming to "before", "during", or "after".
- Do NOT include speaker names inside the dialogue "text" field.`;

      const { result: rawJson } = await withModelFallback(
        ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
        async (model) => {
          const response = await ai.models.generateContent({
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
                          enum: ['narrator', 'young_male', 'young_female', 'elderly', 'villain', 'kid'],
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

      const sanitizedLines = rawLines
        .filter((l: any) => l && typeof l.text === 'string' && l.text.trim().length > 0)
        .map((l: any, idx: number) => {
          const lineText = l.text.trim();
          const modelSfx = ALLOWED_SFX.has(l.sfx) ? l.sfx : 'none';
          const autoSfx = modelSfx === 'none' ? enrichContextualSfx(lineText) : modelSfx;
          return {
            id: `line-${idx + 1}-${Date.now()}`,
            speakerName:
              targetMode === 'host'
                ? 'Studio Host'
                : typeof l.speakerName === 'string' && l.speakerName.trim()
                  ? l.speakerName.trim()
                  : 'Narrator',
            role: targetMode === 'host' ? 'narrator' : ALLOWED_ROLES.has(l.role) ? l.role : 'narrator',
            emotion: ALLOWED_EMOTIONS.has(l.emotion) ? l.emotion : 'calm',
            text: lineText,
            sfx: autoSfx,
            sfxTiming: l.sfxTiming === 'before' || l.sfxTiming === 'after' ? l.sfxTiming : 'before',
          };
        });

      // Guarantee Radio Drama mode never leaves all lines as "none"
      if (targetMode === 'drama' && sanitizedLines.length > 0 && sanitizedLines.every((l: any) => l.sfx === 'none')) {
        sanitizedLines[0].sfx =
          storyAmbience === 'water'
            ? 'water_splash'
            : storyAmbience === 'night' || storyAmbience === 'storm'
              ? 'thunder'
              : 'footsteps';
        sanitizedLines[0].sfxTiming = 'before';
      }

      if (!sanitizedLines.length) {
        return res.status(422).json({ error: 'Could not extract any playable lines from the input.' });
      }

      return res.json({
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Untitled Studio Production',
        summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
        language: targetLang,
        mode: targetMode,
        storyAmbience,
        lines: sanitizedLines,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      return res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  async function synthesizeViaGeminiLive(
    text: string,
    voice: string,
    styleDirection: string,
    langName: string
  ): Promise<string> {
    const chunks: Buffer[] = [];
    let resolved = false;
    let resolveTurn!: () => void;
    let rejectTurn!: (err: unknown) => void;
    const turnPromise = new Promise<void>((res, rej) => {
      resolveTurn = res;
      rejectTurn = rej;
    });

    const session = await audioAi.live.connect({
      model: 'gemini-4-live',
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
        },
        systemInstruction: `You are a voice actor. ${styleDirection} Speak ONLY the exact ${langName} text provided by the user verbatim from start to finish without cutting off the ending, and do not add greetings or extra commentary.`,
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
          setTimeout(() => rej(new Error('Gemini Live TTS timed out')), 22000)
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

  // 4. Expressive Human Voice TTS (cache -> gemini-3.8-flash-lite-tts -> gemini-2.5-flash-preview-tts -> gemini-4-live)
  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      }
      const { text, role, emotion, language, mode, speakerName } = req.body ?? {};
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Missing text for speech synthesis.' });
      }
      if (text.length > 2500) {
        return res.status(400).json({ error: 'Dialogue segment is too long for single synthesis.' });
      }

      const safeRole = ALLOWED_ROLES.has(role) ? role : 'narrator';
      const safeEmotion = ALLOWED_EMOTIONS.has(emotion) ? emotion : 'calm';
      const safeLang = ALLOWED_LANGUAGES.has(language) ? language : 'en';
      const safeMode = mode === 'host' ? 'host' : 'drama';
      const voice = getVoiceForRole(safeRole);
      const trimmedText = text.trim();

      const cacheKey = `${safeLang}::${safeMode}::${safeRole}::${safeEmotion}::${trimmedText}`;
      const cached = ttsMemoryCache.get(cacheKey);
      if (cached) {
        return res.json({
          wavBase64: cached.wavBase64,
          mimeType: 'audio/wav',
          voice: cached.voice,
          modelUsed: cached.modelUsed,
        });
      }

      const styleDirection = buildTtsStyleDirection(safeRole, safeEmotion, safeLang, safeMode, speakerName);
      const ttsPrompt = buildTtsPrompt(trimmedText, safeRole, safeEmotion, safeLang, safeMode, speakerName);

      let wavBase64: string | null = null;
      let modelUsed = 'gemini-3.8-flash-lite-tts';
      let lastError: unknown = null;

      // Tier 1: gemini-3.8-flash-lite-tts (unless in 429 cooldown; 6.5s timeout avoids 32s quota stalls)
      if (Date.now() >= liteTtsCooldownUntil) {
        try {
          const interaction = await Promise.race([
            audioAi.interactions.create({
              model: 'gemini-3.8-flash-lite-tts',
              input: [
                {
                  type: 'text',
                  text: trimmedText,
                  annotations: [
                    {
                      type: 'speech_metadata',
                      style: styleDirection,
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: [
                  {
                    language: getSpeechLocale(safeLang),
                    voice,
                  },
                ],
              },
              store: false,
            }),
            new Promise<never>((_, rej) =>
              setTimeout(() => rej(new Error('429 RESOURCE_EXHAUSTED timeout')), 6500)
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
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('timeout')) {
            liteTtsCooldownUntil = Date.now() + 10 * 60 * 1000;
          }
        }
      }

      // Tier 2: gemini-2.5-flash-preview-tts (unless in 429 cooldown)
      if (!wavBase64 && Date.now() >= previewTtsCooldownUntil) {
        try {
          const response = await Promise.race([
            ai.models.generateContent({
              model: 'gemini-2.5-flash-preview-tts',
              contents: [{ parts: [{ text: ttsPrompt }] }],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: voice },
                  },
                },
              },
            }),
            new Promise<never>((_, rej) =>
              setTimeout(() => rej(new Error('429 RESOURCE_EXHAUSTED timeout')), 6500)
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
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('timeout')) {
            previewTtsCooldownUntil = Date.now() + 10 * 60 * 1000;
          }
        }
      }

      // Tier 3: gemini-4-live (Live API audio synthesis — bypasses 10-RPD TTS REST free-tier cap)
      if (!wavBase64) {
        try {
          wavBase64 = await withFastRetry(
            () => synthesizeViaGeminiLive(trimmedText, voice, styleDirection, getLanguageName(safeLang)),
            2
          );
          modelUsed = 'gemini-4-live';
        } catch (liveErr) {
          lastError = liveErr;
        }
      }

      if (!wavBase64) {
        throw lastError || new Error('Gemini speech synthesis returned empty audio.');
      }

      cacheTtsResult(cacheKey, { wavBase64, voice, modelUsed });

      return res.json({
        wavBase64,
        mimeType: 'audio/wav',
        voice,
        modelUsed,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      return res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JIT Voice Studio server running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

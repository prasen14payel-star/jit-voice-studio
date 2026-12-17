// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import { GoogleGenAI, Modality } from '@google/genai';

const ALLOWED_LANGUAGES = new Set(['bn', 'hi', 'en']);
const ALLOWED_ROLES = new Set([
  'narrator',
  'kid',
  'young_male',
  'young_female',
  'elderly',
  'elderly_female',
  'villain',
]);
const ALLOWED_EMOTIONS = new Set([
  'calm',
  'crying',
  'laughing',
  'angry',
  'shy',
  'scared',
  'whisper',
]);

let flash25CooldownUntil = 0;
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
  if (ttsMemoryCache.size >= 150) {
    const oldestKey = ttsMemoryCache.keys().next().value;
    if (oldestKey) ttsMemoryCache.delete(oldestKey);
  }
  ttsMemoryCache.set(key, val);
}

function getTtsAiClients() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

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

function isRetryableTtsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    msg.includes('GenerateRequestsPerDay') ||
    msg.includes('requests per day') ||
    msg.includes('404')
  ) {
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

async function withFastTtsRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts || !isRetryableTtsError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  throw lastError;
}

export function getVoiceForRole(
  role: string
): 'Leda' | 'Fenrir' | 'Aoede' | 'Charon' | 'Zephyr' | 'Orus' {
  switch (role) {
    case 'kid':
      return 'Leda';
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

export function getEmotionActingLabel(emotion: string): string {
  switch (emotion) {
    case 'scared':
      return 'Scared / Suspense';
    case 'crying':
      return 'Sad / Crying';
    case 'laughing':
      return 'Laughing / Joyful';
    case 'angry':
      return 'Angry / Quarrel';
    case 'shy':
      return 'Shy';
    case 'whisper':
      return 'Hushed Whisper';
    case 'calm':
    default:
      return 'Calm';
  }
}

export function getNativePhoneticDirective(language: string, emotion = 'calm'): string {
  const emotionLabel = getEmotionActingLabel(emotion);
  if (language === 'bn') {
    return `Perform this line like a seasoned Indian Bengali radio-drama voice actor with natural breath pauses, realistic pitch modulation, and genuine ${emotionLabel} emotion in pure fluent Indian Bengali (কলকাতা/পশ্চিমবঙ্গের স্বাভাবিক বাঙালি উচ্চারণ). Speak ONLY the dialogue text:`;
  }
  if (language === 'hi') {
    return `Perform this line like a seasoned Indian Hindi radio-drama voice actor with natural breath pauses, realistic pitch modulation, and genuine ${emotionLabel} emotion in pure fluent Indian Hindi. Speak ONLY the dialogue text:`;
  }
  return `Perform this line like a seasoned radio-drama voice actor with natural breath pauses, realistic pitch modulation, and genuine ${emotionLabel} emotion in fluent Indian English. Speak ONLY the dialogue text:`;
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
  const directive = getNativePhoneticDirective(language, emotion);
  return `${style}\n${directive}\n\n${text}`;
}

function stripSfxTagsForTts(rawText: string): string {
  return rawText
    .replace(/\[\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^\]]*\]/gi, ' ')
    .replace(/\(\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^)]*\)/gi, ' ')
    .replace(/\([^)]*(?:শব্দ|আওয়াজ|আওয়াজ|চিৎকার|বাতাস|দরজা খোলার)[^)]*\)/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatTtsError(err: unknown): { status: number; message: string; code: string } {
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

async function synthesizeViaGeminiLive(
  audioAi: GoogleGenAI,
  text: string,
  voice: string,
  styleDirection: string,
  langName: string,
  actingDirective: string,
  timeoutMs = 7500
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
      systemInstruction: `You are a seasoned ${langName} radio-drama voice actor. ${styleDirection} ${actingDirective} Speak verbatim from the first word to the last syllable with natural human breath pauses and genuine emotion.`,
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
          setTimeout(resolveTurn, 140);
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
    const trimmedText = stripSfxTagsForTts(text);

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

    const clients = getTtsAiClients();
    if (!clients) {
      return { status: 500, json: { error: 'GEMINI_API_KEY is not configured on the server.' } };
    }

    const styleDirection = buildTtsStyleDirection(safeRole, safeEmotion, safeLang, safeMode, speakerName);
    const actingDirective = getNativePhoneticDirective(safeLang, safeEmotion);
    const ttsPrompt = buildTtsPrompt(trimmedText, safeRole, safeEmotion, safeLang, safeMode, speakerName);

    const requestStartAt = Date.now();
    let wavBase64: string | null = null;
    let modelUsed = 'gemini-2.5-flash-preview-tts';
    let lastError: unknown = null;

    // Primary: gemini-2.5-flash-preview-tts with up to 3 retries (1.5s, 3s, 4.5s backoff) on 503/429 before fallback
    if (Date.now() >= previewTtsCooldownUntil) {
      const retryBackoffsMs = [1500, 3000, 4500];
      for (let retryIdx = 0; retryIdx <= retryBackoffsMs.length; retryIdx++) {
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
              setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), 5800)
            ),
          ]);
          const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (!inlineData?.data) {
            throw new Error('Empty audio payload from gemini-2.5-flash-preview-tts');
          }
          wavBase64 = ensureWavBase64(inlineData.data, inlineData.mimeType || 'audio/L16;rate=24000');
          modelUsed = 'gemini-2.5-flash-preview-tts';
          break;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isDailyQuotaExhausted =
            msg.includes('GenerateRequestsPerDay') || msg.includes('requests per day');
          const isTransient503Or429 =
            msg.includes('503') ||
            msg.includes('UNAVAILABLE') ||
            msg.includes('high demand') ||
            msg.includes('timeout') ||
            (!isDailyQuotaExhausted && (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')));

          if (isTransient503Or429 && retryIdx < retryBackoffsMs.length) {
            await new Promise((r) => setTimeout(r, retryBackoffsMs[retryIdx]));
            continue;
          }

          if (
            isDailyQuotaExhausted ||
            msg.includes('404') ||
            msg.includes('429') ||
            msg.includes('RESOURCE_EXHAUSTED') ||
            msg.includes('503') ||
            msg.includes('timeout')
          ) {
            previewTtsCooldownUntil = Date.now() + 2 * 60 * 1000;
          }
          break;
        }
      }
    }

    // Secondary: seamless gemini-2.5-flash fallback only if all 3 retries fail
    if (!wavBase64 && Date.now() >= flash25CooldownUntil) {
      try {
        const response = await Promise.race([
          clients.ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: [{ parts: [{ text: ttsPrompt }] }],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
            },
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), 3200)
          ),
        ]);
        const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inlineData?.data) {
          throw new Error('Empty audio payload from gemini-2.5-flash');
        }
        wavBase64 = ensureWavBase64(inlineData.data, inlineData.mimeType || 'audio/L16;rate=24000');
        modelUsed = 'gemini-2.5-flash';
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('404') ||
          msg.includes('GenerateRequestsPerDay') ||
          msg.includes('requests per day')
        ) {
          flash25CooldownUntil = Date.now() + 30 * 60 * 1000;
        }
      }
    }

    // Tertiary expressive human voice: gemini-3.8-flash-lite-tts via Interactions API (healthy ~2s)
    if (!wavBase64 && Date.now() >= liteTtsCooldownUntil) {
      const remainingBudget = Math.max(2400, 22000 - (Date.now() - requestStartAt));
      try {
        const interaction = await Promise.race([
          clients.audioAi.interactions.create({
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text: trimmedText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: `${styleDirection} ${actingDirective}`,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: getSpeechLocale(safeLang), voice }],
            },
            store: false,
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), Math.min(3400, remainingBudget))
          ),
        ]);

        if (!interaction.output_audio?.data) {
          throw new Error('Empty audio payload from gemini-3.8-flash-lite-tts');
        }
        wavBase64 = ensureWavBase64(
          interaction.output_audio.data,
          interaction.output_audio.mime_type || 'audio/wav'
        );
        modelUsed = 'gemini-3.8-flash-lite-tts';
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('GenerateRequestsPerDay') ||
          msg.includes('requests per day') ||
          msg.includes('Rate limit exceeded') ||
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('timeout') ||
          msg.includes('404')
        ) {
          liteTtsCooldownUntil = Date.now() + 2 * 60 * 1000;
        }
      }
    }

    // Quaternary expressive human actor: gemini-4-live
    if (!wavBase64) {
      const remainingLiveBudget = Math.max(5500, 22000 - (Date.now() - requestStartAt));
      try {
        wavBase64 = await synthesizeViaGeminiLive(
          clients.audioAi,
          trimmedText,
          voice,
          styleDirection,
          getLanguageName(safeLang),
          actingDirective,
          Math.min(7800, remainingLiveBudget)
        );
        modelUsed = 'gemini-4-live';
      } catch (liveErr) {
        lastError = liveErr;
      }
    }

    if (!wavBase64) {
      throw lastError || new Error('Gemini voice studio returned empty audio.');
    }

    const responseMimeType = 'audio/wav';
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
    const formatted = formatTtsError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

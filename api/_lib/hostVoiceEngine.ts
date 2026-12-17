import { GoogleGenAI } from '@google/genai';
import {
  ensureWavBase64,
  getStrictLanguageRule,
  getVoiceForRole,
} from './lockedVoiceEngine';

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

let hostPreviewCooldownUntil = 0;
let hostFlash25CooldownUntil = 0;
let hostFlash38CooldownUntil = 0;
let hostLiteCooldownUntil = 0;

const hostTtsMemoryCache = new Map<
  string,
  { wavBase64: string; mimeType: string; voice: string; modelUsed: string }
>();

function cacheHostTtsResult(
  key: string,
  val: { wavBase64: string; mimeType: string; voice: string; modelUsed: string }
) {
  if (hostTtsMemoryCache.size >= 150) {
    const oldest = hostTtsMemoryCache.keys().next().value;
    if (oldest) hostTtsMemoryCache.delete(oldest);
  }
  hostTtsMemoryCache.set(key, val);
}

function getHostAiClients() {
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

function getHostLanguageLabel(language: string): string {
  if (language === 'bn') return 'Indian Bengali (বাংলা)';
  if (language === 'hi') return 'Indian Hindi (हिंदी)';
  return 'English';
}

function getHostSpeechLocale(language: string): string {
  if (language === 'bn') return 'bn-IN';
  if (language === 'hi') return 'hi-IN';
  return 'en-IN';
}

function getHostEmotionCue(emotion: string): string {
  switch (emotion) {
    case 'laughing':
      return 'warm, cheerful, joyful storytelling delivery';
    case 'crying':
      return 'gentle, deeply empathetic documentary delivery';
    case 'scared':
      return 'hushed, intriguing suspense storytelling delivery';
    case 'angry':
      return 'intense, emphatic broadcast commentator delivery';
    case 'whisper':
    case 'shy':
      return 'soft, intimate hushed microphone delivery';
    case 'calm':
    default:
      return 'warm, natural, expressive Indian radio/podcast host delivery with subtle breath pauses';
  }
}

export function buildHostNarrationPrompt(
  trimmedText: string,
  emotion: string,
  language: string
): string {
  const langLabel = getHostLanguageLabel(language);
  const langRule = getStrictLanguageRule(language);
  const emotionCue = getHostEmotionCue(emotion);
  const quotedText = trimmedText.replace(/"/g, "'");
  return `${langRule} Style: ${emotionCue}. You are a pure Text-to-Speech voice actor. Read ONLY the exact quoted text below word-for-word in warm, natural, expressive ${langLabel}. NEVER reply, NEVER comment, NEVER agree, NEVER add intro/outro phrases like 'একদম ঠিক কথা' or 'আপনার ভাবনাটি সুন্দর', and NEVER paraphrase: "${quotedText}"`;
}

function stripSfxTagsForHostTts(rawText: string): string {
  return rawText
    .replace(/\[\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^\]]*\]/gi, ' ')
    .replace(/\(\s*(?:sfx|sound|audio|effect|fx|শব্দ|আওয়াজ|আওয়াজ)\s*[:\-–—]?[^)]*\)/gi, ' ')
    .replace(/\([^)]*(?:শব্দ|আওয়াজ|আওয়াজ|চিৎকার|বাতাস|দরজা খোলার)[^)]*\)/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatHostTtsError(err: unknown): { status: number; message: string; code: string } {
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
      message: 'Gemini TTS quota limit reached (429). Please retry shortly.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      code: 'SERVICE_BUSY',
      message: 'Gemini TTS service is temporarily busy (503). Please retry.',
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: raw || 'Failed to synthesize Host Mode Gemini TTS narration.',
  };
}

/**
 * Pure non-conversational Text-to-Speech handler for Host Mode (`Studio Host`).
 * Uses dedicated TTS models only (NEVER conversational Live chat audio) so output
 * is 100% verbatim narration with zero AI replies, zero comments, and zero truncation.
 */
export async function handleHostTtsRequest(body: any): Promise<{ status: number; json: any }> {
  try {
    const { text, role, emotion, language } = body ?? {};
    if (typeof text !== 'string' || !text.trim()) {
      return { status: 400, json: { error: 'Missing text for Host narration.' } };
    }
    if (text.length > 2500) {
      return { status: 400, json: { error: 'Host narration segment is too long for single synthesis.' } };
    }

    const safeRole = ALLOWED_ROLES.has(role) ? role : 'narrator';
    const safeEmotion = ALLOWED_EMOTIONS.has(emotion) ? emotion : 'calm';
    const safeLang = ALLOWED_LANGUAGES.has(language) ? language : 'en';
    const voice = safeRole === 'narrator' ? 'Zephyr' : getVoiceForRole(safeRole);
    const trimmedText = stripSfxTagsForHostTts(text);

    if (!trimmedText) {
      return { status: 400, json: { error: 'No speakable narration remaining after stripping SFX tags.' } };
    }

    const cacheKey = `${safeLang}::host-tts-v2::${safeRole}::${safeEmotion}::${trimmedText}`;
    const cached = hostTtsMemoryCache.get(cacheKey);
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

    const clients = getHostAiClients();
    if (!clients) {
      return { status: 500, json: { error: 'GEMINI_API_KEY is not configured on the server.' } };
    }

    const hostPrompt = buildHostNarrationPrompt(trimmedText, safeEmotion, safeLang);
    const langLabel = getHostLanguageLabel(safeLang);
    const styleMeta = `${getStrictLanguageRule(safeLang)} ${getHostEmotionCue(safeEmotion)} Pure verbatim Text-to-Speech narration in ${langLabel}: speak ONLY the input text word-for-word without adding or removing anything.`;
    const requestStartAt = Date.now();

    let wavBase64: string | null = null;
    let modelUsed = 'gemini-2.5-flash-preview-tts';
    let lastError: unknown = null;

    // 1. Pure Text-to-Speech primary: gemini-2.5-flash-preview-tts with 3 retries (1.5s, 3s, 4.5s backoff) on 503/429
    if (Date.now() >= hostPreviewCooldownUntil) {
      const retryBackoffsMs = [1500, 3000, 4500];
      for (let retryIdx = 0; retryIdx <= retryBackoffsMs.length; retryIdx++) {
        try {
          const response = await Promise.race([
            clients.ai.models.generateContent({
              model: 'gemini-2.5-flash-preview-tts',
              contents: [{ parts: [{ text: hostPrompt }] }],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
                },
              },
            }),
            new Promise<never>((_, rej) =>
              setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), 5200)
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
            hostPreviewCooldownUntil = Date.now() + 2 * 60 * 1000;
          }
          break;
        }
      }
    }

    // 2. Seamless gemini-2.5-flash fallback if all 3 retries fail (exact same verbatim instruction)
    if (!wavBase64 && Date.now() >= hostFlash25CooldownUntil) {
      try {
        const response = await Promise.race([
          clients.ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: [{ parts: [{ text: hostPrompt }] }],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              },
            },
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), 3500)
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
          hostFlash25CooldownUntil = Date.now() + 30 * 60 * 1000;
        }
      }
    }

    // 3. Pure Text-to-Speech tertiary: gemini-3.8-flash-tts (dedicated non-conversational podcast TTS)
    if (!wavBase64 && Date.now() >= hostFlash38CooldownUntil) {
      const remainingBudget = Math.max(4500, 22000 - (Date.now() - requestStartAt));
      try {
        const interaction = await Promise.race([
          clients.audioAi.interactions.create({
            model: 'gemini-3.8-flash-tts',
            input: [
              {
                type: 'text',
                text: trimmedText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: styleMeta,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: getHostSpeechLocale(safeLang), voice }],
            },
            store: false,
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), Math.min(4800, remainingBudget))
          ),
        ]);

        if (!interaction.output_audio?.data) {
          throw new Error('Empty audio payload from gemini-3.8-flash-tts');
        }
        wavBase64 = ensureWavBase64(
          interaction.output_audio.data,
          interaction.output_audio.mime_type || 'audio/wav'
        );
        modelUsed = 'gemini-3.8-flash-tts';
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
          hostFlash38CooldownUntil = Date.now() + 2 * 60 * 1000;
        }
      }
    }

    // 4. Pure Text-to-Speech quaternary: gemini-3.8-flash-lite-tts
    if (!wavBase64 && Date.now() >= hostLiteCooldownUntil) {
      const remainingBudget = Math.max(2500, 22000 - (Date.now() - requestStartAt));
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
                    style: styleMeta,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: getHostSpeechLocale(safeLang), voice }],
            },
            store: false,
          }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('503 UNAVAILABLE timeout')), Math.min(3500, remainingBudget))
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
          hostLiteCooldownUntil = Date.now() + 2 * 60 * 1000;
        }
      }
    }

    if (!wavBase64) {
      throw lastError || new Error('Gemini Host TTS returned empty audio.');
    }

    const responseMimeType = 'audio/wav';
    cacheHostTtsResult(cacheKey, { wavBase64, mimeType: responseMimeType, voice, modelUsed });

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
    const formatted = formatHostTtsError(err);
    return { status: formatted.status, json: { error: formatted.message, code: formatted.code } };
  }
}

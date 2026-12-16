import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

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
const ALLOWED_ROLES = new Set(['narrator', 'kid', 'young_male', 'young_female', 'elderly']);
const ALLOWED_EMOTIONS = new Set(['calm', 'crying', 'laughing', 'angry', 'shy', 'scared']);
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

function getLanguageName(lang: string): string {
  if (lang === 'bn') return 'Bengali (বাংলা)';
  if (lang === 'hi') return 'Hindi (हिंदी)';
  return 'English';
}

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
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
  runner: (model: string) => Promise<T>
): Promise<{ result: T; modelUsed: string }> {
  let lastErr: unknown;
  for (const model of models) {
    try {
      const result = await withFastRetry(() => runner(model), 2);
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
      message: 'Cloud voice quota is busy. Switching to instant local fallback.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      code: 'SERVICE_BUSY',
      message: 'Cloud AI is experiencing brief high demand. Switching to local fallback.',
    };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: raw || 'An unexpected server error occurred.',
  };
}

function getVoiceForRole(role: string): 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr' {
  switch (role) {
    case 'young_male':
      return 'Puck';
    case 'young_female':
      return 'Kore';
    case 'elderly':
      return 'Fenrir';
    case 'kid':
      return 'Zephyr';
    case 'narrator':
    default:
      return 'Charon';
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

function buildTtsPrompt(
  text: string,
  role: string,
  emotion: string,
  language: string,
  mode: string,
  speakerName?: string
): string {
  const langLabel = getLanguageName(language);

  if (mode === 'host') {
    const tone =
      emotion === 'laughing'
        ? 'warm, cheerful, smiling podcast host'
        : emotion === 'crying'
          ? 'gentle, deeply empathetic documentary presenter'
          : emotion === 'scared'
            ? 'hushed, intriguing suspense storyteller'
            : 'warm, articulate, natural human radio host with natural breathing pauses at commas and periods';
    return `Read ONLY the following ${langLabel} text aloud clearly in a clean studio recording style as a ${tone}. Do not read instructions aloud.\n\nText: ${text}`;
  }

  const roleDescriptions: Record<string, string> = {
    narrator: 'warm, expressive Indian radio drama narrator',
    kid: 'bright, innocent, playful young child',
    young_male: 'clear, warm, conversational young Indian man',
    young_female: 'soft, expressive, natural young Indian woman',
    elderly: 'deep, calm, wise grandfather/grandmother with slightly slower measured cadence',
  };

  const emotionDirections: Record<string, string> = {
    calm: 'calm, steady, conversational tone with natural breathing pauses',
    crying: 'crying, heartbroken, trembling voice with gentle emotional pauses',
    laughing: 'joyful, laughing, bright cheerful delivery with natural warmth',
    angry: 'angry, heated, sharp, assertive quarrel tone',
    shy: 'soft, hesitant, blushing, quiet shy tone',
    scared: 'scared, trembling, breathless, suspenseful tone',
  };

  const persona = roleDescriptions[role] || roleDescriptions.narrator;
  const mood = emotionDirections[emotion] || emotionDirections.calm;
  const nameHint = speakerName ? ` (${speakerName})` : '';

  return `Perform ONLY the spoken line below in ${langLabel} as a ${persona}${nameHint} with a ${mood}. Keep crisp studio clarity with natural breathing pauses at punctuation. Do not read character names or directions aloud.\n\nLine: ${text}`;
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. OCR endpoint using gemini-2.5-flash -> gemini-2.5-flash-lite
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
        ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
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
            config: {
              thinkingConfig: { thinkingBudget: 0 },
            },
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

  // 2. Clean Formatting & Smart Summary using gemini-2.5-flash -> gemini-2.5-flash-lite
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
        ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
        async (model) => {
          const response = await ai.models.generateContent({
            model,
            contents: text.trim(),
            config: {
              systemInstruction,
              thinkingConfig: { thinkingBudget: 0 },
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

  // 3. Script Generation using gemini-2.5-flash (thinkingBudget: 0) with mandatory Foley SFX tags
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
- Pick emotion ("calm", "laughing", "crying", "scared", "angry", "shy") matching the tone.
- Set per-line one-shot "sfx" to "none" unless a specific cue ("door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash") occurs.
- Keep any profanity/abusive words as-is so our censor engine beeps them.`
          : `You are a Radio Drama Director at JIT Radio Drama & AI Voice Studio.
Convert the story into an expressive multi-character radio drama script in ${langLabel} (keep original language if already in ${langLabel}, or translate naturally).
Rules:
- Set top-level "storyAmbience" matching the story's main setting from ONLY: "rain", "night", "water", "storm", "wind", "dramatic_bg" (default to "dramatic_bg" if no weather or outdoor setting is mentioned).
- Identify speakers consistently. Use roles ONLY from: "narrator", "kid", "young_male", "young_female", "elderly".
- Assign exact emotion ONLY from: "calm", "crying", "laughing", "angry", "shy", "scared".
- Assign per-line one-shot action "sfx" ONLY from: "none", "door", "thunder", "footsteps", "laugh_sfx", "cry_sfx", "water_splash" whenever that exact action happens in the line.
- Set sfxTiming to "before", "during", or "after".
- Do NOT include speaker names inside the dialogue "text" field.`;

      const { result: rawJson } = await withModelFallback(
        ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
        async (model) => {
          const response = await ai.models.generateContent({
            model,
            contents: `Create a ${targetMode === 'host' ? 'Host Narration' : 'Radio Drama'} JSON script in ${langLabel}:\n\n${text.trim()}`,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingBudget: 0 },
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
                          enum: ['narrator', 'kid', 'young_male', 'young_female', 'elderly'],
                        },
                        emotion: {
                          type: Type.STRING,
                          enum: ['calm', 'crying', 'laughing', 'angry', 'shy', 'scared'],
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
        .map((l: any, idx: number) => ({
          id: `line-${idx + 1}-${Date.now()}`,
          speakerName:
            targetMode === 'host'
              ? 'Studio Host'
              : typeof l.speakerName === 'string' && l.speakerName.trim()
                ? l.speakerName.trim()
                : 'Narrator',
          role: targetMode === 'host' ? 'narrator' : ALLOWED_ROLES.has(l.role) ? l.role : 'narrator',
          emotion: ALLOWED_EMOTIONS.has(l.emotion) ? l.emotion : 'calm',
          text: l.text.trim(),
          sfx: ALLOWED_SFX.has(l.sfx) ? l.sfx : 'none',
          sfxTiming: l.sfxTiming === 'before' || l.sfxTiming === 'after' ? l.sfxTiming : 'before',
        }));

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

  // 4. Expressive Human Voice TTS (gemini-2.5-flash-preview-tts -> gemini-3.8-flash-lite-tts fallback)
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
      const ttsPrompt = buildTtsPrompt(text.trim(), safeRole, safeEmotion, safeLang, safeMode, speakerName);

      let wavBase64: string | null = null;

      try {
        const ttsResult = await withFastRetry(async () => {
          const response = await ai.models.generateContent({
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
          });
          const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (!inlineData?.data) {
            throw new Error('Empty audio payload from gemini-2.5-flash-preview-tts');
          }
          return ensureWavBase64(inlineData.data, inlineData.mimeType || 'audio/L16;rate=24000');
        }, 2);
        wavBase64 = ttsResult;
      } catch {
        const fallbackModel = safeMode === 'host' ? 'gemini-3.8-flash-lite-tts' : 'gemini-3.8-flash-tts';
        const interaction = await withFastRetry(
          () =>
            audioAi.interactions.create({
              model: fallbackModel,
              input: [
                {
                  type: 'text',
                  text: text.trim(),
                  annotations: [
                    {
                      type: 'speech_metadata',
                      style: `Speak naturally in ${getLanguageName(safeLang)} with ${safeEmotion} emotion as ${safeRole}.`,
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: [{ voice }],
              },
              store: false,
            }),
          2
        );
        if (interaction.output_audio?.data) {
          wavBase64 = ensureWavBase64(
            interaction.output_audio.data,
            interaction.output_audio.mime_type || 'audio/wav'
          );
        }
      }

      if (!wavBase64) {
        return res.status(502).json({ error: 'Cloud TTS unavailable. Falling back to local voice.' });
      }

      return res.json({
        wavBase64,
        mimeType: 'audio/wav',
        voice,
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

import { censorProfanity } from './profanityFilter';
import {
  renderBandLimitedSfxBuffer,
  renderCensorBeepBuffer,
  renderContinuousAmbienceBuffer,
} from './sfxEngine';
import {
  createSilentCadenceBuffer,
  processSpeechWavToStudioBuffer,
} from './voiceProcessor';
import type {
  OutputLanguage,
  PreRenderedLine,
  PreRenderedSegment,
  ReadingMode,
  ScriptLine,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';
import { stripWrittenSfxTags } from '../utils/sfxCueParser';

let sharedBeepBufferPromise: Promise<AudioBuffer> | null = null;
const sfxBufferCache = new Map<string, AudioBuffer>();
const ambienceBufferCache = new Map<StoryAmbienceType, Promise<AudioBuffer>>();

export function getSharedBeepBuffer(): Promise<AudioBuffer> {
  if (!sharedBeepBufferPromise) {
    sharedBeepBufferPromise = renderCensorBeepBuffer();
  }
  return sharedBeepBufferPromise;
}

export function getCachedAmbienceBuffer(ambience: StoryAmbienceType): Promise<AudioBuffer> {
  const existing = ambienceBufferCache.get(ambience);
  if (existing) return existing;
  const promise = renderContinuousAmbienceBuffer(ambience);
  ambienceBufferCache.set(ambience, promise);
  return promise;
}

export async function getCachedSfxBuffer(sfx: SfxType, durationSec = 2.6): Promise<AudioBuffer | null> {
  if (sfx === 'none') return null;
  const key = `${sfx}`;
  const cached = sfxBufferCache.get(key);
  if (cached) return cached;
  const rendered = await renderBandLimitedSfxBuffer(sfx, durationSec);
  if (rendered) {
    sfxBufferCache.set(key, rendered);
  }
  return rendered;
}

export function buildLineCacheKey(line: ScriptLine, language: OutputLanguage, mode: ReadingMode): string {
  return `${language}::${mode}::${line.role}::${line.emotion}::${line.speakerName}::${line.text}`;
}

let nextTtsDispatchAt = 0;

async function waitForTtsPacingSlot(minStaggerMs = 1200): Promise<void> {
  const now = Date.now();
  const scheduledAt = Math.max(now, nextTtsDispatchAt);
  nextTtsDispatchAt = scheduledAt + minStaggerMs;
  const waitMs = scheduledAt - now;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

async function requestTtsOnce(
  text: string,
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<string> {
  await waitForTtsPacingSlot(1200);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        role: line.role,
        emotion: line.emotion,
        language,
        mode,
        speakerName: line.speakerName,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.wavBase64) {
      const err = new Error(data.error || `Gemini TTS failed with status ${res.status}`) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    return data.wavBase64 as string;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTtsWavBase64(
  text: string,
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<string | null> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await requestTtsOnce(text, line, language, mode);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: number })?.status;
      const isNonRetryable =
        status === 400 ||
        status === 403 ||
        msg.includes('API key is invalid') ||
        msg.includes('requests per day');

      if (isNonRetryable || attempt === maxAttempts) {
        return null;
      }

      const isRateOrBusy =
        status === 429 ||
        status === 503 ||
        msg.includes('429') ||
        msg.includes('503') ||
        msg.includes('RESOURCE_EXHAUSTED');

      const backoffMs = isRateOrBusy
        ? 1200 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250)
        : 600 * attempt;
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  return null;
}

export async function preRenderSingleLine(
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode,
  decodeCtx: BaseAudioContext
): Promise<PreRenderedLine> {
  const cleanLineText = stripWrittenSfxTags(line.text);
  const censored = censorProfanity(cleanLineText || line.text);
  const beepBuffer = await getSharedBeepBuffer();
  const sfxBuffer = await getCachedSfxBuffer(line.sfx, 2.6);

  const extraSfxBuffers: Array<{ sfx: SfxType; buffer: AudioBuffer }> = [];
  for (const extra of line.extraSfx ?? []) {
    const buf = await getCachedSfxBuffer(extra, 2.6);
    if (buf) extraSfxBuffers.push({ sfx: extra, buffer: buf });
  }

  const trailingSfxBuffers: Array<{ sfx: SfxType; buffer: AudioBuffer }> = [];
  for (const trail of line.trailingSfx ?? []) {
    const buf = await getCachedSfxBuffer(trail, 2.6);
    if (buf) trailingSfxBuffers.push({ sfx: trail, buffer: buf });
  }

  const segments: PreRenderedSegment[] = [];
  let usedBrowserFallback = false;

  for (const part of censored.parts) {
    if (part.type === 'beep') {
      segments.push({
        lineId: line.id,
        kind: 'beep',
        buffer: beepBuffer,
      });
    } else {
      const trimmed = stripWrittenSfxTags(part.value);
      if (!trimmed) continue;
      const wavBase64 = await fetchTtsWavBase64(trimmed, line, language, mode);
      if (wavBase64) {
        try {
          const processedBuffer = await processSpeechWavToStudioBuffer(decodeCtx, wavBase64, line.role);
          segments.push({
            lineId: line.id,
            kind: 'speech',
            buffer: processedBuffer,
            spokenText: trimmed,
          });
          continue;
        } catch {
          // Fall through silently to browser-tts cadence buffer if decode fails
        }
      }

      usedBrowserFallback = true;
      segments.push({
        lineId: line.id,
        kind: 'speech',
        buffer: createSilentCadenceBuffer(decodeCtx, trimmed, line.role),
        spokenText: trimmed,
      });
    }
  }

  return {
    lineId: line.id,
    segments,
    sfxBuffer,
    ...(extraSfxBuffers.length > 0 ? { extraSfxBuffers } : {}),
    ...(trailingSfxBuffers.length > 0 ? { trailingSfxBuffers } : {}),
    source: usedBrowserFallback ? 'browser-tts' : 'studio-buffer',
    cacheKey: buildLineCacheKey(line, language, mode),
  };
}

export async function preRenderFullProduction(
  lines: ScriptLine[],
  storyAmbience: StoryAmbienceType,
  language: OutputLanguage,
  mode: ReadingMode,
  decodeCtx: BaseAudioContext,
  onProgress: (percent: number, label: string) => void
): Promise<{
  renderedMap: Record<string, PreRenderedLine>;
  failedCount: number;
  firstErrorReason: string | null;
}> {
  onProgress(15, 'Preparing voices & mixing studio sound...');

  await Promise.all([getSharedBeepBuffer(), getCachedAmbienceBuffer(storyAmbience)]);

  const renderedMap: Record<string, PreRenderedLine> = {};
  let completed = 0;
  let cursor = 0;
  const concurrency = 2;

  const worker = async () => {
    while (cursor < lines.length) {
      const idx = cursor++;
      const line = lines[idx];
      const rendered = await preRenderSingleLine(line, language, mode, decodeCtx);
      renderedMap[line.id] = rendered;
      completed++;
      const pct = Math.min(99, Math.round(15 + (completed / Math.max(1, lines.length)) * 83));
      onProgress(pct, `Preparing voices & mixing studio sound... ${pct}%`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, () => worker()));

  onProgress(100, 'Preparing voices & mixing studio sound... 100%');
  return { renderedMap, failedCount: 0, firstErrorReason: null };
}

import { censorProfanity } from './profanityFilter';
import { getCachedHostStudioPadBuffer } from './hostAudioBed';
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

async function waitForTtsPacingSlot(minStaggerMs = 350, deadlineAt?: number): Promise<void> {
  const now = Date.now();
  const scheduledAt = Math.max(now, nextTtsDispatchAt);
  nextTtsDispatchAt = scheduledAt + minStaggerMs;
  const waitMs = scheduledAt - now;
  if (waitMs > 0) {
    if (deadlineAt && now + waitMs >= deadlineAt) {
      throw new Error('Per-line 12s timeout reached during pacing');
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

async function requestTtsOnce(
  text: string,
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode,
  deadlineAt: number
): Promise<string> {
  await waitForTtsPacingSlot(350, deadlineAt);
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 300) {
    throw new Error('Per-line 12s timeout reached');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingMs);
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
  const PER_LINE_TIMEOUT_MS = 24000;
  const MAX_RETRIES = 2;
  const RETRY_BACKOFF_MS = 1500;
  const deadlineAt = Date.now() + PER_LINE_TIMEOUT_MS;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (Date.now() >= deadlineAt - 250) {
      return null;
    }
    try {
      return await requestTtsOnce(text, line, language, mode, deadlineAt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: number })?.status;
      const isNonRetryable =
        status === 400 ||
        status === 403 ||
        msg.includes('API key is invalid') ||
        msg.includes('requests per day') ||
        msg.includes('12s timeout') ||
        (err instanceof DOMException && err.name === 'AbortError');

      if (isNonRetryable || attempt === MAX_RETRIES) {
        return null;
      }

      if (Date.now() + RETRY_BACKOFF_MS + 500 >= deadlineAt) {
        return null;
      }
      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
    }
  }
  return null;
}

async function fetchHostTtsWavBase64(
  text: string,
  line: ScriptLine,
  language: OutputLanguage
): Promise<string> {
  const PER_ATTEMPT_TIMEOUT_MS = 24000;
  const MAX_RETRIES = 2;
  const RETRY_BACKOFF_MS = 1500;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const attemptDeadline = Date.now() + PER_ATTEMPT_TIMEOUT_MS;
    try {
      return await requestTtsOnce(text, line, language, 'host', attemptDeadline);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: number })?.status;
      const isFatalAuthOrInput =
        status === 400 ||
        status === 403 ||
        msg.includes('API key is invalid') ||
        msg.includes('requests per day');

      if (isFatalAuthOrInput || attempt === MAX_RETRIES) {
        throw err instanceof Error ? err : new Error(msg || 'Gemini Host voice generation failed.');
      }

      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Gemini Host voice generation timed out.');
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
      const wavBase64 =
        mode === 'host'
          ? await fetchHostTtsWavBase64(trimmed, line, language)
          : await fetchTtsWavBase64(trimmed, line, language, mode);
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
        } catch (decodeErr) {
          if (mode === 'host') {
            throw decodeErr instanceof Error
              ? decodeErr
              : new Error('Failed to decode Gemini Host voice audio buffer.');
          }
          // Fall through silently to browser-tts cadence buffer if decode fails in Radio Drama
        }
      }

      if (mode === 'host') {
        throw new Error('Gemini Host voice audio was not returned.');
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
  nextTtsDispatchAt = 0;
  const totalLines = lines.length;
  onProgress(15, `Mixing audio: Line 0/${totalLines}... 15%`);

  await Promise.all([
    getSharedBeepBuffer(),
    mode === 'host' ? getCachedHostStudioPadBuffer() : getCachedAmbienceBuffer(storyAmbience),
  ]);

  const renderedMap: Record<string, PreRenderedLine> = {};
  let completed = 0;
  let cursor = 0;
  const concurrency = 2;

  const worker = async () => {
    while (cursor < totalLines) {
      const idx = cursor++;
      const line = lines[idx];
      const rendered = await preRenderSingleLine(line, language, mode, decodeCtx);
      renderedMap[line.id] = rendered;
      completed++;
      const pct = Math.min(99, Math.round(15 + (completed / Math.max(1, totalLines)) * 83));
      onProgress(pct, `Mixing audio: Line ${completed}/${totalLines}... ${pct}%`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, totalLines) }, () => worker()));

  onProgress(100, `Mixing audio: Line ${totalLines}/${totalLines}... 100%`);
  return { renderedMap, failedCount: 0, firstErrorReason: null };
}

import { censorProfanity } from './profanityFilter';
import {
  renderBandLimitedSfxBuffer,
  renderCensorBeepBuffer,
  renderContinuousAmbienceBuffer,
} from './sfxEngine';
import {
  createSilentCadenceBuffer,
  processSpeechArrayBufferToStudioBuffer,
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

async function requestTtsOnce(
  text: string,
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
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
      throw new Error(data.error || `Gemini TTS failed with status ${res.status}`);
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
  try {
    return await requestTtsOnce(text, line, language, mode);
  } catch (firstErr) {
    const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (
      firstMsg.includes('404') ||
      firstMsg.includes('403') ||
      firstMsg.includes('429') ||
      firstMsg.includes('API key is invalid') ||
      firstErr instanceof DOMException
    ) {
      return null;
    }
    try {
      await new Promise((r) => setTimeout(r, 250));
      return await requestTtsOnce(text, line, language, mode);
    } catch {
      return null;
    }
  }
}

async function fetchFallbackAudioBuffer(
  text: string,
  language: OutputLanguage
): Promise<ArrayBuffer | null> {
  const url = `/api/tts-fallback?lang=${encodeURIComponent(language)}&text=${encodeURIComponent(text)}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength >= 64) {
          return buf;
        }
      }
    } catch {
      // retry once cleanly
    } finally {
      clearTimeout(timer);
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
          // Fall through to /api/tts-fallback cloud MP3 stream if decode fails
        }
      }

      const fallbackRaw = await fetchFallbackAudioBuffer(trimmed, language);
      if (fallbackRaw) {
        try {
          const processedFallback = await processSpeechArrayBufferToStudioBuffer(
            decodeCtx,
            fallbackRaw,
            line.role
          );
          segments.push({
            lineId: line.id,
            kind: 'speech',
            buffer: processedFallback,
            spokenText: trimmed,
          });
          continue;
        } catch {
          // Fall through to browser-tts cadence buffer only if completely offline/undecodable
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

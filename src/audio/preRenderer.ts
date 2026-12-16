import { censorProfanity } from './profanityFilter';
import {
  renderBandLimitedSfxBuffer,
  renderCensorBeepBuffer,
  renderContinuousAmbienceBuffer,
} from './sfxEngine';
import { processSpeechWavToStudioBuffer } from './voiceProcessor';
import type {
  OutputLanguage,
  PreRenderedLine,
  PreRenderedSegment,
  ReadingMode,
  ScriptLine,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';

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

async function fetchTtsWavBase64(
  text: string,
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<string> {
  const res = await fetch('/api/tts', {
    method: 'POST',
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
    throw new Error(data.error || 'TTS synthesis failed');
  }
  return data.wavBase64 as string;
}

export async function preRenderSingleLine(
  line: ScriptLine,
  language: OutputLanguage,
  mode: ReadingMode,
  decodeCtx: BaseAudioContext
): Promise<PreRenderedLine> {
  const censored = censorProfanity(line.text);
  const beepBuffer = await getSharedBeepBuffer();
  const segments: PreRenderedSegment[] = [];
  let usedFallback = false;

  for (const part of censored.parts) {
    if (part.type === 'beep') {
      segments.push({
        lineId: line.id,
        kind: 'beep',
        buffer: beepBuffer,
      });
    } else {
      const trimmed = part.value.trim();
      if (!trimmed) continue;
      try {
        const wavBase64 = await fetchTtsWavBase64(trimmed, line, language, mode);
        const processedBuffer = await processSpeechWavToStudioBuffer(decodeCtx, wavBase64);
        segments.push({
          lineId: line.id,
          kind: 'speech',
          buffer: processedBuffer,
        });
      } catch {
        usedFallback = true;
        segments.push({
          lineId: line.id,
          kind: 'speech',
          buffer: null,
          fallbackText: trimmed,
        });
      }
    }
  }

  const sfxBuffer = await getCachedSfxBuffer(line.sfx, 2.6);

  return {
    lineId: line.id,
    segments,
    sfxBuffer,
    source: usedFallback ? 'webspeech-fallback' : 'studio-buffer',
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
): Promise<{ renderedMap: Record<string, PreRenderedLine>; fallbackCount: number }> {
  onProgress(15, 'Preparing voices & mixing studio sound...');

  // Pre-warm beep & story ambience bed in parallel
  await Promise.all([getSharedBeepBuffer(), getCachedAmbienceBuffer(storyAmbience)]);

  const renderedMap: Record<string, PreRenderedLine> = {};
  let completed = 0;
  let fallbackCount = 0;
  let cursor = 0;
  const concurrency = 3;

  const worker = async () => {
    while (cursor < lines.length) {
      const idx = cursor++;
      const line = lines[idx];
      const rendered = await preRenderSingleLine(line, language, mode, decodeCtx);
      if (rendered.source === 'webspeech-fallback') {
        fallbackCount++;
      }
      renderedMap[line.id] = rendered;
      completed++;
      const pct = Math.min(99, Math.round(15 + (completed / Math.max(1, lines.length)) * 83));
      onProgress(pct, `Preparing voices & mixing studio sound... ${pct}%`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, () => worker()));

  onProgress(100, 'Preparing voices & mixing studio sound... 100%');
  return { renderedMap, fallbackCount };
}

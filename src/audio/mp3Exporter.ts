// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import { Mp3Encoder } from '@breezystack/lamejs';
import type {
  AmbienceSelection,
  PreRenderedLine,
  ReadingMode,
  ScriptLine,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';
import {
  AMBIENCE_PAUSE_GAIN,
  AMBIENCE_SPEAKING_GAIN,
  ONE_SHOT_SFX_GAIN,
} from './backgroundAudioEngine';
import {
  getCachedHostStudioPadBuffer,
  HOST_AMBIENCE_PAUSE_GAIN,
  HOST_AMBIENCE_SPEAKING_GAIN,
} from './hostAudioBed';
import { getCachedAmbienceBuffer } from './preRenderer';
import { getSfxGainProfile, STUDIO_SAMPLE_RATE } from './sfxEngine';

/**
 * OfflineAudioContext (44100Hz, Stereo) Master Mixer:
 * - Layer A: Continuous looping story ambience bed with automated voice ducking (0.12 speaking / 0.22 pauses).
 * - Layer B: One-shot action Foley SFX scheduled at exact line cues (gain: 0.35).
 * - Voices + 1000Hz Censor Beeps: Pre-rendered 44.1kHz Stereo buffers (with 350ms end silence padding).
 * Encodes unified normalized master buffer to 192kbps Stereo MP3.
 */
export async function exportDramaToMp3(
  lines: ScriptLine[],
  preRenderedMap: Record<string, PreRenderedLine>,
  options: {
    speed: number;
    sfxVolume: number;
    ambienceSelection: AmbienceSelection;
    storyDefaultAmbience: StoryAmbienceType;
    mode: ReadingMode;
    onProgress: (percent: number, stage: string) => void;
  }
): Promise<Blob> {
  const { speed, sfxVolume, ambienceSelection, storyDefaultAmbience, mode, onProgress } = options;
  onProgress(5, 'Scheduling dual-layer 44.1kHz Stereo mix...');

  const turnGapSec = 0.38 / speed;

  // Resolve Layer A ambience buffer (Radio Drama uses story/manual ambience; Host Auto uses soft clean studio pad)
  let ambienceBuffer: AudioBuffer | null = null;
  if (sfxVolume > 0 && ambienceSelection !== 'off') {
    if (mode === 'host' && ambienceSelection === 'auto') {
      ambienceBuffer = await getCachedHostStudioPadBuffer();
    } else {
      const resolvedAmbience: StoryAmbienceType =
        ambienceSelection === 'auto' ? storyDefaultAmbience || 'dramatic_bg' : ambienceSelection;
      ambienceBuffer = await getCachedAmbienceBuffer(resolvedAmbience);
    }
  }

  interface ScheduledVoice {
    buffer: AudioBuffer;
    startSec: number;
    playbackRate: number;
  }
  interface ScheduledOneShot {
    buffer: AudioBuffer;
    startSec: number;
    sfx: SfxType;
  }
  interface SpeechWindow {
    startSec: number;
    endSec: number;
  }

  const voiceEvents: ScheduledVoice[] = [];
  const oneShotEvents: ScheduledOneShot[] = [];
  const speechWindows: SpeechWindow[] = [];

  let cursorSec = ambienceBuffer ? 0.35 : 0.08;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pre = preRenderedMap[line.id];
    if (!pre) continue;

    const sfxBuf = pre.sfxBuffer;

    if (sfxBuf && line.sfx !== 'none' && line.sfxTiming === 'before' && sfxVolume > 0) {
      oneShotEvents.push({
        buffer: sfxBuf,
        startSec: cursorSec,
        sfx: line.sfx,
      });
      cursorSec += sfxBuf.duration;
    }

    if (sfxVolume > 0) {
      for (const extra of pre.extraSfxBuffers ?? []) {
        oneShotEvents.push({
          buffer: extra.buffer,
          startSec: cursorSec,
          sfx: extra.sfx,
        });
        cursorSec += extra.buffer.duration;
      }
    }

    if (sfxBuf && line.sfx !== 'none' && line.sfxTiming === 'during' && sfxVolume > 0) {
      oneShotEvents.push({
        buffer: sfxBuf,
        startSec: cursorSec,
        sfx: line.sfx,
      });
    }

    const speechStart = cursorSec;
    for (const seg of pre.segments) {
      if (!seg.buffer) continue;
      const rate = seg.kind === 'beep' ? 1.0 : speed;
      voiceEvents.push({
        buffer: seg.buffer,
        startSec: cursorSec,
        playbackRate: rate,
      });
      cursorSec += seg.buffer.duration / rate;
    }
    if (cursorSec > speechStart) {
      speechWindows.push({ startSec: speechStart, endSec: cursorSec });
    }

    if (sfxBuf && line.sfx !== 'none' && line.sfxTiming === 'after' && sfxVolume > 0) {
      oneShotEvents.push({
        buffer: sfxBuf,
        startSec: cursorSec,
        sfx: line.sfx,
      });
      cursorSec += sfxBuf.duration;
    }

    if (sfxVolume > 0) {
      for (const trail of pre.trailingSfxBuffers ?? []) {
        oneShotEvents.push({
          buffer: trail.buffer,
          startSec: cursorSec,
          sfx: trail.sfx,
        });
        cursorSec += trail.buffer.duration;
      }
    }

    if (i < lines.length - 1) {
      cursorSec += turnGapSec;
    }
  }

  if (voiceEvents.length === 0) {
    throw new Error('No pre-rendered studio voices available to export.');
  }

  const totalDurationSec = cursorSec + (ambienceBuffer ? 0.55 : 0.3);
  const totalFrames = Math.ceil(totalDurationSec * STUDIO_SAMPLE_RATE);

  onProgress(18, 'Mixing voices, Layer A ambience & Layer B SFX...');

  const offlineCtx = new OfflineAudioContext(2, totalFrames, STUDIO_SAMPLE_RATE);

  // Layer A: Continuous Story Ambience with dynamic ducking (0.12 speaking / 0.22 pauses)
  if (ambienceBuffer && sfxVolume > 0) {
    const ambSrc = offlineCtx.createBufferSource();
    ambSrc.buffer = ambienceBuffer;
    ambSrc.loop = true;

    const ambGain = offlineCtx.createGain();
    const pauseLevel = (mode === 'host' ? HOST_AMBIENCE_PAUSE_GAIN : AMBIENCE_PAUSE_GAIN) * sfxVolume;
    const speakLevel = (mode === 'host' ? HOST_AMBIENCE_SPEAKING_GAIN : AMBIENCE_SPEAKING_GAIN) * sfxVolume;

    ambGain.gain.setValueAtTime(0.0001, 0);
    ambGain.gain.linearRampToValueAtTime(pauseLevel, 0.3);

    for (const win of speechWindows) {
      const rampStart = Math.max(0.3, win.startSec - 0.15);
      const releaseStart = Math.max(win.startSec + 0.12, win.endSec - 0.32);
      ambGain.gain.setValueAtTime(pauseLevel, rampStart);
      ambGain.gain.linearRampToValueAtTime(speakLevel, win.startSec + 0.12);
      ambGain.gain.setValueAtTime(speakLevel, releaseStart);
      ambGain.gain.linearRampToValueAtTime(pauseLevel, Math.min(totalDurationSec - 0.3, win.endSec + 0.08));
    }

    ambGain.gain.setValueAtTime(pauseLevel, Math.max(0.35, totalDurationSec - 0.45));
    ambGain.gain.linearRampToValueAtTime(0.0001, totalDurationSec - 0.02);

    ambSrc.connect(ambGain);
    ambGain.connect(offlineCtx.destination);
    ambSrc.start(0);
    ambSrc.stop(totalDurationSec);
  }

  // Layer B: One-Shot Action SFX cues (gain: 0.42 for door, 0.35 for others * sfxVolume)
  for (const ev of oneShotEvents) {
    const src = offlineCtx.createBufferSource();
    src.buffer = ev.buffer;
    const g = offlineCtx.createGain();
    const cueGain = (getSfxGainProfile(ev.sfx).baseGain || ONE_SHOT_SFX_GAIN) * sfxVolume;
    g.gain.setValueAtTime(cueGain, ev.startSec);
    src.connect(g);
    g.connect(offlineCtx.destination);
    src.start(ev.startSec);
  }

  // Voices & 1000Hz Censor Beeps
  for (const ev of voiceEvents) {
    const src = offlineCtx.createBufferSource();
    src.buffer = ev.buffer;
    src.playbackRate.setValueAtTime(ev.playbackRate, ev.startSec);
    src.connect(offlineCtx.destination);
    src.start(ev.startSec);
  }

  const masterBuffer = await offlineCtx.startRendering();

  onProgress(42, 'Normalizing & encoding 192kbps Stereo MP3...');

  const leftFloat = masterBuffer.getChannelData(0);
  const rightFloat = masterBuffer.numberOfChannels > 1 ? masterBuffer.getChannelData(1) : leftFloat;

  let maxPeak = 0;
  for (let i = 0; i < leftFloat.length; i++) {
    const aL = Math.abs(leftFloat[i]);
    const aR = Math.abs(rightFloat[i]);
    if (aL > maxPeak) maxPeak = aL;
    if (aR > maxPeak) maxPeak = aR;
  }

  const normGain = maxPeak > 0.01 ? Math.min(1.5, 0.89125 / maxPeak) : 1.0;

  const leftPcm = new Int16Array(leftFloat.length);
  const rightPcm = new Int16Array(rightFloat.length);

  for (let i = 0; i < leftFloat.length; i++) {
    const l = Math.max(-0.98, Math.min(0.98, Math.tanh(leftFloat[i] * normGain)));
    const r = Math.max(-0.98, Math.min(0.98, Math.tanh(rightFloat[i] * normGain)));
    leftPcm[i] = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
    rightPcm[i] = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
  }

  const encoder = new Mp3Encoder(2, STUDIO_SAMPLE_RATE, 192);
  const blockSize = 1152 * 12;
  const mp3Chunks: Uint8Array[] = [];

  for (let offset = 0; offset < leftPcm.length; offset += blockSize) {
    const end = Math.min(offset + blockSize, leftPcm.length);
    const lSlice = leftPcm.subarray(offset, end);
    const rSlice = rightPcm.subarray(offset, end);
    const encoded = encoder.encodeBuffer(lSlice, rSlice);
    if (encoded.length > 0) {
      mp3Chunks.push(new Uint8Array(encoded));
    }

    const pct = Math.round(45 + (end / leftPcm.length) * 52);
    onProgress(pct, 'Encoding 192kbps Stereo MP3...');
    await new Promise((r) => setTimeout(r, 0));
  }

  const tail = encoder.flush();
  if (tail.length > 0) {
    mp3Chunks.push(new Uint8Array(tail));
  }

  onProgress(100, 'MP3 ready!');
  const blobParts: BlobPart[] = mp3Chunks.map((c) => new Uint8Array(c));
  return new Blob(blobParts, { type: 'audio/mpeg' });
}

// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import type { CharacterRole } from '../types/studio';
import { STUDIO_SAMPLE_RATE } from './sfxEngine';

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  const binaryString = atob(clean);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

interface RoleVoiceDspProfile {
  playbackRate: number;
  detuneCents: number;
  highpassHz: number;
  lowpassHz: number;
  warmthFreqHz: number;
  warmthGainDb: number;
  presenceFreqHz: number;
  presenceGainDb: number;
}

function getRoleVoiceDsp(role: CharacterRole): RoleVoiceDspProfile {
  switch (role) {
    case 'kid':
      return {
        playbackRate: 1.04,
        detuneCents: 140, // +8.4% bright youthful pitch lift
        highpassHz: 130,
        lowpassHz: 14000,
        warmthFreqHz: 520,
        warmthGainDb: 0.5,
        presenceFreqHz: 3800,
        presenceGainDb: 2.5,
      };
    case 'young_male':
      return {
        playbackRate: 1.02,
        detuneCents: 0,
        highpassHz: 85,
        lowpassHz: 13500,
        warmthFreqHz: 220,
        warmthGainDb: 1.5,
        presenceFreqHz: 3000,
        presenceGainDb: 2.0,
      };
    case 'young_female':
      return {
        playbackRate: 1.0,
        detuneCents: 75, // +4.4% gentle warm feminine lift
        highpassHz: 115,
        lowpassHz: 13800,
        warmthFreqHz: 360,
        warmthGainDb: 1.0,
        presenceFreqHz: 2800,
        presenceGainDb: 2.2,
      };
    case 'elderly':
      return {
        playbackRate: 0.93, // Measured wise elderly man pace
        detuneCents: -145, // -8% deeper mature vocal weight
        highpassHz: 72,
        lowpassHz: 9500,
        warmthFreqHz: 165,
        warmthGainDb: 3.0,
        presenceFreqHz: 2400,
        presenceGainDb: 1.4,
      };
    case 'elderly_female':
      return {
        playbackRate: 0.93, // Measured wise elderly woman pace
        detuneCents: -100, // -5.6% deeper mature timbre
        highpassHz: 92,
        lowpassHz: 10500,
        warmthFreqHz: 230,
        warmthGainDb: 2.4,
        presenceFreqHz: 2600,
        presenceGainDb: 1.8,
      };
    case 'villain':
      return {
        playbackRate: 0.97,
        detuneCents: -95,
        highpassHz: 75,
        lowpassHz: 12000,
        warmthFreqHz: 185,
        warmthGainDb: 2.5,
        presenceFreqHz: 2200,
        presenceGainDb: 2.2,
      };
    case 'narrator':
    default:
      return {
        playbackRate: 1.0,
        detuneCents: 0,
        highpassHz: 85,
        lowpassHz: 13500,
        warmthFreqHz: 250,
        warmthGainDb: 0.5,
        presenceFreqHz: 3000,
        presenceGainDb: 2.0,
      };
  }
}

/**
 * Creates a clean 44.1kHz Stereo timing buffer (including 350ms end silence padding)
 * for seamless browser speechSynthesis fallback playback and MP3 export timing.
 */
export function createSilentCadenceBuffer(
  decodeCtx: BaseAudioContext,
  text: string,
  role: CharacterRole = 'narrator'
): AudioBuffer {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const charEstimate = text.trim().length / 11;
  const baseSec = Math.max(1.1, Math.max(words * 0.42, charEstimate * 0.95));
  const rateAdjust = role === 'elderly' || role === 'elderly_female' ? 1.12 : role === 'kid' ? 0.94 : 1.0;
  const totalSec = baseSec * rateAdjust + 0.35;
  const frames = Math.max(1, Math.ceil(totalSec * STUDIO_SAMPLE_RATE));
  return decodeCtx.createBuffer(2, frames, STUDIO_SAMPLE_RATE);
}

/**
 * Decodes a raw WAV/MP3 ArrayBuffer, applies role-specific vocal persona DSP (rate/detune/EQ),
 * resamples cleanly to 44100Hz Stereo via OfflineAudioContext, peak-normalizes speech to -1dB (0.891),
 * and pads 350ms of pure silence at the end so words never clip.
 */
export async function processSpeechArrayBufferToStudioBuffer(
  decodeCtx: BaseAudioContext,
  rawArrayBuffer: ArrayBuffer,
  role: CharacterRole = 'narrator'
): Promise<AudioBuffer> {
  const decoded = await decodeCtx.decodeAudioData(rawArrayBuffer.slice(0));

  const dsp = getRoleVoiceDsp(role);
  const effectiveSpeed = dsp.playbackRate * Math.pow(2, dsp.detuneCents / 1200);
  const speechFrames = Math.max(
    1,
    Math.ceil((decoded.duration / effectiveSpeed) * STUDIO_SAMPLE_RATE)
  );
  const tailSilenceFrames = Math.floor(0.35 * STUDIO_SAMPLE_RATE); // 350ms clean silence padding
  const offline = new OfflineAudioContext(2, speechFrames, STUDIO_SAMPLE_RATE);

  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.playbackRate.setValueAtTime(dsp.playbackRate, 0);
  src.detune.setValueAtTime(dsp.detuneCents, 0);

  // 1. High-Pass Filter to strip DC rumble & shape vocal weight
  const highpass = offline.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.setValueAtTime(dsp.highpassHz, 0);
  highpass.Q.setValueAtTime(0.707, 0);

  // 2. Role Chest/Warmth Body EQ
  const warmthEq = offline.createBiquadFilter();
  warmthEq.type = 'peaking';
  warmthEq.frequency.setValueAtTime(dsp.warmthFreqHz, 0);
  warmthEq.Q.setValueAtTime(1.1, 0);
  warmthEq.gain.setValueAtTime(dsp.warmthGainDb, 0);

  // 3. Vocal Presence EQ for crisp human articulation
  const presenceEq = offline.createBiquadFilter();
  presenceEq.type = 'peaking';
  presenceEq.frequency.setValueAtTime(dsp.presenceFreqHz, 0);
  presenceEq.Q.setValueAtTime(1.0, 0);
  presenceEq.gain.setValueAtTime(dsp.presenceGainDb, 0);

  // 4. Gentle Anti-Hiss Low-Pass
  const antiHiss = offline.createBiquadFilter();
  antiHiss.type = 'lowpass';
  antiHiss.frequency.setValueAtTime(dsp.lowpassHz, 0);
  antiHiss.Q.setValueAtTime(0.707, 0);

  src.connect(highpass);
  highpass.connect(warmthEq);
  warmthEq.connect(presenceEq);
  presenceEq.connect(antiHiss);
  antiHiss.connect(offline.destination);

  src.start(0);
  const rendered = await offline.startRendering();

  // 5. Peak-normalize speech to -1dB (0.89125) and pad 350ms clean silence at end so words never clip
  const padded = decodeCtx.createBuffer(
    2,
    speechFrames + tailSilenceFrames,
    STUDIO_SAMPLE_RATE
  );

  const targetPeak = 0.89125;
  let maxPeak = 0;
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }

  const gain = maxPeak > 0.005 ? Math.min(3.5, targetPeak / maxPeak) : 1.0;
  const fadeInSamples = Math.min(Math.floor(0.004 * STUDIO_SAMPLE_RATE), Math.floor(rendered.length / 6));
  const fadeOutSamples = Math.min(Math.floor(0.008 * STUDIO_SAMPLE_RATE), Math.floor(rendered.length / 6));

  for (let ch = 0; ch < 2; ch++) {
    const srcData = rendered.getChannelData(Math.min(ch, rendered.numberOfChannels - 1));
    const dstData = padded.getChannelData(ch);
    for (let i = 0; i < srcData.length; i++) {
      let sample = srcData[i] * gain;
      if (i < fadeInSamples) {
        sample *= i / fadeInSamples;
      } else if (i > srcData.length - fadeOutSamples) {
        sample *= (srcData.length - 1 - i) / fadeOutSamples;
      }
      dstData[i] = Math.max(-0.98, Math.min(0.98, sample));
    }
    // Remaining tailSilenceFrames in dstData stay zeroed (350ms pure silence)
  }

  return padded;
}

export async function processSpeechWavToStudioBuffer(
  decodeCtx: BaseAudioContext,
  wavBase64: string,
  role: CharacterRole = 'narrator'
): Promise<AudioBuffer> {
  const rawArrayBuffer = base64ToArrayBuffer(wavBase64);
  return processSpeechArrayBufferToStudioBuffer(decodeCtx, rawArrayBuffer, role);
}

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

/**
 * Decodes a base64 WAV, resamples cleanly to 44100Hz Stereo via OfflineAudioContext,
 * applies an 85Hz High-Pass Filter + +2dB @ 3kHz Vocal Presence EQ + 13.5kHz Anti-Hiss Low-Pass,
 * and peak-normalizes to -1dB (0.891) for crystal-clear noise-free voice playback.
 */
export async function processSpeechWavToStudioBuffer(
  decodeCtx: BaseAudioContext,
  wavBase64: string
): Promise<AudioBuffer> {
  const rawArrayBuffer = base64ToArrayBuffer(wavBase64);
  const decoded = await decodeCtx.decodeAudioData(rawArrayBuffer.slice(0));

  const targetFrames = Math.max(1, Math.ceil(decoded.duration * STUDIO_SAMPLE_RATE));
  const offline = new OfflineAudioContext(2, targetFrames, STUDIO_SAMPLE_RATE);

  const src = offline.createBufferSource();
  src.buffer = decoded;

  // 1. High-Pass Filter at 85Hz to strip sub-bass mud and DC rumble
  const highpass = offline.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.setValueAtTime(85, 0);
  highpass.Q.setValueAtTime(0.707, 0);

  // 2. Vocal Presence EQ (+2dB at 3kHz) for crisp human articulation
  const presenceEq = offline.createBiquadFilter();
  presenceEq.type = 'peaking';
  presenceEq.frequency.setValueAtTime(3000, 0);
  presenceEq.Q.setValueAtTime(1.0, 0);
  presenceEq.gain.setValueAtTime(2.0, 0);

  // 3. Gentle Anti-Hiss Low-Pass at 13.5kHz
  const antiHiss = offline.createBiquadFilter();
  antiHiss.type = 'lowpass';
  antiHiss.frequency.setValueAtTime(13500, 0);
  antiHiss.Q.setValueAtTime(0.707, 0);

  src.connect(highpass);
  highpass.connect(presenceEq);
  presenceEq.connect(antiHiss);
  antiHiss.connect(offline.destination);

  src.start(0);
  const rendered = await offline.startRendering();

  // 4. Peak-normalize to -1dB (0.89125) and apply 5ms click-free edge micro-fades
  const targetPeak = 0.89125;
  let maxPeak = 0;
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const abs = Math.abs(data[i]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }

  if (maxPeak > 0.005) {
    const gain = Math.min(3.5, targetPeak / maxPeak);
    const fadeSamples = Math.min(Math.floor(0.005 * STUDIO_SAMPLE_RATE), Math.floor(rendered.length / 4));
    for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
      const data = rendered.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        let sample = data[i] * gain;
        if (i < fadeSamples) {
          sample *= i / fadeSamples;
        } else if (i > data.length - fadeSamples) {
          sample *= (data.length - 1 - i) / fadeSamples;
        }
        data[i] = Math.max(-0.98, Math.min(0.98, sample));
      }
    }
  }

  return rendered;
}

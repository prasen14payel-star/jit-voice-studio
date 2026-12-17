import { STUDIO_SAMPLE_RATE } from './sfxEngine';

export const HOST_AMBIENCE_PAUSE_GAIN = 0.16;
export const HOST_AMBIENCE_SPEAKING_GAIN = 0.09;

let hostStudioPadPromise: Promise<AudioBuffer> | null = null;

/**
 * Generates a soft, warm, non-intrusive 8-second loopable 44.1kHz Stereo studio pad
 * tailored specifically for Host Mode narration ("Auto (Clean Host)").
 */
export async function renderHostStudioPadBuffer(): Promise<AudioBuffer> {
  const dur = 8.0;
  const length = Math.floor(dur * STUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, STUDIO_SAMPLE_RATE);

  const masterFilter = ctx.createBiquadFilter();
  masterFilter.type = 'lowpass';
  masterFilter.frequency.setValueAtTime(540, 0);
  masterFilter.Q.setValueAtTime(0.6, 0);

  // Subtle breathing LFO on filter cutoff so the warm pad feels alive and organic
  const filterLfo = ctx.createOscillator();
  filterLfo.type = 'sine';
  filterLfo.frequency.setValueAtTime(0.25, 0); // 2 cycles per 8s loop for seamless wrap
  const filterLfoGain = ctx.createGain();
  filterLfoGain.gain.setValueAtTime(110, 0);
  filterLfo.connect(filterLfoGain);
  filterLfoGain.connect(masterFilter.frequency);
  filterLfo.start(0);

  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.001, 0);
  masterGain.gain.linearRampToValueAtTime(0.9, 0.25);
  masterGain.gain.setValueAtTime(0.9, dur - 0.25);
  masterGain.gain.linearRampToValueAtTime(0.001, dur);

  masterFilter.connect(masterGain);
  masterGain.connect(ctx.destination);

  // Warm Cmaj9 / A-minor open ambient chord voices (exact loop harmonics)
  const voices: Array<{ freq: number; type: OscillatorType; gain: number; pan: number }> = [
    { freq: 110.0, type: 'sine', gain: 0.44, pan: 0 },
    { freq: 164.81, type: 'sine', gain: 0.22, pan: -0.22 },
    { freq: 220.0, type: 'triangle', gain: 0.14, pan: 0.22 },
    { freq: 246.94, type: 'sine', gain: 0.11, pan: -0.15 },
    { freq: 329.63, type: 'sine', gain: 0.09, pan: 0.15 },
  ];

  for (const v of voices) {
    const osc = ctx.createOscillator();
    osc.type = v.type;
    osc.frequency.setValueAtTime(v.freq, 0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(v.gain, 0);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(v.pan, 0);

    osc.connect(g);
    g.connect(panner);
    panner.connect(masterFilter);
    osc.start(0);
  }

  const rendered = await ctx.startRendering();

  // Peak-normalize gently to 0.62 so host ambience never clips or overpowers narration
  let maxPeak = 0;
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxPeak) maxPeak = a;
    }
  }
  if (maxPeak > 0.001) {
    const norm = Math.min(8, 0.62 / maxPeak);
    for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
      const data = rendered.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        data[i] *= norm;
      }
    }
  }

  return rendered;
}

export function getCachedHostStudioPadBuffer(): Promise<AudioBuffer> {
  if (!hostStudioPadPromise) {
    hostStudioPadPromise = renderHostStudioPadBuffer();
  }
  return hostStudioPadPromise;
}

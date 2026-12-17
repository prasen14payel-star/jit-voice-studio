// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import type { SfxType, StoryAmbienceType } from '../types/studio';

export const STUDIO_SAMPLE_RATE = 44100;

function normalizeAudioBuffer(buffer: AudioBuffer, targetPeak: number, maxGain = 12): AudioBuffer {
  let maxPeak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxPeak) maxPeak = a;
    }
  }
  if (maxPeak < 0.0005) return buffer;
  const gain = Math.min(maxGain, targetPeak / maxPeak);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.max(-0.95, Math.min(0.95, data[i] * gain));
    }
  }
  return buffer;
}

export function getSfxGainProfile(sfx: SfxType): { baseGain: number; duckedGain: number } {
  switch (sfx) {
    // Written [SFX: ...] & Drama Action Foley cues (gain: 0.45 / 0.42)
    case 'night_wind':
    case 'horror_scream':
    case 'glass_shatter':
    case 'ghost_laugh':
      return { baseGain: 0.45, duckedGain: 0.32 };
    case 'door':
      return { baseGain: 0.42, duckedGain: 0.30 };
    case 'thunder':
    case 'footsteps':
    case 'laugh_sfx':
    case 'cry_sfx':
    case 'water_splash':
      return { baseGain: 0.38, duckedGain: 0.28 };
    // Ambience / legacy weather cues
    case 'rain':
    case 'water':
      return { baseGain: 0.32, duckedGain: 0.16 };
    case 'storm':
      return { baseGain: 0.36, duckedGain: 0.16 };
    case 'night':
    case 'dramatic_bg':
      return { baseGain: 0.28, duckedGain: 0.16 };
    case 'none':
    default:
      return { baseGain: 0, duckedGain: 0 };
  }
}

function createRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createPinkBrownNoiseBuffer(
  ctx: BaseAudioContext,
  durationSec: number,
  brownWeight: number,
  seed: number,
  seamlessLoop = false
): AudioBuffer {
  const length = Math.max(1, Math.floor(durationSec * ctx.sampleRate));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const rand = createRng(seed);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, brown = 0;
    for (let i = 0; i < length; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      const pink = (b0 + b1 + b2 + b3 + white * 0.5362) * 0.08;
      brown = (brown + white * 0.02) / 1.02;
      data[i] = Math.max(-0.95, Math.min(0.95, pink * (1 - brownWeight) + brown * 2.2 * brownWeight));
    }

    // Crossfade last 250ms with first 250ms for click-free seamless looping
    if (seamlessLoop && length > ctx.sampleRate * 0.6) {
      const fadeLen = Math.floor(ctx.sampleRate * 0.25);
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        const tailIdx = length - fadeLen + i;
        const blended = data[tailIdx] * (1 - t) + data[i] * t;
        data[i] = blended;
      }
    }
  }
  return buffer;
}

/**
 * Generates a band-limited 1000Hz sine-wave censor BEEP (450ms total, 150ms fade-in/fade-out, zero click).
 */
export async function renderCensorBeepBuffer(): Promise<AudioBuffer> {
  const duration = 0.45;
  const length = Math.floor(duration * STUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, STUDIO_SAMPLE_RATE);

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1000, 0);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(3500, 0);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, 0);
  gain.gain.linearRampToValueAtTime(0.42, 0.15);
  gain.gain.setValueAtTime(0.42, 0.30);
  gain.gain.linearRampToValueAtTime(0.0001, duration);

  osc.connect(lp);
  lp.connect(gain);
  gain.connect(ctx.destination);

  osc.start(0);
  osc.stop(duration);
  return ctx.startRendering();
}

/**
 * Renders Layer A: Seamless looping Continuous Story Ambience Bed (6 seconds, 44.1kHz Stereo).
 */
export async function renderContinuousAmbienceBuffer(
  ambience: StoryAmbienceType
): Promise<AudioBuffer> {
  const dur = 6.0;
  const length = Math.floor(dur * STUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, STUDIO_SAMPLE_RATE);

  const masterLowpass = ctx.createBiquadFilter();
  masterLowpass.type = 'lowpass';
  masterLowpass.frequency.setValueAtTime(4000, 0);
  masterLowpass.Q.setValueAtTime(0.7, 0);
  masterLowpass.connect(ctx.destination);

  if (ambience === 'rain' || ambience === 'storm') {
    const noiseBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.48, ambience === 'storm' ? 911 : 404, true);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;

    const bodyBp = ctx.createBiquadFilter();
    bodyBp.type = 'bandpass';
    bodyBp.frequency.setValueAtTime(880, 0);
    bodyBp.Q.setValueAtTime(0.55, 0);

    const rainLp = ctx.createBiquadFilter();
    rainLp.type = 'lowpass';
    rainLp.frequency.setValueAtTime(2700, 0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9, 0);
    src.connect(bodyBp);
    bodyBp.connect(rainLp);
    rainLp.connect(g);
    g.connect(masterLowpass);
    src.start(0);

    if (ambience === 'storm') {
      const thunderBed = createPinkBrownNoiseBuffer(ctx, dur, 0.92, 777, true);
      const tSrc = ctx.createBufferSource();
      tSrc.buffer = thunderBed;
      const tLp = ctx.createBiquadFilter();
      tLp.type = 'lowpass';
      tLp.frequency.setValueAtTime(125, 0);
      const tGain = ctx.createGain();
      tGain.gain.setValueAtTime(0.65, 0);
      tGain.gain.linearRampToValueAtTime(1.15, 1.5);
      tGain.gain.linearRampToValueAtTime(0.5, 3.4);
      tGain.gain.linearRampToValueAtTime(0.95, 4.8);
      tGain.gain.linearRampToValueAtTime(0.65, dur);
      tSrc.connect(tLp);
      tLp.connect(tGain);
      tGain.connect(masterLowpass);
      tSrc.start(0);
    }
  } else if (ambience === 'water') {
    const noiseBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.55, 512, true);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const rippleBp = ctx.createBiquadFilter();
    rippleBp.type = 'bandpass';
    rippleBp.frequency.setValueAtTime(480, 0);
    rippleBp.Q.setValueAtTime(1.1, 0);
    const lfo = ctx.createOscillator();
    lfo.frequency.setValueAtTime(0.5, 0); // 3 cycles in 6s for seamless loop
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.setValueAtTime(180, 0);
    lfo.connect(lfoDepth);
    lfoDepth.connect(rippleBp.frequency);
    src.connect(rippleBp);
    rippleBp.connect(masterLowpass);
    lfo.start(0);
    src.start(0);
  } else if (ambience === 'wind') {
    const noiseBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.78, 333, true);
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const windBp = ctx.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.frequency.setValueAtTime(340, 0);
    windBp.Q.setValueAtTime(1.6, 0);
    const lfo = ctx.createOscillator();
    lfo.frequency.setValueAtTime(0.3333, 0); // 2 cycles in 6s
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(140, 0);
    lfo.connect(depth);
    depth.connect(windBp.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1.1, 0);
    src.connect(windBp);
    windBp.connect(g);
    g.connect(masterLowpass);
    lfo.start(0);
    src.start(0);
  } else if (ambience === 'night') {
    // Eerie night wind + clear rhythmic crickets
    const breezeBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.72, 606, true);
    const bSrc = ctx.createBufferSource();
    bSrc.buffer = breezeBuf;
    const bBp = ctx.createBiquadFilter();
    bBp.type = 'bandpass';
    bBp.frequency.setValueAtTime(320, 0);
    bBp.Q.setValueAtTime(1.4, 0);
    const windLfo = ctx.createOscillator();
    windLfo.frequency.setValueAtTime(0.3333, 0);
    const windDepth = ctx.createGain();
    windDepth.gain.setValueAtTime(110, 0);
    windLfo.connect(windDepth);
    windDepth.connect(bBp.frequency);
    const bGain = ctx.createGain();
    bGain.gain.setValueAtTime(1.3, 0);
    bSrc.connect(bBp);
    bBp.connect(bGain);
    bGain.connect(masterLowpass);
    windLfo.start(0);
    bSrc.start(0);

    const cricketOsc = ctx.createOscillator();
    cricketOsc.type = 'sine';
    cricketOsc.frequency.setValueAtTime(3350, 0);
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0, 0);
    for (let t = 0.15; t < dur - 0.35; t += 0.95) {
      cGain.gain.setValueAtTime(0.001, t);
      cGain.gain.linearRampToValueAtTime(0.14, t + 0.04);
      cGain.gain.linearRampToValueAtTime(0.001, t + 0.10);
      cGain.gain.linearRampToValueAtTime(0.13, t + 0.15);
      cGain.gain.linearRampToValueAtTime(0.001, t + 0.23);
    }
    cricketOsc.connect(cGain);
    cGain.connect(masterLowpass);
    cricketOsc.start(0);
  } else {
    // 'dramatic_bg': Rich suspense cinematic drone + gentle breathing wind texture
    const padLp = ctx.createBiquadFilter();
    padLp.type = 'lowpass';
    padLp.frequency.setValueAtTime(620, 0);
    padLp.connect(masterLowpass);

    [98.0, 146.83, 196.0].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(f, 0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(idx === 0 ? 0.52 : 0.24, 0);
      osc.connect(g);
      g.connect(padLp);
      osc.start(0);
    });

    const breathNoise = createPinkBrownNoiseBuffer(ctx, dur, 0.75, 444, true);
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = breathNoise;
    const nLp = ctx.createBiquadFilter();
    nLp.type = 'lowpass';
    nLp.frequency.setValueAtTime(420, 0);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.65, 0);
    nSrc.connect(nLp);
    nLp.connect(nGain);
    nGain.connect(masterLowpass);
    nSrc.start(0);
  }

  const rendered = await ctx.startRendering();
  return normalizeAudioBuffer(rendered, 0.68, 12);
}

/**
 * Renders Layer B: Band-Limited One-Shot Action Foley SFX (44.1kHz Stereo).
 */
export async function renderBandLimitedSfxBuffer(
  sfx: SfxType,
  durationSec = 2.4
): Promise<AudioBuffer | null> {
  if (sfx === 'none') return null;

  if (sfx === 'storm' || sfx === 'water' || sfx === 'night' || sfx === 'dramatic_bg') {
    return renderContinuousAmbienceBuffer(sfx);
  }

  const dur =
    sfx === 'door'
      ? 1.32
      : sfx === 'night_wind'
        ? 2.4
        : sfx === 'horror_scream'
          ? 2.2
          : sfx === 'glass_shatter'
            ? 1.85
            : sfx === 'ghost_laugh'
              ? 2.35
              : sfx === 'footsteps'
                ? 2.0
                : sfx === 'thunder'
                  ? 2.8
                  : sfx === 'rain'
                    ? 2.4
                    : 1.9;
  const length = Math.floor(dur * STUDIO_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, STUDIO_SAMPLE_RATE);

  const masterLowpass = ctx.createBiquadFilter();
  masterLowpass.type = 'lowpass';
  const masterCutoff =
    sfx === 'night_wind' || sfx === 'glass_shatter' || sfx === 'horror_scream' ? 11500 : 4200;
  masterLowpass.frequency.setValueAtTime(masterCutoff, 0);
  masterLowpass.Q.setValueAtTime(0.7, 0);

  const masterEnv = ctx.createGain();
  masterEnv.gain.setValueAtTime(0.0001, 0);
  masterEnv.gain.linearRampToValueAtTime(1.0, 0.04);
  masterEnv.gain.setValueAtTime(1.0, dur - 0.18);
  masterEnv.gain.linearRampToValueAtTime(0.0001, dur);

  masterLowpass.connect(masterEnv);
  masterEnv.connect(ctx.destination);

  if (sfx === 'thunder') {
    const thunderBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.88, 707);
    const tSrc = ctx.createBufferSource();
    tSrc.buffer = thunderBuf;

    const tHp = ctx.createBiquadFilter();
    tHp.type = 'highpass';
    tHp.frequency.setValueAtTime(52, 0);

    const tLp = ctx.createBiquadFilter();
    tLp.type = 'lowpass';
    tLp.frequency.setValueAtTime(220, 0);
    tLp.frequency.exponentialRampToValueAtTime(95, 1.4);

    const tGain = ctx.createGain();
    tGain.gain.setValueAtTime(0.01, 0);
    tGain.gain.linearRampToValueAtTime(1.4, 0.12);
    tGain.gain.linearRampToValueAtTime(0.7, 0.55);
    tGain.gain.linearRampToValueAtTime(1.15, 0.85);
    tGain.gain.exponentialRampToValueAtTime(0.01, dur - 0.05);

    tSrc.connect(tHp);
    tHp.connect(tLp);
    tLp.connect(tGain);
    tGain.connect(masterLowpass);
    tSrc.start(0);
  } else if (sfx === 'door') {
    // Stage 1 (0.0s - 0.12s): Crisp metallic latch/handle click (Bandpass 2200Hz transient burst)
    const clickBuf = createPinkBrownNoiseBuffer(ctx, 0.12, 0.2, 101);
    const clickSrc = ctx.createBufferSource();
    clickSrc.buffer = clickBuf;
    const clickBp = ctx.createBiquadFilter();
    clickBp.type = 'bandpass';
    clickBp.frequency.setValueAtTime(2200, 0);
    clickBp.Q.setValueAtTime(3.2, 0);
    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.001, 0);
    clickGain.gain.linearRampToValueAtTime(1.15, 0.015);
    clickGain.gain.exponentialRampToValueAtTime(0.001, 0.115);
    clickSrc.connect(clickBp);
    clickBp.connect(clickGain);
    clickGain.connect(masterLowpass);
    clickSrc.start(0);

    const latchPing = ctx.createOscillator();
    latchPing.type = 'triangle';
    latchPing.frequency.setValueAtTime(2200, 0.01);
    latchPing.frequency.exponentialRampToValueAtTime(1450, 0.075);
    const latchPingGain = ctx.createGain();
    latchPingGain.gain.setValueAtTime(0.45, 0.01);
    latchPingGain.gain.exponentialRampToValueAtTime(0.001, 0.085);
    latchPing.connect(latchPingGain);
    latchPingGain.connect(masterLowpass);
    latchPing.start(0.01);
    latchPing.stop(0.09);

    // Stage 2 (0.12s - 0.95s): Slow wooden hinge creak (280Hz -> 540Hz -> 410Hz) + 28Hz LFO friction jitter + Bandpass (Q: 8, 900Hz)
    const creakSaw = ctx.createOscillator();
    creakSaw.type = 'sawtooth';
    creakSaw.frequency.setValueAtTime(280, 0.12);
    creakSaw.frequency.linearRampToValueAtTime(540, 0.54);
    creakSaw.frequency.linearRampToValueAtTime(410, 0.95);

    const creakTri = ctx.createOscillator();
    creakTri.type = 'triangle';
    creakTri.frequency.setValueAtTime(280, 0.12);
    creakTri.frequency.linearRampToValueAtTime(540, 0.54);
    creakTri.frequency.linearRampToValueAtTime(410, 0.95);

    const jitterLfo = ctx.createOscillator();
    jitterLfo.type = 'sine';
    jitterLfo.frequency.setValueAtTime(28, 0.12);
    const jitterDepth = ctx.createGain();
    jitterDepth.gain.setValueAtTime(26, 0.12);
    jitterLfo.connect(jitterDepth);
    jitterDepth.connect(creakSaw.frequency);
    jitterDepth.connect(creakTri.frequency);

    const creakNoise = createPinkBrownNoiseBuffer(ctx, 0.85, 0.45, 202);
    const creakNoiseSrc = ctx.createBufferSource();
    creakNoiseSrc.buffer = creakNoise;
    const creakNoiseGain = ctx.createGain();
    creakNoiseGain.gain.setValueAtTime(0.35, 0.12);

    const creakBp = ctx.createBiquadFilter();
    creakBp.type = 'bandpass';
    creakBp.frequency.setValueAtTime(900, 0.12);
    creakBp.Q.setValueAtTime(8, 0.12);

    const creakGain = ctx.createGain();
    creakGain.gain.setValueAtTime(0.001, 0.12);
    creakGain.gain.linearRampToValueAtTime(0.95, 0.24);
    creakGain.gain.linearRampToValueAtTime(0.75, 0.58);
    creakGain.gain.linearRampToValueAtTime(0.55, 0.84);
    creakGain.gain.exponentialRampToValueAtTime(0.001, 0.95);

    const sawMix = ctx.createGain();
    sawMix.gain.setValueAtTime(0.65, 0.12);
    const triMix = ctx.createGain();
    triMix.gain.setValueAtTime(0.45, 0.12);

    creakSaw.connect(sawMix);
    creakTri.connect(triMix);
    sawMix.connect(creakBp);
    triMix.connect(creakBp);
    creakNoiseSrc.connect(creakNoiseGain);
    creakNoiseGain.connect(creakBp);
    creakBp.connect(creakGain);
    creakGain.connect(masterLowpass);

    jitterLfo.start(0.12);
    jitterLfo.stop(0.96);
    creakSaw.start(0.12);
    creakSaw.stop(0.96);
    creakTri.start(0.12);
    creakTri.stop(0.96);
    creakNoiseSrc.start(0.12);

    // Stage 3 (0.95s - 1.15s): Soft low-end wooden frame thud (95Hz sine decay)
    const thudOsc = ctx.createOscillator();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(95, 0.95);
    thudOsc.frequency.exponentialRampToValueAtTime(52, 1.15);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.001, 0.94);
    thudGain.gain.linearRampToValueAtTime(0.95, 0.965);
    thudGain.gain.exponentialRampToValueAtTime(0.001, 1.15);
    thudOsc.connect(thudGain);
    thudGain.connect(masterLowpass);
    thudOsc.start(0.94);
    thudOsc.stop(1.18);
  } else if (sfx === 'footsteps') {
    const times = [0.06, 0.5, 0.94, 1.38];
    const stepBuf = createPinkBrownNoiseBuffer(ctx, 0.25, 0.65, 303);

    times.forEach((t, idx) => {
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = stepBuf;
      const sBp = ctx.createBiquadFilter();
      sBp.type = 'bandpass';
      sBp.frequency.setValueAtTime(idx % 2 === 0 ? 320 : 285, t);
      sBp.Q.setValueAtTime(1.5, t);
      const sGain = ctx.createGain();
      sGain.gain.setValueAtTime(0.001, t);
      sGain.gain.linearRampToValueAtTime(0.95, t + 0.02);
      sGain.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
      sSrc.connect(sBp);
      sBp.connect(sGain);
      sGain.connect(masterLowpass);
      sSrc.start(t);

      const subOsc = ctx.createOscillator();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(85, t);
      subOsc.frequency.exponentialRampToValueAtTime(46, t + 0.12);
      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.55, t);
      subGain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      subOsc.connect(subGain);
      subGain.connect(masterLowpass);
      subOsc.start(t);
      subOsc.stop(t + 0.16);
    });
  } else if (sfx === 'water_splash') {
    const splashBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.35, 555);
    const src = ctx.createBufferSource();
    src.buffer = splashBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(650, 0.04);
    bp.frequency.exponentialRampToValueAtTime(1650, 0.35);
    bp.frequency.exponentialRampToValueAtTime(520, 1.3);
    bp.Q.setValueAtTime(1.1, 0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.01, 0);
    g.gain.linearRampToValueAtTime(1.1, 0.08);
    g.gain.exponentialRampToValueAtTime(0.01, 1.55);
    src.connect(bp);
    bp.connect(g);
    g.connect(masterLowpass);
    src.start(0);
  } else if (sfx === 'laugh_sfx') {
    // Rhythmic expressive vocal chuckles ("ha-ha-ha-ha") with warm formant filter <= 4kHz
    const pulseOsc = ctx.createOscillator();
    pulseOsc.type = 'sawtooth';
    const breathNoise = createPinkBrownNoiseBuffer(ctx, dur, 0.4, 808);
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = breathNoise;

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(680, 0);
    formant.Q.setValueAtTime(3.2, 0);

    const pulseGain = ctx.createGain();
    pulseGain.gain.setValueAtTime(0.001, 0);

    const bursts = [0.06, 0.30, 0.54, 0.78, 1.04, 1.32];
    bursts.forEach((t, idx) => {
      const pitch = Math.max(150, 290 - idx * 14);
      pulseOsc.frequency.setValueAtTime(pitch, t);
      pulseOsc.frequency.exponentialRampToValueAtTime(pitch * 0.82, t + 0.16);
      pulseGain.gain.setValueAtTime(0.001, t);
      pulseGain.gain.linearRampToValueAtTime(0.75, t + 0.04);
      pulseGain.gain.exponentialRampToValueAtTime(0.01, t + 0.19);
    });

    pulseOsc.connect(formant);
    breathSrc.connect(formant);
    formant.connect(pulseGain);
    pulseGain.connect(masterLowpass);
    pulseOsc.start(0);
    pulseOsc.stop(dur - 0.02);
    breathSrc.start(0);
  } else if (sfx === 'cry_sfx') {
    // Expressive trembling sobs with descending pitch contour & breathy sighs
    const sobOsc = ctx.createOscillator();
    sobOsc.type = 'triangle';
    const breathNoise = createPinkBrownNoiseBuffer(ctx, dur, 0.55, 909);
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = breathNoise;

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(420, 0);
    formant.Q.setValueAtTime(2.6, 0);

    const sobGain = ctx.createGain();
    sobGain.gain.setValueAtTime(0.001, 0);

    const sobs = [0.08, 0.65, 1.25];
    sobs.forEach((t) => {
      sobOsc.frequency.setValueAtTime(310, t);
      sobOsc.frequency.exponentialRampToValueAtTime(195, t + 0.44);
      sobGain.gain.setValueAtTime(0.001, t);
      sobGain.gain.linearRampToValueAtTime(0.65, t + 0.12);
      sobGain.gain.exponentialRampToValueAtTime(0.015, t + 0.48);
    });

    sobOsc.connect(formant);
    breathSrc.connect(formant);
    formant.connect(sobGain);
    sobGain.connect(masterLowpass);
    sobOsc.start(0);
    sobOsc.stop(dur - 0.02);
    breathSrc.start(0);
  } else if (sfx === 'rain') {
    const rainBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.45, 414);
    const src = ctx.createBufferSource();
    src.buffer = rainBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1150, 0);
    bp.Q.setValueAtTime(0.6, 0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.01, 0);
    g.gain.linearRampToValueAtTime(0.95, 0.25);
    g.gain.linearRampToValueAtTime(0.95, dur - 0.35);
    g.gain.exponentialRampToValueAtTime(0.01, dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(masterLowpass);
    src.start(0);
  } else if (sfx === 'night_wind') {
    // Eerie howling wind (bandpass pink noise sweep) + rhythmic 4200Hz cricket chirps
    const windBuf = createPinkBrownNoiseBuffer(ctx, dur, 0.58, 616);
    const wSrc = ctx.createBufferSource();
    wSrc.buffer = windBuf;
    const wBp = ctx.createBiquadFilter();
    wBp.type = 'bandpass';
    wBp.frequency.setValueAtTime(240, 0);
    wBp.frequency.exponentialRampToValueAtTime(680, 0.85);
    wBp.frequency.exponentialRampToValueAtTime(290, 1.8);
    wBp.frequency.exponentialRampToValueAtTime(460, dur);
    wBp.Q.setValueAtTime(2.6, 0);

    const wGain = ctx.createGain();
    wGain.gain.setValueAtTime(0.01, 0);
    wGain.gain.linearRampToValueAtTime(1.15, 0.45);
    wGain.gain.linearRampToValueAtTime(0.85, 1.6);
    wGain.gain.exponentialRampToValueAtTime(0.02, dur);

    wSrc.connect(wBp);
    wBp.connect(wGain);
    wGain.connect(masterLowpass);
    wSrc.start(0);

    // Rhythmic 4200Hz cricket pulse train
    const cricketOsc = ctx.createOscillator();
    cricketOsc.type = 'sine';
    cricketOsc.frequency.setValueAtTime(4200, 0);
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0.0001, 0);
    const chirps = [0.12, 0.62, 1.15, 1.72];
    chirps.forEach((t) => {
      cGain.gain.setValueAtTime(0.0001, t);
      cGain.gain.linearRampToValueAtTime(0.28, t + 0.03);
      cGain.gain.linearRampToValueAtTime(0.001, t + 0.08);
      cGain.gain.linearRampToValueAtTime(0.26, t + 0.12);
      cGain.gain.linearRampToValueAtTime(0.001, t + 0.18);
      cGain.gain.linearRampToValueAtTime(0.24, t + 0.22);
      cGain.gain.linearRampToValueAtTime(0.0001, t + 0.29);
    });
    cricketOsc.connect(cGain);
    cGain.connect(masterLowpass);
    cricketOsc.start(0);
    cricketOsc.stop(dur - 0.02);
  } else if (sfx === 'horror_scream') {
    // Dramatic dissonant horror riser (0.0s - 0.45s) + sharp vocal shriek (0.45s - 1.45s) + sudden eerie silence
    const riserA = ctx.createOscillator();
    const riserB = ctx.createOscillator();
    riserA.type = 'sawtooth';
    riserB.type = 'sawtooth';
    riserA.frequency.setValueAtTime(190, 0);
    riserA.frequency.exponentialRampToValueAtTime(520, 0.46);
    riserB.frequency.setValueAtTime(203, 0); // dissonant minor 2nd detune
    riserB.frequency.exponentialRampToValueAtTime(554, 0.46);

    const rLp = ctx.createBiquadFilter();
    rLp.type = 'bandpass';
    rLp.frequency.setValueAtTime(750, 0);
    rLp.frequency.exponentialRampToValueAtTime(2200, 0.46);
    rLp.Q.setValueAtTime(1.8, 0);

    const rGain = ctx.createGain();
    rGain.gain.setValueAtTime(0.01, 0);
    rGain.gain.exponentialRampToValueAtTime(0.75, 0.44);
    rGain.gain.exponentialRampToValueAtTime(0.001, 0.56);

    riserA.connect(rLp);
    riserB.connect(rLp);
    rLp.connect(rGain);
    rGain.connect(masterLowpass);
    riserA.start(0);
    riserB.start(0);
    riserA.stop(0.6);
    riserB.stop(0.6);

    // Sharp vocal-formant shriek burst (0.42s - 1.48s) followed by sudden silence
    const shriekOsc = ctx.createOscillator();
    shriekOsc.type = 'sawtooth';
    shriekOsc.frequency.setValueAtTime(780, 0.42);
    shriekOsc.frequency.exponentialRampToValueAtTime(1120, 0.62);
    shriekOsc.frequency.exponentialRampToValueAtTime(490, 1.44);

    const vib = ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.setValueAtTime(22, 0.42);
    const vibDepth = ctx.createGain();
    vibDepth.gain.setValueAtTime(34, 0.42);
    vib.connect(vibDepth);
    vibDepth.connect(shriekOsc.frequency);

    const breathBuf = createPinkBrownNoiseBuffer(ctx, 1.1, 0.25, 737);
    const bSrc = ctx.createBufferSource();
    bSrc.buffer = breathBuf;

    const shriekBp = ctx.createBiquadFilter();
    shriekBp.type = 'bandpass';
    shriekBp.frequency.setValueAtTime(1650, 0.42);
    shriekBp.Q.setValueAtTime(3.0, 0.42);

    const shriekGain = ctx.createGain();
    shriekGain.gain.setValueAtTime(0.001, 0.42);
    shriekGain.gain.linearRampToValueAtTime(1.1, 0.48);
    shriekGain.gain.linearRampToValueAtTime(0.85, 1.05);
    shriekGain.gain.exponentialRampToValueAtTime(0.001, 1.48); // abrupt eerie cutoff

    shriekOsc.connect(shriekBp);
    bSrc.connect(shriekBp);
    shriekBp.connect(shriekGain);
    shriekGain.connect(masterLowpass);

    shriekOsc.start(0.42);
    shriekOsc.stop(1.52);
    vib.start(0.42);
    vib.stop(1.52);
    bSrc.start(0.42);
  } else if (sfx === 'glass_shatter') {
    // Metallic high-frequency transient crash bursts + resonant ringing glass shard chime decays
    const crashBuf = createPinkBrownNoiseBuffer(ctx, 0.55, 0.08, 828);
    const cSrc = ctx.createBufferSource();
    cSrc.buffer = crashBuf;
    const cHp = ctx.createBiquadFilter();
    cHp.type = 'highpass';
    cHp.frequency.setValueAtTime(2200, 0);
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0.01, 0);
    cGain.gain.linearRampToValueAtTime(1.2, 0.015);
    cGain.gain.exponentialRampToValueAtTime(0.002, 0.48);
    cSrc.connect(cHp);
    cHp.connect(cGain);
    cGain.connect(masterLowpass);
    cSrc.start(0);

    const shardFreqs = [
      { t: 0.01, f: 3120, d: 0.72 },
      { t: 0.03, f: 4380, d: 0.65 },
      { t: 0.05, f: 5640, d: 0.58 },
      { t: 0.09, f: 2790, d: 0.85 },
      { t: 0.14, f: 3910, d: 0.78 },
      { t: 0.21, f: 4950, d: 0.85 },
      { t: 0.30, f: 3420, d: 0.92 },
    ];
    shardFreqs.forEach(({ t, f, d }) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + d);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.32, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0005, t + d);
      osc.connect(g);
      g.connect(masterLowpass);
      osc.start(t);
      osc.stop(t + d + 0.02);
    });
  } else if (sfx === 'ghost_laugh') {
    // Echoing, pitch-modulated eerie ghostly laughter ("ha... ha... ha...") + multi-tap reverb tail
    const breathNoise = createPinkBrownNoiseBuffer(ctx, dur, 0.38, 959);
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = breathNoise;

    const haBursts = [
      { t: 0.06, p0: 410, p1: 310, vol: 0.88 },
      { t: 0.36, p0: 365, p1: 270, vol: 0.82 },
      { t: 0.68, p0: 325, p1: 230, vol: 0.78 },
      { t: 1.02, p0: 290, p1: 195, vol: 0.68 },
      // Echoing ghostly reverb tail
      { t: 1.38, p0: 280, p1: 185, vol: 0.40 },
      { t: 1.72, p0: 265, p1: 175, vol: 0.22 },
    ];

    const laughOsc = ctx.createOscillator();
    laughOsc.type = 'sawtooth';

    const eerieVibrato = ctx.createOscillator();
    eerieVibrato.type = 'sine';
    eerieVibrato.frequency.setValueAtTime(9.5, 0);
    const vibAmt = ctx.createGain();
    vibAmt.gain.setValueAtTime(16, 0);
    eerieVibrato.connect(vibAmt);
    vibAmt.connect(laughOsc.frequency);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(840, 0);
    formant.Q.setValueAtTime(3.6, 0);

    const lGain = ctx.createGain();
    lGain.gain.setValueAtTime(0.0001, 0);

    haBursts.forEach(({ t, p0, p1, vol }) => {
      laughOsc.frequency.setValueAtTime(p0, t);
      laughOsc.frequency.exponentialRampToValueAtTime(p1, t + 0.24);
      lGain.gain.setValueAtTime(0.0001, t);
      lGain.gain.linearRampToValueAtTime(vol, t + 0.04);
      lGain.gain.exponentialRampToValueAtTime(0.002, t + 0.27);
    });

    laughOsc.connect(formant);
    breathSrc.connect(formant);
    formant.connect(lGain);
    lGain.connect(masterLowpass);

    eerieVibrato.start(0);
    eerieVibrato.stop(dur - 0.02);
    laughOsc.start(0);
    laughOsc.stop(dur - 0.02);
    breathSrc.start(0);
  }

  const rendered = await ctx.startRendering();
  return normalizeAudioBuffer(rendered, 0.90, 12);
}

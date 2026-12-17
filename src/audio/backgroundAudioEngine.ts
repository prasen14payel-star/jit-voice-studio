// LOCKED: DO NOT MODIFY WITHOUT EXPLICIT USER REQUEST
import type { AmbienceSelection, SfxType, StoryAmbienceType } from '../types/studio';
import {
  getCachedHostStudioPadBuffer,
  HOST_AMBIENCE_PAUSE_GAIN,
  HOST_AMBIENCE_SPEAKING_GAIN,
} from './hostAudioBed';
import { getCachedAmbienceBuffer } from './preRenderer';
import { getSfxGainProfile } from './sfxEngine';

export const AMBIENCE_SPEAKING_GAIN = 0.14;
export const AMBIENCE_PAUSE_GAIN = 0.22;
export const ONE_SHOT_SFX_GAIN = 0.45;

/**
 * Persistent Dual-Layer Audio Manager:
 * - Layer A: Continuous Story Ambience Bed looping seamlessly across ALL lines with smooth voice ducking (0.14 speaking / 0.22 pauses; 0.09/0.16 in Host Mode).
 * - Layer B: One-Shot Action Foley SFX played at exact dialogue cues (gain: 0.45 for [SFX: ...] cues, 0.42 for door).
 */
export class BackgroundAudioEngine {
  private ctx: AudioContext;
  private sfxMasterGain: GainNode;
  private ambienceSource: AudioBufferSourceNode | null = null;
  private ambienceGain: GainNode | null = null;
  private isSpeaking = false;
  private isHostMode = false;
  private activeAmbience: AmbienceSelection = 'off';
  private storyDefaultAmbience: StoryAmbienceType = 'dramatic_bg';
  private activeOneShots = new Set<AudioBufferSourceNode>();
  private loopEpoch = 0;

  constructor(ctx: AudioContext, sfxMasterGain: GainNode) {
    this.ctx = ctx;
    this.sfxMasterGain = sfxMasterGain;
  }

  public resolveAmbienceType(
    selection: AmbienceSelection,
    storyDefault: StoryAmbienceType
  ): StoryAmbienceType | null {
    if (selection === 'off') return null;
    if (selection === 'auto') return storyDefault || 'dramatic_bg';
    return selection;
  }

  public async startAmbience(
    selection: AmbienceSelection,
    storyDefault: StoryAmbienceType,
    currentlySpeaking = false,
    isHostMode = false
  ) {
    this.activeAmbience = selection;
    this.storyDefaultAmbience = storyDefault;
    this.isSpeaking = currentlySpeaking;
    this.isHostMode = isHostMode;

    if (selection === 'off') {
      this.stopAmbience();
      return;
    }

    const myEpoch = ++this.loopEpoch;
    let buffer: AudioBuffer;
    if (isHostMode && selection === 'auto') {
      buffer = await getCachedHostStudioPadBuffer();
    } else {
      const targetType = this.resolveAmbienceType(selection, storyDefault);
      if (!targetType) {
        this.stopAmbience();
        return;
      }
      buffer = await getCachedAmbienceBuffer(targetType);
    }
    if (myEpoch !== this.loopEpoch) return;

    if (this.ctx.state !== 'running') {
      await this.ctx.resume();
    }
    this.fadeOutCurrentAmbience(0.22);

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const gainNode = this.ctx.createGain();
    const speakGain = this.isHostMode ? HOST_AMBIENCE_SPEAKING_GAIN : AMBIENCE_SPEAKING_GAIN;
    const pauseGain = this.isHostMode ? HOST_AMBIENCE_PAUSE_GAIN : AMBIENCE_PAUSE_GAIN;
    const targetGain = this.isSpeaking ? speakGain : pauseGain;
    gainNode.gain.setValueAtTime(0.001, this.ctx.currentTime);
    gainNode.gain.linearRampToValueAtTime(targetGain, this.ctx.currentTime + 0.4);

    src.connect(gainNode);
    gainNode.connect(this.sfxMasterGain);
    src.start();

    this.ambienceSource = src;
    this.ambienceGain = gainNode;
  }

  public setSpeakingState(speaking: boolean) {
    this.isSpeaking = speaking;
    if (!this.ambienceGain) return;
    const speakGain = this.isHostMode ? HOST_AMBIENCE_SPEAKING_GAIN : AMBIENCE_SPEAKING_GAIN;
    const pauseGain = this.isHostMode ? HOST_AMBIENCE_PAUSE_GAIN : AMBIENCE_PAUSE_GAIN;
    const targetGain = speaking ? speakGain : pauseGain;
    try {
      this.ambienceGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.ambienceGain.gain.setValueAtTime(this.ambienceGain.gain.value, this.ctx.currentTime);
      this.ambienceGain.gain.linearRampToValueAtTime(targetGain, this.ctx.currentTime + 0.3);
    } catch {
      // ignore if stopped
    }
  }

  public async switchAmbienceLive(
    selection: AmbienceSelection,
    storyDefault: StoryAmbienceType,
    isActivelyPlaying: boolean,
    isHostMode = false
  ) {
    this.activeAmbience = selection;
    this.storyDefaultAmbience = storyDefault;
    this.isHostMode = isHostMode;
    if (!isActivelyPlaying) return;
    await this.startAmbience(selection, storyDefault, this.isSpeaking, isHostMode);
  }

  private fadeOutCurrentAmbience(fadeSec = 0.3) {
    if (this.ambienceSource && this.ambienceGain) {
      const oldSrc = this.ambienceSource;
      const oldGain = this.ambienceGain;
      this.ambienceSource = null;
      this.ambienceGain = null;
      try {
        const stopAt = this.ctx.currentTime + fadeSec;
        oldGain.gain.cancelScheduledValues(this.ctx.currentTime);
        oldGain.gain.setValueAtTime(oldGain.gain.value, this.ctx.currentTime);
        oldGain.gain.linearRampToValueAtTime(0.0001, stopAt);
        oldSrc.stop(stopAt + 0.02);
        setTimeout(() => {
          try {
            oldSrc.disconnect();
            oldGain.disconnect();
          } catch {
            // ignore
          }
        }, fadeSec * 1000 + 60);
      } catch {
        // ignore
      }
    }
  }

  public stopAmbience() {
    this.loopEpoch++;
    this.fadeOutCurrentAmbience(0.25);
  }

  private resolveOneShotGain(sfx?: SfxType): number {
    if (!sfx || sfx === 'none') return ONE_SHOT_SFX_GAIN;
    return getSfxGainProfile(sfx).baseGain || ONE_SHOT_SFX_GAIN;
  }

  public playOneShotSequential(buffer: AudioBuffer, sfx?: SfxType): Promise<void> {
    return new Promise((resolve) => {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(this.resolveOneShotGain(sfx), this.ctx.currentTime);

      src.connect(gain);
      gain.connect(this.sfxMasterGain);
      this.activeOneShots.add(src);

      src.onended = () => {
        this.activeOneShots.delete(src);
        resolve();
      };
      src.start();
    });
  }

  public playOneShotOverlay(buffer: AudioBuffer, sfx?: SfxType) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(this.resolveOneShotGain(sfx), this.ctx.currentTime);

    src.connect(gain);
    gain.connect(this.sfxMasterGain);
    this.activeOneShots.add(src);
    src.onended = () => {
      this.activeOneShots.delete(src);
    };
    src.start();
  }

  public stopAllOneShots() {
    this.activeOneShots.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    });
    this.activeOneShots.clear();
  }

  public stopAll() {
    this.stopAmbience();
    this.stopAllOneShots();
  }
}

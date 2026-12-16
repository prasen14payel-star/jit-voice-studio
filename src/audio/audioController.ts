import type {
  AmbienceSelection,
  OutputLanguage,
  PreRenderedLine,
  ReadingMode,
  ScriptLine,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';
import { BackgroundAudioEngine } from './backgroundAudioEngine';
import { getCachedSfxBuffer, getSharedBeepBuffer } from './preRenderer';

export type PlaybackStatus = 'idle' | 'playing' | 'paused';

export interface PlaybackCallbacks {
  onStatusChange: (status: PlaybackStatus) => void;
  onActiveLineChange: (lineId: string | null, lineIndex: number) => void;
  onFinish: () => void;
  onError: (msg: string) => void;
}

export class StudioAudioController {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private bgEngine: BackgroundAudioEngine | null = null;

  private activeSources = new Set<AudioBufferSourceNode>();
  private runId = 0;
  private status: PlaybackStatus = 'idle';
  private speed = 1.0;
  private sfxVolume = 0.75;
  private callbacks: PlaybackCallbacks;

  constructor(callbacks: PlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  public async unlockContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 44100 });
      this.masterGain = this.ctx.createGain();
      this.voiceGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;

      this.voiceGain.gain.value = 1.0;
      this.sfxGain.gain.value = this.sfxVolume;

      this.voiceGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.bgEngine = new BackgroundAudioEngine(this.ctx, this.sfxGain);
    }
    if (this.ctx.state !== 'running') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public getStatus(): PlaybackStatus {
    return this.status;
  }

  public setSpeed(newSpeed: number) {
    this.speed = Math.max(0.75, Math.min(1.75, newSpeed));
    this.activeSources.forEach((src) => {
      try {
        src.playbackRate.value = this.speed;
      } catch {
        // ignore ended sources
      }
    });
  }

  public setSfxVolume(vol: number) {
    this.sfxVolume = Math.max(0, Math.min(1, vol));
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume, this.ctx.currentTime, 0.04);
    }
  }

  public async switchAmbienceLive(
    selection: AmbienceSelection,
    storyDefault: StoryAmbienceType,
    mode: ReadingMode
  ) {
    if (!this.bgEngine || this.status === 'idle') return;
    const effectiveSelection: AmbienceSelection =
      selection === 'auto' && mode === 'host' ? 'off' : selection;
    await this.bgEngine.switchAmbienceLive(effectiveSelection, storyDefault, true);
  }

  public async previewSfx(sfx: SfxType) {
    if (sfx === 'none') return;
    await this.unlockContext();
    const buf = await getCachedSfxBuffer(sfx, 2.5);
    if (!buf || !this.bgEngine) return;
    this.bgEngine.playOneShotOverlay(buf, sfx);
  }

  public async previewBeep() {
    const ctx = await this.unlockContext();
    const buf = await getSharedBeepBuffer();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.voiceGain!);
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };
    src.start();
  }

  private clearActiveAudio() {
    this.activeSources.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    });
    this.activeSources.clear();
    this.bgEngine?.stopAll();
  }

  public stop() {
    this.runId++;
    this.clearActiveAudio();
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.status = 'idle';
    this.callbacks.onStatusChange('idle');
    this.callbacks.onActiveLineChange(null, -1);
  }

  public pause() {
    if (this.status !== 'playing') return;
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
    this.status = 'paused';
    this.callbacks.onStatusChange('paused');
  }

  public async resume() {
    if (this.status !== 'paused') return;
    if (this.ctx && this.ctx.state !== 'running') {
      await this.ctx.resume();
    }
    this.status = 'playing';
    this.callbacks.onStatusChange('playing');
  }

  private playBufferSequential(
    buffer: AudioBuffer,
    destination: AudioNode,
    playbackRate: number,
    myRunId: number
  ): Promise<void> {
    return new Promise((resolve) => {
      if (myRunId !== this.runId) {
        resolve();
        return;
      }
      const src = this.ctx!.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = playbackRate;
      src.connect(destination);
      this.activeSources.add(src);

      src.onended = () => {
        this.activeSources.delete(src);
        resolve();
      };
      src.start();
    });
  }

  private waitWithPauseSupport(ms: number, myRunId: number): Promise<void> {
    return new Promise((resolve) => {
      const start = performance.now();
      const check = () => {
        if (myRunId !== this.runId) {
          resolve();
          return;
        }
        if (this.status === 'paused') {
          setTimeout(check, 60);
          return;
        }
        if (performance.now() - start >= ms / this.speed) {
          resolve();
          return;
        }
        setTimeout(check, 30);
      };
      check();
    });
  }

  /**
   * Dual-Layer Playback Engine:
   * - Layer A: Continuous Story Ambience Bed loops across ALL lines (0.16 speaking / 0.28 pauses).
   * - Layer B: One-Shot Action Foley SFX triggers at exact dialogue cues (gain: 0.35).
   */
  public async playPreRenderedQueue(
    lines: ScriptLine[],
    preRenderedMap: Record<string, PreRenderedLine>,
    _language: OutputLanguage,
    ambienceSelection: AmbienceSelection,
    storyDefaultAmbience: StoryAmbienceType,
    mode: ReadingMode,
    startIndex = 0
  ) {
    await this.unlockContext();
    this.stop();
    const myRunId = ++this.runId;
    await this.unlockContext();

    this.status = 'playing';
    this.callbacks.onStatusChange('playing');

    const effectiveAmbience: AmbienceSelection =
      ambienceSelection === 'auto' && mode === 'host' ? 'off' : ambienceSelection;

    await this.bgEngine?.startAmbience(effectiveAmbience, storyDefaultAmbience, false);
    if (myRunId !== this.runId) return;

    if (effectiveAmbience !== 'off') {
      await this.waitWithPauseSupport(350, myRunId);
      if (myRunId !== this.runId) return;
    }

    try {
      for (let i = startIndex; i < lines.length; i++) {
        if (myRunId !== this.runId) return;

        const line = lines[i];
        this.callbacks.onActiveLineChange(line.id, i);

        const preRendered = preRenderedMap[line.id];
        const oneShotBuf = preRendered?.sfxBuffer || null;

        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'before') {
          await this.bgEngine?.playOneShotSequential(oneShotBuf, line.sfx);
          if (myRunId !== this.runId) return;
        }

        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'during') {
          this.bgEngine?.playOneShotOverlay(oneShotBuf, line.sfx);
        }

        const playableSegments = preRendered?.segments.filter((s) => Boolean(s.buffer)) ?? [];
        if (playableSegments.length === 0) {
          const reason =
            preRendered?.errorReason ||
            `Line ${i + 1} has no Gemini voice buffer. Click Re-voice to synthesize.`;
          this.callbacks.onError(reason);
          this.stop();
          return;
        }

        // Duck Layer A ambience to 0.12 while character speaks
        this.bgEngine?.setSpeakingState(true);

        for (const seg of playableSegments) {
          if (myRunId !== this.runId) break;
          if (seg.buffer) {
            await this.playBufferSequential(
              seg.buffer,
              this.voiceGain!,
              seg.kind === 'beep' ? 1.0 : this.speed,
              myRunId
            );
          }
        }

        if (myRunId !== this.runId) return;

        // Swell Layer A ambience to 0.22 during pause between dialogues
        this.bgEngine?.setSpeakingState(false);

        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'after') {
          await this.bgEngine?.playOneShotSequential(oneShotBuf, line.sfx);
          if (myRunId !== this.runId) return;
        }

        if (i < lines.length - 1) {
          await this.waitWithPauseSupport(380, myRunId);
        }
      }

      if (myRunId === this.runId) {
        if (effectiveAmbience !== 'off') {
          await this.waitWithPauseSupport(450, myRunId);
        }
        this.bgEngine?.stopAll();
        this.status = 'idle';
        this.callbacks.onStatusChange('idle');
        this.callbacks.onActiveLineChange(null, -1);
        this.callbacks.onFinish();
      }
    } catch (err) {
      if (myRunId === this.runId) {
        this.stop();
        this.callbacks.onError(err instanceof Error ? err.message : 'Audio playback error');
      }
    }
  }
}

import type {
  AmbienceSelection,
  CharacterRole,
  OutputLanguage,
  PreRenderedLine,
  ReadingMode,
  ScriptLine,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';
import { BackgroundAudioEngine } from './backgroundAudioEngine';
import { getCachedSfxBuffer, getSharedBeepBuffer } from './preRenderer';
import {
  processSpeechArrayBufferToStudioBuffer,
  processSpeechWavToStudioBuffer,
} from './voiceProcessor';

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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.pause();
      } catch {
        // ignore
      }
    }
    this.status = 'paused';
    this.callbacks.onStatusChange('paused');
  }

  public async resume() {
    if (this.status !== 'paused') return;
    if (this.ctx && this.ctx.state !== 'running') {
      await this.ctx.resume();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
      } catch {
        // ignore
      }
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

  private async getStrictNativeBrowserVoice(
    language: OutputLanguage,
    role: CharacterRole
  ): Promise<SpeechSynthesisVoice | null> {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;

    let voices = window.speechSynthesis.getVoices();
    if (!voices.length) {
      voices = await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        const timer = setTimeout(() => resolve(window.speechSynthesis.getVoices()), 350);
        const onVoicesChanged = () => {
          clearTimeout(timer);
          window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
          resolve(window.speechSynthesis.getVoices());
        };
        window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
      });
    }

    const prefix = language === 'bn' ? 'bn' : language === 'hi' ? 'hi' : 'en';
    const strictMatches = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));

    // NEVER fall back to English voices for Bengali or Hindi text
    if (strictMatches.length === 0) {
      return null;
    }

    const preferredLocale = language === 'bn' ? 'bn-in' : language === 'hi' ? 'hi-in' : 'en-in';
    const localePool = strictMatches.filter((v) => v.lang.toLowerCase() === preferredLocale);
    const pool = localePool.length > 0 ? localePool : strictMatches;

    const femaleHint = role === 'young_female' || role === 'elderly_female' || role === 'kid';
    const preferred = pool.find((v) =>
      femaleHint
        ? /female|woman|tanishaa|kalpana|swara|lekha|heera|aditi|raveena|priya/i.test(v.name)
        : /male|man|bashkar|madhur|rishi|prabhat|hemant/i.test(v.name)
    );
    return preferred || pool[0];
  }

  private async playBrowserSpeechSegment(
    text: string,
    language: OutputLanguage,
    role: CharacterRole,
    fallbackDurationMs: number,
    myRunId: number
  ): Promise<void> {
    if (myRunId !== this.runId) return;

    const nativeVoice = await this.getStrictNativeBrowserVoice(language, role);
    if (myRunId !== this.runId) return;

    // If OS/browser lacks a native bn or hi voice, fetch real native audio via /api/tts-fallback -> /api/tts instead of silent or English-accented speechSynthesis
    if (!nativeVoice && (language === 'bn' || language === 'hi' || language === 'en')) {
      try {
        const fbRes = await fetch(
          `/api/tts-fallback?lang=${encodeURIComponent(language)}&text=${encodeURIComponent(text)}`
        );
        if (fbRes.ok && this.ctx) {
          const arr = await fbRes.arrayBuffer();
          if (arr.byteLength >= 64) {
            const studioBuf = await processSpeechArrayBufferToStudioBuffer(this.ctx, arr, role);
            if (myRunId !== this.runId) return;
            await this.playBufferSequential(studioBuf, this.voiceGain!, this.speed, myRunId);
            return;
          }
        }
      } catch {
        // Fall through to /api/tts attempt
      }
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, role, emotion: 'calm', language, mode: 'drama' }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.wavBase64 && this.ctx) {
          const studioBuf = await processSpeechWavToStudioBuffer(this.ctx, data.wavBase64, role);
          if (myRunId !== this.runId) return;
          await this.playBufferSequential(studioBuf, this.voiceGain!, this.speed, myRunId);
          return;
        }
      } catch {
        // Fall through to timed pause if offline
      }
      await this.waitWithPauseSupport(fallbackDurationMs, myRunId);
      return;
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !nativeVoice) {
      await this.waitWithPauseSupport(fallbackDurationMs, myRunId);
      return;
    }

    return new Promise((resolve) => {
      if (myRunId !== this.runId) {
        resolve();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = nativeVoice;
      utterance.lang =
        nativeVoice.lang || (language === 'bn' ? 'bn-IN' : language === 'hi' ? 'hi-IN' : 'en-IN');

      // Clean, natural pitch (0.82 to 1.22) and rate (0.88 to 1.06) so Bengali/Hindi words stay 100% clear
      const roleTuning: Record<CharacterRole, { pitch: number; rate: number }> = {
        kid: { pitch: 1.22, rate: 1.06 },
        young_female: { pitch: 1.15, rate: 1.01 },
        young_male: { pitch: 0.96, rate: 1.03 },
        elderly: { pitch: 0.82, rate: 0.88 },
        elderly_female: { pitch: 0.90, rate: 0.90 },
        villain: { pitch: 0.82, rate: 0.94 },
        narrator: { pitch: 1.0, rate: 1.0 },
      };
      const tune = roleTuning[role] || roleTuning.narrator;
      utterance.pitch = tune.pitch;
      utterance.rate = Math.max(0.88, Math.min(1.06, tune.rate * this.speed));

      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        // 350ms end silence padding so sentences never clip
        void this.waitWithPauseSupport(350, myRunId).then(resolve);
      };

      const maxWait = Math.max(2200, Math.min(14000, fallbackDurationMs + 2000));
      const safetyTimer = setTimeout(finish, maxWait);

      utterance.onend = () => {
        clearTimeout(safetyTimer);
        finish();
      };
      utterance.onerror = () => {
        clearTimeout(safetyTimer);
        finish();
      };

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        clearTimeout(safetyTimer);
        void this.waitWithPauseSupport(fallbackDurationMs, myRunId).then(resolve);
      }
    });
  }

  /**
   * Dual-Layer Playback Engine:
   * - Layer A: Continuous Story Ambience Bed loops across ALL lines (0.11 speaking / 0.20 pauses).
   * - Layer B: One-Shot Action Foley SFX & [SFX: ...] cues trigger at exact dialogue cues (gain: 0.45 / 0.42).
   */
  public async playPreRenderedQueue(
    lines: ScriptLine[],
    preRenderedMap: Record<string, PreRenderedLine>,
    language: OutputLanguage,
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

        for (const extra of preRendered?.extraSfxBuffers ?? []) {
          await this.bgEngine?.playOneShotSequential(extra.buffer, extra.sfx);
          if (myRunId !== this.runId) return;
        }

        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'during') {
          this.bgEngine?.playOneShotOverlay(oneShotBuf, line.sfx);
        }

        const playableSegments = preRendered?.segments ?? [];
        this.bgEngine?.setSpeakingState(true);

        for (const seg of playableSegments) {
          if (myRunId !== this.runId) break;
          if (seg.kind === 'beep' && seg.buffer) {
            await this.playBufferSequential(seg.buffer, this.voiceGain!, 1.0, myRunId);
          } else if (preRendered?.source === 'browser-tts' && seg.spokenText) {
            const estMs = seg.buffer ? seg.buffer.duration * 1000 : 1800;
            await this.playBrowserSpeechSegment(
              seg.spokenText,
              language,
              line.role,
              estMs,
              myRunId
            );
          } else if (seg.buffer) {
            await this.playBufferSequential(
              seg.buffer,
              this.voiceGain!,
              seg.kind === 'beep' ? 1.0 : this.speed,
              myRunId
            );
          }
        }

        if (myRunId !== this.runId) return;

        this.bgEngine?.setSpeakingState(false);

        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'after') {
          await this.bgEngine?.playOneShotSequential(oneShotBuf, line.sfx);
          if (myRunId !== this.runId) return;
        }

        for (const trail of preRendered?.trailingSfxBuffers ?? []) {
          await this.bgEngine?.playOneShotSequential(trail.buffer, trail.sfx);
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

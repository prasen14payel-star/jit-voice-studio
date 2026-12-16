import type {
  AmbienceSelection,
  CharacterRole,
  EmotionType,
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

function getWebSpeechProfile(role: CharacterRole, emotion: EmotionType) {
  let pitch = 1.0;
  let rate = 0.98;
  let volume = 1.0;

  switch (role) {
    case 'kid':
      pitch = 1.46;
      rate = 1.06;
      break;
    case 'young_female':
      pitch = 1.22;
      rate = 1.0;
      break;
    case 'young_male':
      pitch = 0.94;
      rate = 0.98;
      break;
    case 'elderly':
      pitch = 0.74;
      rate = 0.84;
      break;
    case 'narrator':
    default:
      pitch = 0.98;
      rate = 0.95;
      break;
  }

  switch (emotion) {
    case 'crying':
      pitch *= 1.04;
      rate *= 0.82;
      volume = 0.92;
      break;
    case 'laughing':
      pitch *= 1.14;
      rate *= 1.12;
      break;
    case 'angry':
      pitch *= 0.95;
      rate *= 1.15;
      break;
    case 'shy':
      pitch *= 1.08;
      rate *= 0.88;
      volume = 0.85;
      break;
    case 'scared':
      pitch *= 1.12;
      rate *= 1.06;
      volume = 0.9;
      break;
    case 'calm':
    default:
      break;
  }

  return {
    pitch: Math.max(0.5, Math.min(2.0, pitch)),
    rate: Math.max(0.6, Math.min(1.8, rate)),
    volume,
  };
}

function selectBestIndianVoice(
  voices: SpeechSynthesisVoice[],
  language: OutputLanguage,
  role: CharacterRole
): SpeechSynthesisVoice | null {
  const targetLocale = language === 'bn' ? 'bn-IN' : language === 'hi' ? 'hi-IN' : 'en-IN';
  const candidates = voices.filter(
    (v) => v.lang.toLowerCase().startsWith(language) || v.lang.toLowerCase() === targetLocale.toLowerCase()
  );
  if (!candidates.length) return null;

  const femaleHint = role === 'young_female' || role === 'kid';
  const scored = candidates.map((v) => {
    let score = 0;
    const name = v.name.toLowerCase();
    const lang = v.lang.toLowerCase();
    if (lang === targetLocale.toLowerCase()) score += 10;
    if (lang.includes('in')) score += 6;
    if (/(natural|google|neural|online|swara|tanishaa|neerja|heera|madhur|bashkar|prabhat|ravi)/i.test(name)) {
      score += 8;
    }
    if (femaleHint && /(female|woman|swara|tanishaa|neerja|heera|kalpana|lekha)/i.test(name)) {
      score += 4;
    } else if (!femaleHint && /(male|man|madhur|bashkar|prabhat|ravi|hemant)/i.test(name)) {
      score += 4;
    }
    return { voice: v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.voice || candidates[0];
}

function splitIntoBreathingClauses(text: string): Array<{ text: string; pauseAfterMs: number }> {
  const parts: Array<{ text: string; pauseAfterMs: number }> = [];
  const regex = /([^,।.!?]+)([,।.!?]+)?/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const phrase = (match[1] || '').trim();
    const punct = (match[2] || '').trim();
    if (!phrase) continue;
    let pauseAfterMs = 0;
    if (punct.includes(',') || punct.includes(';')) {
      pauseAfterMs = 250;
    } else if (/[।.!?]/.test(punct)) {
      pauseAfterMs = 500;
    }
    parts.push({ text: phrase + punct, pauseAfterMs });
  }

  return parts.length ? parts : [{ text, pauseAfterMs: 0 }];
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
    if (this.ctx.state === 'suspended') {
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
    this.bgEngine.playOneShotOverlay(buf);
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
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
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
      window.speechSynthesis.pause();
    }
    this.status = 'paused';
    this.callbacks.onStatusChange('paused');
  }

  public resume() {
    if (this.status !== 'paused') return;
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.resume();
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

  private speakSingleClause(
    text: string,
    role: CharacterRole,
    emotion: EmotionType,
    language: OutputLanguage,
    myRunId: number
  ): Promise<void> {
    return new Promise((resolve) => {
      if (myRunId !== this.runId || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve();
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      const profile = getWebSpeechProfile(role, emotion);
      utter.lang = language === 'bn' ? 'bn-IN' : language === 'hi' ? 'hi-IN' : 'en-IN';
      utter.pitch = profile.pitch;
      utter.rate = Math.max(0.5, Math.min(2.0, profile.rate * this.speed));
      utter.volume = profile.volume;

      const voices = window.speechSynthesis.getVoices();
      const chosen = selectBestIndianVoice(voices, language, role);
      if (chosen) {
        utter.voice = chosen;
      }

      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }

  private async playWebSpeechFallback(
    text: string,
    role: CharacterRole,
    emotion: EmotionType,
    language: OutputLanguage,
    myRunId: number
  ): Promise<void> {
    const clauses = splitIntoBreathingClauses(text);
    for (let i = 0; i < clauses.length; i++) {
      if (myRunId !== this.runId) return;
      await this.speakSingleClause(clauses[i].text, role, emotion, language, myRunId);
      if (myRunId !== this.runId) return;
      if (clauses[i].pauseAfterMs > 0 && i < clauses.length - 1) {
        await this.waitWithPauseSupport(clauses[i].pauseAfterMs, myRunId);
      }
    }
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
    language: OutputLanguage,
    ambienceSelection: AmbienceSelection,
    storyDefaultAmbience: StoryAmbienceType,
    mode: ReadingMode,
    startIndex = 0
  ) {
    this.stop();
    const myRunId = ++this.runId;
    await this.unlockContext();

    this.status = 'playing';
    this.callbacks.onStatusChange('playing');

    // Start Layer A continuous story ambience bed (in Drama mode auto starts storyDefaultAmbience; in Host mode auto stays clean unless manually selected)
    const effectiveAmbience: AmbienceSelection =
      ambienceSelection === 'auto' && mode === 'host' ? 'off' : ambienceSelection;

    await this.bgEngine?.startAmbience(effectiveAmbience, storyDefaultAmbience, false);
    if (myRunId !== this.runId) return;

    // Brief 350ms atmospheric intro swell before Line 1 begins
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

        // Layer B: Before-speech one-shot Foley SFX (gain: 0.35)
        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'before') {
          await this.bgEngine?.playOneShotSequential(oneShotBuf);
          if (myRunId !== this.runId) return;
        }

        // Layer B: During-speech one-shot Foley SFX overlay
        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'during') {
          this.bgEngine?.playOneShotOverlay(oneShotBuf);
        }

        // Duck Layer A ambience to 0.16 while character speaks
        this.bgEngine?.setSpeakingState(true);

        if (preRendered && preRendered.segments.length > 0) {
          for (const seg of preRendered.segments) {
            if (myRunId !== this.runId) break;
            if (seg.buffer) {
              await this.playBufferSequential(
                seg.buffer,
                this.voiceGain!,
                seg.kind === 'beep' ? 1.0 : this.speed,
                myRunId
              );
            } else if (seg.fallbackText) {
              await this.playWebSpeechFallback(
                seg.fallbackText,
                line.role,
                line.emotion,
                language,
                myRunId
              );
            }
          }
        } else {
          await this.playWebSpeechFallback(line.text, line.role, line.emotion, language, myRunId);
        }

        if (myRunId !== this.runId) return;

        // Swell Layer A ambience to 0.28 during pause between dialogues
        this.bgEngine?.setSpeakingState(false);

        // Layer B: After-speech one-shot Foley SFX
        if (oneShotBuf && line.sfx !== 'none' && line.sfxTiming === 'after') {
          await this.bgEngine?.playOneShotSequential(oneShotBuf);
          if (myRunId !== this.runId) return;
        }

        // Natural breathing pause between turns
        if (i < lines.length - 1) {
          await this.waitWithPauseSupport(380, myRunId);
        }
      }

      if (myRunId === this.runId) {
        // Brief atmospheric tail before fading out Layer A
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

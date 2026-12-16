export type OutputLanguage = 'bn' | 'hi' | 'en';

export type ReadingMode = 'host' | 'drama';

export type CharacterRole =
  | 'narrator'
  | 'young_male'
  | 'young_female'
  | 'elderly'
  | 'elderly_female'
  | 'villain'
  | 'kid';

export type EmotionType =
  | 'calm'
  | 'angry'
  | 'laughing'
  | 'scared'
  | 'crying'
  | 'whisper'
  | 'shy';

export type StoryAmbienceType =
  | 'rain'
  | 'night'
  | 'water'
  | 'storm'
  | 'wind'
  | 'dramatic_bg';

export type AmbienceSelection = 'auto' | StoryAmbienceType | 'off';

export type SfxType =
  | 'none'
  | 'door'
  | 'thunder'
  | 'footsteps'
  | 'laugh_sfx'
  | 'cry_sfx'
  | 'water_splash'
  | 'night_wind'
  | 'horror_scream'
  | 'glass_shatter'
  | 'ghost_laugh'
  | 'rain'
  | 'storm'
  | 'water'
  | 'night'
  | 'dramatic_bg';

export type SfxTiming = 'before' | 'during' | 'after';

export interface ScriptLine {
  id: string;
  speakerName: string;
  role: CharacterRole;
  emotion: EmotionType;
  text: string;
  sfx: SfxType;
  sfxTiming: SfxTiming;
  extraSfx?: SfxType[];
  trailingSfx?: SfxType[];
  hasProfanity?: boolean;
  censoredCount?: number;
}

export interface DramaScript {
  title: string;
  language: OutputLanguage;
  mode: ReadingMode;
  summary: string;
  storyAmbience: StoryAmbienceType;
  lines: ScriptLine[];
}

export interface PreRenderedSegment {
  lineId: string;
  kind: 'speech' | 'beep';
  buffer: AudioBuffer | null;
  spokenText?: string;
}

export interface PreRenderedLine {
  lineId: string;
  segments: PreRenderedSegment[];
  sfxBuffer: AudioBuffer | null;
  extraSfxBuffers?: Array<{ sfx: SfxType; buffer: AudioBuffer }>;
  trailingSfxBuffers?: Array<{ sfx: SfxType; buffer: AudioBuffer }>;
  source: 'studio-buffer' | 'browser-tts';
  cacheKey: string;
}

export interface ExtractionResult {
  text: string;
  sourceType: 'ocr' | 'pdf' | 'text';
  pageCount?: number;
}

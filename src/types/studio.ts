export type OutputLanguage = 'bn' | 'hi' | 'en';

export type ReadingMode = 'host' | 'drama';

export type CharacterRole =
  | 'narrator'
  | 'kid'
  | 'young_male'
  | 'young_female'
  | 'elderly';

export type EmotionType =
  | 'calm'
  | 'crying'
  | 'laughing'
  | 'angry'
  | 'shy'
  | 'scared';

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
  fallbackText?: string;
}

export interface PreRenderedLine {
  lineId: string;
  segments: PreRenderedSegment[];
  sfxBuffer: AudioBuffer | null;
  source: 'studio-buffer' | 'webspeech-fallback';
  cacheKey: string;
}

export interface ExtractionResult {
  text: string;
  sourceType: 'ocr' | 'pdf' | 'text';
  pageCount?: number;
}

import { useEffect, useRef } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { PlaybackStatus } from '../audio/audioController';
import { censorProfanity } from '../audio/profanityFilter';
import type {
  AmbienceSelection,
  CharacterRole,
  DramaScript,
  EmotionType,
  PreRenderedLine,
  ScriptLine,
  SfxTiming,
  SfxType,
  StoryAmbienceType,
} from '../types/studio';
import { WaveformVisualizer } from './WaveformVisualizer';

interface ScriptTimelinePanelProps {
  script: DramaScript | null;
  preRenderedMap: Record<string, PreRenderedLine>;
  isPreBuffering: boolean;
  preBufferProgress: number;
  preBufferLabel: string;
  playbackStatus: PlaybackStatus;
  activeLineId: string | null;
  speed: number;
  sfxVolume: number;
  ambienceSelection: AmbienceSelection;
  analyser: AnalyserNode | null;
  exportProgress: number | null;
  exportStage: string;
  revoicingLineId: string | null;
  onPlayFrom: (index: number) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onSpeedChange: (s: number) => void;
  onSfxVolumeChange: (v: number) => void;
  onAmbienceChange: (a: AmbienceSelection) => void;
  onPreviewSfx: (sfx: SfxType) => void;
  onPreviewBeep: () => void;
  onUpdateLine: (lineId: string, patch: Partial<ScriptLine>) => void;
  onRevoiceLine: (line: ScriptLine) => void;
  onDownloadMp3: () => void;
}

const ROLE_OPTIONS: Array<{ value: CharacterRole; label: string }> = [
  { value: 'narrator', label: 'Narrator' },
  { value: 'young_male', label: 'Young Male' },
  { value: 'young_female', label: 'Female' },
  { value: 'elderly', label: 'Old Man' },
  { value: 'elderly_female', label: 'Old Woman' },
  { value: 'villain', label: 'Villain' },
  { value: 'kid', label: 'Child' },
];

const EMOTION_OPTIONS: Array<{ value: EmotionType; label: string }> = [
  { value: 'calm', label: 'Calm' },
  { value: 'angry', label: 'Angry / Quarrel' },
  { value: 'laughing', label: 'Laughing / Joyful' },
  { value: 'scared', label: 'Fear' },
  { value: 'crying', label: 'Sad' },
  { value: 'whisper', label: 'Whisper' },
];

const SFX_BADGES: Array<{ value: SfxType; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'door', label: 'Door' },
  { value: 'night_wind', label: 'Night Wind' },
  { value: 'horror_scream', label: 'Scream' },
  { value: 'glass_shatter', label: 'Shatter' },
  { value: 'ghost_laugh', label: 'Ghost Laugh' },
  { value: 'thunder', label: 'Thunder' },
  { value: 'rain', label: 'Rain' },
  { value: 'footsteps', label: 'Footsteps' },
  { value: 'water_splash', label: 'Splash' },
  { value: 'laugh_sfx', label: 'Laugh' },
  { value: 'cry_sfx', label: 'Cry' },
];

const AMBIENCE_LABELS: Record<StoryAmbienceType, string> = {
  rain: 'Rain',
  night: 'Night Crickets',
  water: 'River Water',
  storm: 'Thunderstorm',
  wind: 'Wind',
  dramatic_bg: 'Dramatic Score',
};

const SPEED_OPTIONS = [0.75, 1.0, 1.25, 1.5, 1.75];

export function ScriptTimelinePanel({
  script,
  preRenderedMap,
  isPreBuffering,
  preBufferProgress,
  preBufferLabel,
  playbackStatus,
  activeLineId,
  speed,
  sfxVolume,
  ambienceSelection,
  analyser,
  exportProgress,
  exportStage,
  revoicingLineId,
  onPlayFrom,
  onPause,
  onResume,
  onStop,
  onSpeedChange,
  onSfxVolumeChange,
  onAmbienceChange,
  onPreviewSfx,
  onPreviewBeep,
  onUpdateLine,
  onRevoiceLine,
  onDownloadMp3,
}: ScriptTimelinePanelProps) {
  const lineRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (activeLineId && lineRefs.current[activeLineId]) {
      lineRefs.current[activeLineId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [activeLineId]);

  const hasLines = Boolean(script && script.lines.length > 0);
  const readyBufferCount = script
    ? script.lines.filter((l) => Boolean(preRenderedMap[l.id])).length
    : 0;
  const sfxCueCount = script ? script.lines.filter((l) => l.sfx !== 'none').length : 0;
  const censoredTotal = script
    ? script.lines.reduce((acc, l) => acc + (censorProfanity(l.text).censoredCount || 0), 0)
    : 0;
  const uniqueSpeakers = script
    ? new Set(script.lines.map((l) => l.speakerName)).size
    : 0;

  const aiAmbienceLabel = script?.storyAmbience
    ? AMBIENCE_LABELS[script.storyAmbience] || 'Dramatic Score'
    : 'AI Selected';

  return (
    <section
      id="script-timeline"
      className="flex flex-col gap-5 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]"
    >
      {/* Transport & Mixer Deck */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              02. Script Timeline &amp; Audio Deck
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Dual-layer continuous ambience + one-shot Foley cues with 192kbps Stereo MP3 export.
            </p>
          </div>

          <button
            id="audio-export"
            type="button"
            disabled={!hasLines || isPreBuffering || exportProgress !== null || readyBufferCount === 0}
            onClick={onDownloadMp3}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-700"
          >
            {exportProgress !== null ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span className="font-mono tabular-nums">Encoding {exportProgress}%</span>
              </>
            ) : (
              <>
                <Download className="h-4 w-4" />
                <span>Download MP3</span>
              </>
            )}
          </button>
        </div>

        {/* Pre-Buffering Progress Bar */}
        {isPreBuffering && (
          <div className="space-y-1.5 rounded-lg border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900/60 dark:bg-blue-950/30">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-blue-900 dark:text-blue-200">
                {preBufferLabel || 'Preparing voices & mixing studio sound...'}
              </span>
              <span className="font-mono font-semibold text-blue-700 tabular-nums dark:text-blue-300">
                {preBufferProgress}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-blue-200/70 dark:bg-slate-800">
              <div
                className="h-full bg-blue-600 transition-transform duration-150 ease-out"
                style={{ width: `${preBufferProgress}%` }}
              />
            </div>
          </div>
        )}

        {/* MP3 Export Progress Bar */}
        {exportProgress !== null && (
          <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/70">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">{exportStage}</span>
              <span className="font-mono font-semibold text-blue-600 tabular-nums dark:text-blue-400">
                {exportProgress}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className="h-full bg-blue-600 transition-transform duration-150 ease-out"
                style={{ width: `${exportProgress}%` }}
              />
            </div>
          </div>
        )}

        {/* Background Ambience Selector + Test SFX Strip + SFX Volume right above player */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/40">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="ambience-select"
              className="text-xs font-semibold text-slate-600 whitespace-nowrap dark:text-slate-300"
            >
              Background Ambience:
            </label>
            <select
              id="ambience-select"
              value={ambienceSelection}
              onChange={(e) => onAmbienceChange(e.target.value as AmbienceSelection)}
              className="min-h-[34px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="auto">
                {script?.mode === 'host' ? 'Auto (Clean Host)' : `Auto (${aiAmbienceLabel})`}
              </option>
              <option value="rain">Rain</option>
              <option value="night">Night Crickets</option>
              <option value="water">River Water</option>
              <option value="storm">Thunderstorm</option>
              <option value="wind">Wind</option>
              <option value="dramatic_bg">Dramatic Score</option>
              <option value="off">Off</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              Test SFX:
            </span>
            <button
              type="button"
              onClick={() => onPreviewSfx('rain')}
              className="min-h-[32px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-blue-500/60 hover:text-blue-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:text-blue-400"
            >
              Rain
            </button>
            <button
              type="button"
              onClick={() => onPreviewSfx('door')}
              className="min-h-[32px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-blue-500/60 hover:text-blue-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:text-blue-400"
            >
              Door
            </button>
            <button
              type="button"
              onClick={() => onPreviewSfx('thunder')}
              className="min-h-[32px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-blue-500/60 hover:text-blue-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:text-blue-400"
            >
              Thunder
            </button>
            <button
              type="button"
              onClick={onPreviewBeep}
              className="min-h-[32px] rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-amber-500/60 hover:text-amber-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:text-amber-400"
            >
              Beep
            </button>
          </div>

          <div className="flex items-center gap-2">
            {sfxVolume === 0 ? (
              <VolumeX className="h-4 w-4 text-slate-400 shrink-0" />
            ) : (
              <Volume2 className="h-4 w-4 text-slate-500 shrink-0 dark:text-slate-400" />
            )}
            <label
              htmlFor="sfx-volume"
              className="text-xs font-medium text-slate-500 whitespace-nowrap dark:text-slate-400"
            >
              SFX Vol
            </label>
            <input
              id="sfx-volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={sfxVolume}
              onChange={(e) => onSfxVolumeChange(Number(e.target.value))}
              className="h-1.5 w-20 cursor-pointer accent-blue-600"
            />
            <span className="w-9 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
              {Math.round(sfxVolume * 100)}%
            </span>
          </div>
        </div>

        {/* Transport Controls + Waveform + Speed */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-center gap-2">
            {playbackStatus === 'playing' ? (
              <button
                type="button"
                onClick={onPause}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-700 whitespace-nowrap shrink-0"
              >
                <Pause className="h-4 w-4" />
                Pause
              </button>
            ) : playbackStatus === 'paused' ? (
              <button
                type="button"
                onClick={onResume}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0"
              >
                <Play className="h-4 w-4" />
                Resume
              </button>
            ) : (
              <button
                type="button"
                disabled={isPreBuffering || readyBufferCount === 0}
                onClick={() => onPlayFrom(0)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
              >
                <Play className="h-4 w-4" />
                {isPreBuffering ? 'Buffering...' : 'Play All'}
              </button>
            )}

            <button
              type="button"
              disabled={playbackStatus === 'idle'}
              onClick={onStop}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-45 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              aria-label="Stop playback"
            >
              <Square className="h-3.5 w-3.5" />
              Stop
            </button>
          </div>

          <WaveformVisualizer analyser={analyser} status={playbackStatus} />

          <div className="flex items-center gap-2">
            <label
              htmlFor="speed-select"
              className="text-xs font-medium text-slate-500 whitespace-nowrap dark:text-slate-400"
            >
              Speed
            </label>
            <select
              id="speed-select"
              value={speed}
              onChange={(e) => onSpeedChange(Number(e.target.value))}
              className="min-h-[36px] rounded-md border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {SPEED_OPTIONS.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}x
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Script Empty State or Timeline */}
      {!hasLines || !script ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/50 p-8 text-center dark:border-slate-800 dark:bg-slate-900/30">
          <h3 className="font-display text-base font-semibold text-slate-800 dark:text-slate-200">
            No Script Generated Yet
          </h3>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-500 dark:text-slate-400">
            Paste a story, capture a page photo, or upload a PDF on the left, then generate to pre-render studio voices, continuous ambience, and Foley SFX.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Episode Header & Unboxed Metadata */}
          <div className="space-y-1">
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              {script.title}
            </h3>
            {script.summary && (
              <p className="text-sm text-slate-600 dark:text-slate-300">{script.summary}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              <span>{script.lines.length} Lines</span>
              <span aria-hidden="true">·</span>
              <span>{uniqueSpeakers} {uniqueSpeakers === 1 ? 'Voice' : 'Characters'}</span>
              <span aria-hidden="true">·</span>
              <span>Ambience: {aiAmbienceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{sfxCueCount} Action Cues</span>
              {censoredTotal > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400">
                    {censoredTotal} Profanity Beep{censoredTotal > 1 ? 's' : ''}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Interactive Timeline Rows */}
          <div className="max-h-[580px] space-y-3 overflow-y-auto pr-1">
            {script.lines.map((line, index) => {
              const isActive = activeLineId === line.id;
              const censor = censorProfanity(line.text);
              const pre = preRenderedMap[line.id];
              const isRevoicing = revoicingLineId === line.id;

              return (
                <div
                  key={line.id}
                  ref={(el) => {
                    lineRefs.current[line.id] = el;
                  }}
                  className={`rounded-lg border p-4 transition-colors ${
                    isActive
                      ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30 dark:border-blue-500/80 dark:bg-blue-950/30'
                      : 'border-slate-200 bg-slate-50/40 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900/40 dark:hover:border-slate-700'
                  }`}
                >
                  {/* Line Controls Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-400 tabular-nums">
                        {String(index + 1).padStart(2, '0')}
                      </span>

                      <input
                        type="text"
                        value={line.speakerName}
                        onChange={(e) => onUpdateLine(line.id, { speakerName: e.target.value })}
                        aria-label={`Speaker name for line ${index + 1}`}
                        className="w-28 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      />

                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>

                      <select
                        value={line.role}
                        onChange={(e) => onUpdateLine(line.id, { role: e.target.value as CharacterRole })}
                        aria-label={`Voice profile for line ${index + 1}`}
                        className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>

                      <select
                        value={line.emotion === 'shy' ? 'whisper' : line.emotion}
                        onChange={(e) => onUpdateLine(line.id, { emotion: e.target.value as EmotionType })}
                        aria-label={`Emotion for line ${index + 1}`}
                        className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {EMOTION_OPTIONS.map((em) => (
                          <option key={em.value} value={em.value}>
                            {em.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {line.sfx !== 'none' && (
                      <div className="flex items-center gap-1.5">
                        <select
                          value={line.sfxTiming}
                          onChange={(e) =>
                            onUpdateLine(line.id, { sfxTiming: e.target.value as SfxTiming })
                          }
                          aria-label={`SFX timing for line ${index + 1}`}
                          className="rounded border border-slate-200 bg-white px-1.5 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          <option value="before">Before</option>
                          <option value="during">During</option>
                          <option value="after">After</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => onPreviewSfx(line.sfx)}
                          title="Preview line SFX"
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 transition-colors hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:text-blue-400"
                          aria-label={`Preview ${line.sfx} sound effect`}
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Clickable One-Shot Action SFX Badges */}
                  <div className="mb-2.5 flex flex-wrap items-center gap-1">
                    <span className="mr-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                      Action Cue:
                    </span>
                    {SFX_BADGES.map((badge) => {
                      const selected = line.sfx === badge.value;
                      return (
                        <button
                          key={badge.value}
                          type="button"
                          onClick={() => onUpdateLine(line.id, { sfx: badge.value })}
                          className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                            selected
                              ? 'bg-blue-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          {badge.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Editable Dialogue Text */}
                  <textarea
                    value={line.text}
                    onChange={(e) => onUpdateLine(line.id, { text: e.target.value })}
                    rows={Math.max(2, Math.ceil(line.text.length / 72))}
                    className="w-full resize-none rounded-md border border-slate-200/80 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-100"
                  />

                  {/* Line Footer */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      {censor.hasProfanity ? (
                        <span className="font-medium text-amber-600 dark:text-amber-400">
                          Censored preview: &ldquo;{censor.maskedText}&rdquo; (1000Hz Beep)
                        </span>
                      ) : pre?.source === 'studio-buffer' ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          44.1kHz Gemini AI Studio Audio Ready
                        </span>
                      ) : pre?.source === 'browser-tts' ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Studio Foley + Live Voice Ready
                        </span>
                      ) : (
                        <span>Pending Pre-Buffer</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isRevoicing || isPreBuffering}
                        onClick={() => onRevoiceLine(line)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRevoicing ? 'animate-spin' : ''}`} />
                        {isRevoicing ? 'Voicing...' : 'Re-voice'}
                      </button>

                      <button
                        type="button"
                        disabled={isPreBuffering || !pre}
                        onClick={() => onPlayFrom(index)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap shrink-0 dark:bg-blue-600 dark:hover:bg-blue-700"
                      >
                        <Play className="h-3 w-3" />
                        Play Here
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

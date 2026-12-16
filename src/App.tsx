import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, Moon, Sun, X } from 'lucide-react';
import { StudioAudioController, type PlaybackStatus } from './audio/audioController';
import { exportDramaToMp3 } from './audio/mp3Exporter';
import {
  getCachedSfxBuffer,
  preRenderFullProduction,
  preRenderSingleLine,
} from './audio/preRenderer';
import { InputPanel } from './components/InputPanel';
import { ScriptTimelinePanel } from './components/ScriptTimelinePanel';
import { SAMPLE_STORIES } from './data/sampleStories';
import type {
  AmbienceSelection,
  DramaScript,
  OutputLanguage,
  PreRenderedLine,
  ReadingMode,
  ScriptLine,
  SfxType,
} from './types/studio';
import { detectTextLanguage } from './utils/languageDetect';
import { generateDramaScript } from './utils/studioApi';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('jit-studio-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('jit-studio-theme', theme);
  }, [theme]);

  // Input & Production State
  const [sourceText, setSourceText] = useState<string>(SAMPLE_STORIES[0].text);
  const [language, setLanguage] = useState<OutputLanguage>('bn');
  const [isLanguageAutoMatched, setIsLanguageAutoMatched] = useState<boolean>(true);
  const manualLangOverrideRef = useRef<boolean>(false);
  const [mode, setMode] = useState<ReadingMode>('drama');

  const [script, setScript] = useState<DramaScript | null>(null);
  const [preRenderedMap, setPreRenderedMap] = useState<Record<string, PreRenderedLine>>({});
  const generationRunRef = useRef<number>(0);

  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState('');
  const [isPreBuffering, setIsPreBuffering] = useState(false);
  const [preBufferProgress, setPreBufferProgress] = useState(0);
  const [preBufferLabel, setPreBufferLabel] = useState('');
  const [revoicingLineId, setRevoicingLineId] = useState<string | null>(null);

  // Playback & Mixer State (Default SFX Volume = 75%, Ambience = Auto AI Selected)
  const [playbackStatus, setPlaybackStatus] = useState<PlaybackStatus>('idle');
  const [activeLineId, setActiveLineId] = useState<string | null>(null);
  const [speed, setSpeed] = useState<number>(1.0);
  const [sfxVolume, setSfxVolume] = useState<number>(0.75);
  const [ambienceSelection, setAmbienceSelection] = useState<AmbienceSelection>('auto');

  // Export & Feedback State
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [exportStage, setExportStage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const controllerRef = useRef<StudioAudioController | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = new StudioAudioController({
      onStatusChange: (status) => setPlaybackStatus(status),
      onActiveLineChange: (lineId) => setActiveLineId(lineId),
      onFinish: () => {
        setActiveLineId(null);
      },
      onError: (msg) => setErrorMsg(msg),
    });
  }

  useEffect(() => {
    return () => {
      controllerRef.current?.stop();
    };
  }, []);

  const handleSourceTextChange = (val: string, isNewImport = false) => {
    setSourceText(val);
    if (isNewImport || !val.trim()) {
      manualLangOverrideRef.current = false;
    }
    if (!manualLangOverrideRef.current && val.trim().length >= 3) {
      const detected = detectTextLanguage(val);
      setLanguage(detected);
      setIsLanguageAutoMatched(true);
    }
  };

  const handleLanguageChange = (lang: OutputLanguage, isManual = true) => {
    setLanguage(lang);
    if (isManual) {
      manualLangOverrideRef.current = true;
      setIsLanguageAutoMatched(false);
    } else {
      manualLangOverrideRef.current = false;
      setIsLanguageAutoMatched(true);
    }
  };

  const handleSpeedChange = (newSpeed: number) => {
    setSpeed(newSpeed);
    controllerRef.current?.setSpeed(newSpeed);
  };

  const handleSfxVolumeChange = (newVol: number) => {
    setSfxVolume(newVol);
    controllerRef.current?.setSfxVolume(newVol);
  };

  const handleAmbienceChange = (newSel: AmbienceSelection) => {
    setAmbienceSelection(newSel);
    if (script) {
      void controllerRef.current?.switchAmbienceLive(
        newSel,
        script.storyAmbience || 'dramatic_bg',
        script.mode
      );
    }
  };

  const handleGenerateProduction = async () => {
    if (!sourceText.trim()) {
      setErrorMsg('Please enter, paste, or extract text first.');
      return;
    }

    controllerRef.current?.stop();
    const runId = ++generationRunRef.current;

    setPreRenderedMap({});
    setErrorMsg(null);
    setNoticeMsg(null);
    setIsGenerating(true);
    setIsPreBuffering(true);
    setPreBufferProgress(4);
    setPreBufferLabel('Directing script, ambience & Foley cues...');
    setGenerationStatus('Preparing studio script...');

    try {
      const decodeCtx = await controllerRef.current!.unlockContext();

      const { script: generatedScript, usedLocalFallback } = await generateDramaScript(
        sourceText,
        language,
        mode
      );
      if (runId !== generationRunRef.current) return;

      setScript(generatedScript);
      setPreBufferProgress(14);

      const { renderedMap, failedCount, firstErrorReason } = await preRenderFullProduction(
        generatedScript.lines,
        generatedScript.storyAmbience || 'dramatic_bg',
        generatedScript.language,
        generatedScript.mode,
        decodeCtx,
        (pct, label) => {
          if (runId === generationRunRef.current) {
            setPreBufferProgress(pct);
            setPreBufferLabel(label);
            setGenerationStatus(label);
          }
        }
      );

      if (runId !== generationRunRef.current) return;

      setPreRenderedMap(renderedMap);

      if (failedCount > 0) {
        setErrorMsg(
          firstErrorReason ||
            `Gemini voice synthesis failed on ${failedCount} line(s). Click Re-voice to retry.`
        );
      } else if (usedLocalFallback) {
        setNoticeMsg(
          'Script directed locally and all 44.1kHz Gemini AI voices + ambience are pre-rendered. Click Play All or Download MP3.'
        );
      } else {
        setNoticeMsg(
          'Studio production 100% pre-buffered with Gemini AI voices, continuous story ambience, and Foley cues. Click Play All or Download MP3.'
        );
      }
    } catch (err) {
      if (runId === generationRunRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to generate radio drama production.');
      }
    } finally {
      if (runId === generationRunRef.current) {
        setIsGenerating(false);
        setIsPreBuffering(false);
        setGenerationStatus('');
      }
    }
  };

  const handlePlayFrom = async (startIndex: number) => {
    if (!script || script.lines.length === 0 || isPreBuffering) return;
    setErrorMsg(null);
    await controllerRef.current?.unlockContext();
    await controllerRef.current?.playPreRenderedQueue(
      script.lines,
      preRenderedMap,
      script.language,
      ambienceSelection,
      script.storyAmbience || 'dramatic_bg',
      script.mode,
      startIndex
    );
  };

  const handlePause = () => controllerRef.current?.pause();
  const handleResume = async () => {
    await controllerRef.current?.unlockContext();
    await controllerRef.current?.resume();
  };
  const handleStop = () => controllerRef.current?.stop();
  const handlePreviewSfx = async (sfx: SfxType) => {
    await controllerRef.current?.unlockContext();
    await controllerRef.current?.previewSfx(sfx);
  };
  const handlePreviewBeep = async () => {
    await controllerRef.current?.unlockContext();
    await controllerRef.current?.previewBeep();
  };

  const handleUpdateLine = (lineId: string, patch: Partial<ScriptLine>) => {
    setScript((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        lines: prev.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l)),
      };
    });

    if (patch.sfx !== undefined) {
      void (async () => {
        const newSfxBuf = await getCachedSfxBuffer(patch.sfx!, 2.6);
        setPreRenderedMap((prev) => {
          const existing = prev[lineId];
          if (!existing) return prev;
          return {
            ...prev,
            [lineId]: {
              ...existing,
              sfxBuffer: newSfxBuf,
            },
          };
        });
      })();
    }
  };

  const handleRevoiceLine = async (line: ScriptLine) => {
    if (!script) return;
    setRevoicingLineId(line.id);
    setErrorMsg(null);
    try {
      const decodeCtx = await controllerRef.current!.unlockContext();
      const rendered = await preRenderSingleLine(line, script.language, script.mode, decodeCtx);
      setPreRenderedMap((prev) => ({ ...prev, [line.id]: rendered }));
      if (rendered.source === 'error') {
        setErrorMsg(rendered.errorReason || 'Could not re-synthesize line with Gemini TTS.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not re-synthesize line.');
    } finally {
      setRevoicingLineId(null);
    }
  };

  const handleDownloadMp3 = async () => {
    if (!script || script.lines.length === 0 || isPreBuffering) {
      setErrorMsg('Generate and pre-buffer a production first before exporting MP3.');
      return;
    }

    const readyCount = script.lines.filter(
      (l) => preRenderedMap[l.id]?.source === 'studio-buffer'
    ).length;

    if (readyCount === 0) {
      setErrorMsg(
        'No synthesized studio voice buffers are ready yet. Click Re-voice on lines to synthesize Gemini audio.'
      );
      return;
    }

    setErrorMsg(null);
    setNoticeMsg(null);
    setExportProgress(2);
    setExportStage('Preparing dual-layer 44.1kHz Stereo mix...');

    try {
      const mp3Blob = await exportDramaToMp3(script.lines, preRenderedMap, {
        speed,
        sfxVolume,
        ambienceSelection,
        storyDefaultAmbience: script.storyAmbience || 'dramatic_bg',
        mode: script.mode,
        onProgress: (pct, stage) => {
          setExportProgress(pct);
          setExportStage(stage);
        },
      });

      const safeTitle = (script.title || 'jit-radio-drama')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);

      const url = URL.createObjectURL(mp3Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeTitle || 'jit-voice-studio'}-${Date.now()}.mp3`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);

      setNoticeMsg('192kbps Stereo MP3 exported with full background ambience and Foley SFX.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to encode MP3 file.');
    } finally {
      setTimeout(() => {
        setExportProgress(null);
        setExportStage('');
      }, 650);
    }
  };

  const canExport = Boolean(
    script &&
      script.lines.length > 0 &&
      !isPreBuffering &&
      script.lines.some((l) => preRenderedMap[l.id]?.source === 'studio-buffer') &&
      exportProgress === null
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-[#090D16] dark:text-slate-100">
      {/* Top Bar Contract: 3 clean zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs dark:border-slate-800/90 dark:bg-[#0B101B]/95">
        <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-white"
          >
            JIT Voice Studio
          </a>

          <nav
            aria-label="Studio Sections"
            className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex dark:text-slate-300"
          >
            <a
              href="#input-source"
              className="transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0 dark:hover:text-white"
            >
              Input Source
            </a>
            <a
              href="#voice-mode"
              className="transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0 dark:hover:text-white"
            >
              Voice &amp; Mode
            </a>
            <a
              href="#script-timeline"
              className="transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0 dark:hover:text-white"
            >
              Script Timeline
            </a>
            <a
              href="#audio-export"
              className="transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0 dark:hover:text-white"
            >
              Audio Export
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              disabled={!canExport}
              onClick={() => void handleDownloadMp3()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportProgress !== null ? `${exportProgress}%` : 'Download MP3'}</span>
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-[1360px] px-4 py-6 sm:px-6 lg:py-8">
        <div className="mb-6 flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end dark:border-slate-800">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 text-balance sm:text-3xl dark:text-white">
              JIT Radio Drama &amp; AI Voice Studio
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              JIT Computer Training Institute · 44.1kHz Stereo Pre-Buffered Radio Drama, Continuous Ambience &amp; 192kbps MP3 Studio
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              01. Extract · 02. Pre-Buffer · 03. Export
            </span>
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5" />
                  <span>Light Theme</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5" />
                  <span>Dark Theme</span>
                </>
              )}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mb-5 flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="rounded p-1 text-red-600 hover:bg-red-100 dark:text-red-300 dark:hover:bg-red-900/50"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            className="mb-5 flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{noticeMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setNoticeMsg(null)}
              className="rounded p-1 text-emerald-600 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/50"
              aria-label="Dismiss notice"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <InputPanel
              sourceText={sourceText}
              onSourceTextChange={handleSourceTextChange}
              language={language}
              isLanguageAutoMatched={isLanguageAutoMatched}
              onLanguageChange={handleLanguageChange}
              mode={mode}
              onModeChange={setMode}
              onGenerate={() => void handleGenerateProduction()}
              isGenerating={isGenerating}
              generationStatus={generationStatus}
              onError={setErrorMsg}
            />
          </div>

          <div className="lg:col-span-7">
            <ScriptTimelinePanel
              script={script}
              preRenderedMap={preRenderedMap}
              isPreBuffering={isPreBuffering}
              preBufferProgress={preBufferProgress}
              preBufferLabel={preBufferLabel}
              playbackStatus={playbackStatus}
              activeLineId={activeLineId}
              speed={speed}
              sfxVolume={sfxVolume}
              ambienceSelection={ambienceSelection}
              analyser={controllerRef.current?.getAnalyser() ?? null}
              exportProgress={exportProgress}
              exportStage={exportStage}
              revoicingLineId={revoicingLineId}
              onPlayFrom={handlePlayFrom}
              onPause={handlePause}
              onResume={handleResume}
              onStop={handleStop}
              onSpeedChange={handleSpeedChange}
              onSfxVolumeChange={handleSfxVolumeChange}
              onAmbienceChange={handleAmbienceChange}
              onPreviewSfx={handlePreviewSfx}
              onPreviewBeep={handlePreviewBeep}
              onUpdateLine={handleUpdateLine}
              onRevoiceLine={(line) => void handleRevoiceLine(line)}
              onDownloadMp3={() => void handleDownloadMp3()}
            />
          </div>
        </div>
      </main>

      <footer className="mt-10 border-t border-slate-200 py-5 dark:border-slate-800">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-3 px-4 text-xs text-slate-500 sm:px-6 dark:text-slate-400">
          <span>JIT Computer Training Institute · JIT Radio Drama &amp; AI Voice Studio</span>
          <span>44.1kHz Stereo · Bengali · Hindi · English Audio Production</span>
        </div>
      </footer>
    </div>
  );
}

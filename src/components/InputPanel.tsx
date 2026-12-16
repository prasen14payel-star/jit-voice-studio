import { useRef, useState } from 'react';
import {
  Camera,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Radio,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import type { OutputLanguage, ReadingMode } from '../types/studio';
import { SAMPLE_STORIES } from '../data/sampleStories';
import { extractPdfRange, loadPdfDocument, type LoadedPdf } from '../utils/pdfExtractor';
import { formatStudioText, runVisionOcr } from '../utils/studioApi';
import { CameraCaptureModal } from './CameraCaptureModal';

type InputTab = 'text' | 'ocr' | 'pdf';

interface InputPanelProps {
  sourceText: string;
  onSourceTextChange: (val: string, isNewImport?: boolean) => void;
  language: OutputLanguage;
  isLanguageAutoMatched: boolean;
  onLanguageChange: (lang: OutputLanguage, isManual?: boolean) => void;
  mode: ReadingMode;
  onModeChange: (mode: ReadingMode) => void;
  onGenerate: () => void;
  isGenerating: boolean;
  generationStatus: string;
  onError: (msg: string | null) => void;
}

export function InputPanel({
  sourceText,
  onSourceTextChange,
  language,
  isLanguageAutoMatched,
  onLanguageChange,
  mode,
  onModeChange,
  onGenerate,
  isGenerating,
  generationStatus,
  onError,
}: InputPanelProps) {
  const [activeTab, setActiveTab] = useState<InputTab>('text');

  // OCR State
  const [ocrPreviewUrl, setOcrPreviewUrl] = useState<string | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // PDF State
  const [loadedPdf, setLoadedPdf] = useState<LoadedPdf | null>(null);
  const [pdfScope, setPdfScope] = useState<'all' | 'range'>('all');
  const [pageFrom, setPageFrom] = useState(1);
  const [pageTo, setPageTo] = useState(1);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfStatus, setPdfStatus] = useState('');
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  // Clean / Summary State
  const [formatAction, setFormatAction] = useState<'clean' | 'summary' | null>(null);

  const handleImageFile = async (file: File) => {
    onError(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      onError('Please upload a JPG, PNG, or WEBP image.');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      onError('Image file must be under 12 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      setOcrPreviewUrl(dataUrl);
      await executeVisionOcr(dataUrl, file.type);
    };
    reader.readAsDataURL(file);
  };

  const executeVisionOcr = async (dataUrl: string, mimeType = 'image/jpeg') => {
    setOcrLoading(true);
    onError(null);
    try {
      const extracted = await runVisionOcr(dataUrl, mimeType);
      onSourceTextChange(extracted, true);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to extract text from image.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleCameraCapture = async (dataUrl: string) => {
    setOcrPreviewUrl(dataUrl);
    await executeVisionOcr(dataUrl, 'image/jpeg');
  };

  const handlePdfFile = async (file: File) => {
    onError(null);
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      onError('Please upload a valid .pdf document.');
      return;
    }
    setPdfLoading(true);
    setPdfStatus('Loading PDF structure...');
    try {
      const pdf = await loadPdfDocument(file);
      setLoadedPdf(pdf);
      setPageFrom(1);
      setPageTo(pdf.pageCount);
      setPdfScope('all');
      setPdfStatus(`Loaded ${pdf.pageCount} page${pdf.pageCount === 1 ? '' : 's'}. Ready to extract.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not read PDF file.');
    } finally {
      setPdfLoading(false);
    }
  };

  const handleExtractPdf = async () => {
    if (!loadedPdf) return;
    onError(null);
    const start = pdfScope === 'all' ? 1 : Math.max(1, Math.min(pageFrom, loadedPdf.pageCount));
    const end = pdfScope === 'all' ? loadedPdf.pageCount : Math.max(start, Math.min(pageTo, loadedPdf.pageCount));

    setPdfLoading(true);
    try {
      const result = await extractPdfRange(loadedPdf.doc, start, end, (cur, tot, msg) => {
        setPdfStatus(`${msg} (${cur}/${tot})`);
      });
      if (!result.text.trim()) {
        onError('No readable text found in the selected PDF pages.');
      } else {
        onSourceTextChange(result.text, true);
        setPdfStatus(
          result.ocrPages > 0
            ? `Extracted pages ${start}–${end} (${result.ocrPages} scanned page${result.ocrPages > 1 ? 's' : ''} via Vision OCR).`
            : `Extracted pages ${start}–${end} cleanly.`
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to extract PDF content.');
    } finally {
      setPdfLoading(false);
    }
  };

  const handleFormatHelper = async (action: 'clean' | 'summary') => {
    if (!sourceText.trim()) {
      onError('Enter or extract some text first before formatting or summarizing.');
      return;
    }
    onError(null);
    setFormatAction(action);
    try {
      const updated = await formatStudioText(sourceText, action, language);
      onSourceTextChange(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to process text.');
    } finally {
      setFormatAction(null);
    }
  };

  const wordCount = sourceText.trim() ? sourceText.trim().split(/\s+/).length : 0;

  return (
    <section
      id="input-source"
      className="flex flex-col gap-5 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]"
    >
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            01. Source Input &amp; Direction
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Extract from photos, scanned or text PDFs, or paste a story directly.
          </p>
        </div>
      </div>

      {/* 3 Input Tabs */}
      <div
        className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900"
        role="tablist"
        aria-label="Source input method"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'text'}
          onClick={() => setActiveTab('text')}
          className={`flex min-h-[40px] items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'text'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <FileText className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Paste Story</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ocr'}
          onClick={() => setActiveTab('ocr')}
          className={`flex min-h-[40px] items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'ocr'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Photo / OCR</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pdf'}
          onClick={() => setActiveTab('pdf')}
          className={`flex min-h-[40px] items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            activeTab === 'pdf'
              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <Upload className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">PDF Upload</span>
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === 'text' && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Load Sample Story:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {SAMPLE_STORIES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  onSourceTextChange(s.text, true);
                  onLanguageChange(s.language, false);
                  onError(null);
                }}
                className="min-h-[34px] rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-blue-500/50 hover:text-blue-600 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300 dark:hover:text-blue-400"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'ocr' && (
        <div className="space-y-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-900/40">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImageFile(file);
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              Upload a book page, screenshot (JPG, PNG, WEBP), or snap with your camera.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={ocrLoading}
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Image
              </button>
              <button
                type="button"
                disabled={ocrLoading}
                onClick={() => setCameraOpen(true)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Camera className="h-3.5 w-3.5" />
                Use Camera
              </button>
            </div>
          </div>

          {ocrLoading && (
            <div className="flex items-center gap-2 text-xs font-medium text-blue-600 dark:text-blue-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Extracting Bengali / Hindi / English text with Gemini Vision OCR...
            </div>
          )}

          {ocrPreviewUrl && (
            <div className="flex items-center gap-3 pt-1">
              <img
                src={ocrPreviewUrl}
                alt="Uploaded OCR source"
                className="h-16 w-24 rounded-md border border-slate-200 object-cover dark:border-slate-700"
              />
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Extracted text has been loaded into the editor below.
              </span>
            </div>
          )}
        </div>
      )}

      {activeTab === 'pdf' && (
        <div className="space-y-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-900/40">
          <input
            ref={pdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handlePdfFile(file);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              {loadedPdf ? (
                <span>
                  <strong className="font-semibold text-slate-900 dark:text-slate-100">
                    {loadedPdf.fileName}
                  </strong>{' '}
                  · <span className="font-mono tabular-nums">{loadedPdf.pageCount} pages</span>
                </span>
              ) : (
                'Upload any text or scanned PDF (auto Vision OCR fallback included).'
              )}
            </div>
            <button
              type="button"
              disabled={pdfLoading}
              onClick={() => pdfInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <Upload className="h-3.5 w-3.5" />
              {loadedPdf ? 'Change PDF' : 'Select PDF'}
            </button>
          </div>

          {loadedPdf && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-md bg-slate-200/70 p-0.5 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setPdfScope('all')}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      pdfScope === 'all'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    All Pages
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfScope('range')}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      pdfScope === 'range'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Page Range
                  </button>
                </div>

                {pdfScope === 'range' && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <label className="text-slate-500 dark:text-slate-400">From</label>
                    <input
                      type="number"
                      min={1}
                      max={loadedPdf.pageCount}
                      value={pageFrom}
                      onChange={(e) => setPageFrom(Math.max(1, Number(e.target.value) || 1))}
                      className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    />
                    <label className="text-slate-500 dark:text-slate-400">To</label>
                    <input
                      type="number"
                      min={pageFrom}
                      max={loadedPdf.pageCount}
                      value={pageTo}
                      onChange={(e) =>
                        setPageTo(Math.min(loadedPdf.pageCount, Math.max(pageFrom, Number(e.target.value) || pageFrom)))
                      }
                      className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    />
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={pdfLoading}
                onClick={handleExtractPdf}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {pdfLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Extract Pages
              </button>
            </div>
          )}

          {pdfStatus && (
            <p className="text-xs text-slate-600 dark:text-slate-400">{pdfStatus}</p>
          )}
        </div>
      )}

      {/* Editable Source Text Area + 1-click Clean Formatting / Smart Summary */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={formatAction !== null || !sourceText.trim()}
              onClick={() => void handleFormatHelper('clean')}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {formatAction === 'clean' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              Clean Formatting
            </button>
            <button
              type="button"
              disabled={formatAction !== null || !sourceText.trim()}
              onClick={() => void handleFormatHelper('summary')}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {formatAction === 'summary' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Smart Summary
            </button>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {wordCount} words · {sourceText.length} chars
          </span>
        </div>

        <textarea
          value={sourceText}
          onChange={(e) => onSourceTextChange(e.target.value)}
          rows={9}
          placeholder="Paste your story, dialogue, article, or extracted text here in Bengali, Hindi, or English..."
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-slate-950"
        />
      </div>

      {/* Output Language & Reading Mode Controls */}
      <div id="voice-mode" className="grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2 dark:border-slate-800">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Spoken Output Language
            </label>
            <span className="text-[11px] text-slate-400 dark:text-slate-500">
              {isLanguageAutoMatched ? 'Auto-matched' : 'Manual'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
            {(
              [
                { id: 'bn', label: 'বাংলা' },
                { id: 'hi', label: 'हिंदी' },
                { id: 'en', label: 'English' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onLanguageChange(opt.id, true)}
                className={`min-h-[38px] rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  language === opt.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Studio Reading Mode
          </label>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => onModeChange('host')}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'host'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Mic className="h-3.5 w-3.5 shrink-0" />
              Host Mode
            </button>
            <button
              type="button"
              onClick={() => onModeChange('drama')}
              className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'drama'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Radio className="h-3.5 w-3.5 shrink-0" />
              Radio Drama
            </button>
          </div>
        </div>
      </div>

      {/* Primary Generate Action */}
      <div className="flex flex-col gap-2 pt-1">
        <button
          type="button"
          disabled={isGenerating || !sourceText.trim()}
          onClick={onGenerate}
          className="flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
        >
          {isGenerating ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{generationStatus || 'Generating Studio Audio...'}</span>
            </>
          ) : (
            <>
              <Radio className="h-4 w-4" />
              <span>
                {mode === 'drama' ? 'Direct Radio Drama & Voices' : 'Produce Host Narration'}
              </span>
            </>
          )}
        </button>
        {isGenerating && generationStatus && (
          <p className="text-center text-xs text-slate-500 dark:text-slate-400">
            {generationStatus}
          </p>
        )}
      </div>

      <CameraCaptureModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(url) => void handleCameraCapture(url)}
      />
    </section>
  );
}

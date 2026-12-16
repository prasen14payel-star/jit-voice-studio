import { censorProfanity } from '../audio/profanityFilter';
import type {
  DramaScript,
  OutputLanguage,
  ReadingMode,
} from '../types/studio';
import { buildRuleBasedScript } from './ruleBasedParser';

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed with status ${res.status}`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data as T;
}

export async function runVisionOcr(
  imageBase64: string,
  mimeType: string,
  hint?: string
): Promise<string> {
  const res = await postJson<{ text: string }>('/api/ocr', { imageBase64, mimeType, hint });
  return res.text;
}

export async function formatStudioText(
  text: string,
  action: 'clean' | 'summary',
  language: OutputLanguage
): Promise<string> {
  const res = await postJson<{ text: string }>('/api/format', { text, action, language });
  return res.text;
}

export async function generateDramaScript(
  text: string,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<{ script: DramaScript; usedLocalFallback: boolean }> {
  try {
    const script = await postJson<DramaScript>('/api/script', { text, language, mode });
    const censoredLines = script.lines.map((line) => {
      const censored = censorProfanity(line.text);
      return {
        ...line,
        hasProfanity: censored.hasProfanity,
        censoredCount: censored.censoredCount,
      };
    });
    return {
      script: {
        ...script,
        lines: censoredLines,
      },
      usedLocalFallback: false,
    };
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 400 || status === 403) {
      throw err;
    }
    return {
      script: buildRuleBasedScript(text, language, mode),
      usedLocalFallback: true,
    };
  }
}

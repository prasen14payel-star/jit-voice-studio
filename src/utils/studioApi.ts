import { censorProfanity } from '../audio/profanityFilter';
import type {
  DramaScript,
  OutputLanguage,
  ReadingMode,
  ScriptLine,
  SfxType,
} from '../types/studio';
import { buildRuleBasedScript } from './ruleBasedParser';
import {
  classifySfxDescription,
  isInvalidSfxSpeakerName,
  splitTextAndWrittenSfx,
  stripWrittenSfxTags,
} from './sfxCueParser';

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

function sanitizeAiScriptLines(lines: ScriptLine[]): ScriptLine[] {
  const cleanLines: ScriptLine[] = [];
  let pendingSfx: SfxType[] = [];

  for (const line of lines) {
    const blocks = splitTextAndWrittenSfx(line.text);
    const extractedFromText: SfxType[] = [];
    for (const b of blocks) {
      if (b.type === 'sfx') {
        extractedFromText.push(...b.sfxList);
      }
    }

    const cleanText = stripWrittenSfxTags(line.text);
    if (isInvalidSfxSpeakerName(line.speakerName) || !cleanText) {
      if (extractedFromText.length > 0) {
        pendingSfx.push(...extractedFromText);
      } else if (line.sfx !== 'none') {
        pendingSfx.push(line.sfx);
      } else {
        pendingSfx.push(...classifySfxDescription(`${line.speakerName} ${line.text}`));
      }
      continue;
    }

    const combinedIncoming = [...pendingSfx, ...extractedFromText];
    pendingSfx = [];

    let primarySfx = line.sfx;
    const extraSfx: SfxType[] = [...(line.extraSfx ?? [])];
    if (combinedIncoming.length > 0) {
      const merged = [...combinedIncoming];
      if (primarySfx !== 'none' && !merged.includes(primarySfx)) {
        merged.push(primarySfx);
      }
      primarySfx = merged[0];
      extraSfx.unshift(...merged.slice(1));
    }

    const censored = censorProfanity(cleanText);
    cleanLines.push({
      ...line,
      text: cleanText,
      sfx: primarySfx,
      ...(extraSfx.length > 0 ? { extraSfx } : {}),
      hasProfanity: censored.hasProfanity,
      censoredCount: censored.censoredCount,
    });
  }

  if (pendingSfx.length > 0 && cleanLines.length > 0) {
    const last = cleanLines[cleanLines.length - 1];
    last.trailingSfx = [...(last.trailingSfx ?? []), ...pendingSfx];
  }

  return cleanLines;
}

export async function generateDramaScript(
  text: string,
  language: OutputLanguage,
  mode: ReadingMode
): Promise<{ script: DramaScript; usedLocalFallback: boolean }> {
  if (mode === 'host') {
    return {
      script: buildRuleBasedScript(text, language, 'host'),
      usedLocalFallback: false,
    };
  }

  try {
    const script = await postJson<DramaScript>('/api/script', { text, language, mode });
    const sanitizedLines = sanitizeAiScriptLines(script.lines);
    if (sanitizedLines.length === 0) {
      return {
        script: buildRuleBasedScript(text, language, mode),
        usedLocalFallback: true,
      };
    }
    return {
      script: {
        ...script,
        lines: sanitizedLines,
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

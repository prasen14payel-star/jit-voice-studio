import type { OutputLanguage } from '../types/studio';

export function detectTextLanguage(text: string): OutputLanguage {
  const sample = text.slice(0, 3000);
  let bnCount = 0;
  let hiCount = 0;
  let enCount = 0;

  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code >= 0x0980 && code <= 0x09ff) {
      bnCount++;
    } else if (code >= 0x0900 && code <= 0x097f) {
      hiCount++;
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      enCount++;
    }
  }

  if (bnCount >= 3 && bnCount >= hiCount) return 'bn';
  if (hiCount >= 3 && hiCount > bnCount) return 'hi';
  if (enCount > 0) return 'en';
  return 'en';
}

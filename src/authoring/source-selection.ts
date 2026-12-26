import type { SourceRange } from '@rhemlet/engine';
import type { AuthorBinding } from '../contracts/authoring';

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

/** A diagnostic, jump or fix must map to the same raw span after CM's LF conversion. */
export function isSourceRange(source: string, range: SourceRange): boolean {
  const boundary = (at: number) => {
    if (!Number.isSafeInteger(at) || at < 0 || at > source.length) return false;
    if (at === 0 || at === source.length) return true;
    const before = source.charCodeAt(at - 1), after = source.charCodeAt(at);
    return !(before === 13 && after === 10)
      && !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
  };
  return !!range && range.start <= range.end && boundary(range.start) && boundary(range.end);
}

interface CaretBinding { binding: AuthorBinding; role: 'declaration' | 'reference' }

export function bindingAtOffset(bindings: AuthorBinding[], offset: number): CaretBinding | null {
  let best: CaretBinding | null = null;
  let bestSize = Infinity;
  const consider = (binding: AuthorBinding, range: SourceRange, role: CaretBinding['role']) => {
    if (!(offset >= range.start && offset <= range.end)) return;
    const size = range.end - range.start;
    if (size >= bestSize) return;
    bestSize = size;
    best = { binding, role };
  };
  for (const binding of bindings) {
    for (const range of binding.declarations) consider(binding, range, 'declaration');
    for (const range of binding.references) consider(binding, range, 'reference');
  }
  return best;
}

/** Maps a caret through a conservative source rewrite (formatting). */
export function mapOffsetAcrossSources(before: string, after: string, offset: number): number {
  const clamped = clamp(offset, 0, before.length), limit = Math.min(before.length, after.length);
  let prefix = 0, suffix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix += 1;
  if (clamped <= prefix) return clamped;
  while (suffix < limit - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const oldSuffixStart = before.length - suffix;
  if (clamped >= oldSuffixStart) return after.length - suffix + (clamped - oldSuffixStart);
  const oldMiddle = oldSuffixStart - prefix;
  return oldMiddle <= 0 ? after.length - suffix : Math.round(prefix + ((clamped - prefix) / oldMiddle) * (after.length - suffix - prefix));
}

/** Maps a caret through the exact token replacements returned by rename. */
export function mapOffsetThroughEdits(offset: number, edits: readonly { range: SourceRange; text: string }[]): number {
  let delta = 0;
  for (const { range, text } of [...edits].sort((a, b) => a.range.start - b.range.start)) {
    if (offset < range.start) break;
    if (offset > range.end) { delta += text.length - (range.end - range.start); continue; }
    return range.start + delta + Math.min(offset - range.start, text.length);
  }
  return offset + delta;
}

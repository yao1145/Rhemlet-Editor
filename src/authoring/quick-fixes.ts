import { analyzeLocalSource, type AuthorQuickFix, type Diagnostic, type LocalCompileOptions } from '@rhemlet/engine/authoring';
import type { EditorEdit, EditorLocale } from '../contracts/types';
import { AUTHORING_COPY } from '../localization/source-authoring-copy';
import { localQuickFixForDiagnostic } from './language-services';
import { isSourceRange } from './source-selection';

export const quickFixLabel = (locale: EditorLocale, fix: AuthorQuickFix): string =>
  AUTHORING_COPY[locale].fixes[fix.kind] + (fix.text ? ': ' + fix.text.replace(/^,\s*/, '') : '');

/** Re-check with the public compiler before applying a cached diagnostic fix. */
export function verifiedQuickFix(
  source: string,
  options: LocalCompileOptions | undefined,
  diagnostic: Diagnostic,
  proposed: AuthorQuickFix,
): EditorEdit | undefined {
  if (!isSourceRange(source, diagnostic.range) || !isSourceRange(source, proposed.range)) return;
  // Verification is local; avoid emitting a duplicate host diagnostic.
  const current = analyzeLocalSource(source, options?.observer ? { ...options, observer: undefined } : options);
  const issue = current.diagnostics.find((item) =>
    item.code === diagnostic.code && item.range.start === diagnostic.range.start && item.range.end === diagnostic.range.end);
  const fix = issue && localQuickFixForDiagnostic(source, current, issue);
  if (!fix || proposed.kind !== fix.kind || proposed.text !== fix.text
    || proposed.range.start !== fix.range.start || proposed.range.end !== fix.range.end) return;
  const end = fix.range.start + fix.text.length;
  return { value: source.slice(0, fix.range.start) + fix.text + source.slice(fix.range.end), selection: { start: end, end } };
}

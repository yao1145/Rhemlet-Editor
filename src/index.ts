/** Public entry for the Reactive MD source editor (no CSS side-effect import). */
export {
  ReactiveMarkdownCodeEditor as ReactiveMarkdownEditor,
  ReactiveMarkdownCodeEditor,
} from './codemirror/ReactiveMarkdownCodeEditor';
export type {
  ReactiveMarkdownCodeEditorProps as ReactiveMarkdownEditorProps,
  ReactiveMarkdownCodeEditorHandle as ReactiveMarkdownEditorHandle,
  ReactiveMarkdownCodeEditorProps,
  ReactiveMarkdownCodeEditorHandle,
  EditorAuthorAnalysis,
  EditorTransaction,
} from './codemirror/types';
export type { SourceChange } from './codemirror/source-coordinates';
export type { EditorSurface } from './contracts/surface';
export type {
  EditorEdit, EditorComponentMode, EditorImageInsertRequest,
  EditorLocale, EditorSelection, EditorTheme, EditorViewMode,
} from './contracts/types';
export { MobileDocBar } from './mobile/mobile-doc-bar';
export type { MobileDocBarLabels } from './mobile/mobile-doc-bar';

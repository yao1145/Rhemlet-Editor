import type { EditorTheme, EditorViewMode } from '../contracts/types';
import { SVG_ICON_PROPS } from '../components/toolbar-parts';

export interface MobileDocBarLabels { edit: string; preview: string; viewSwitch: string }

/** Narrow-screen document header paired with `<ReactiveMarkdownEditor mobileBar />`. */
export function MobileDocBar({ title, view, onViewChange, labels, theme }: {
  title: string;
  view: EditorViewMode;
  onViewChange(view: EditorViewMode): void;
  labels: MobileDocBarLabels;
  theme?: EditorTheme;
}) {
  return (
    <div className="mobile-doc-bar" data-mobile-doc-bar="" data-editor-theme={theme}>
      <div className="mobile-doc-title">
        <svg {...SVG_ICON_PROPS}>
          <path d="M14 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V7.5ZM14 3v5h4.5M8.5 12h7M8.5 16h5" />
        </svg>
        <span>{title}</span>
      </div>
      <div className="mobile-view-switch" role="group" aria-label={labels.viewSwitch}>
        {(['edit', 'preview'] as const).map((option) => (
          <button
            key={option} type="button" data-mobile-view-option={option}
            aria-pressed={option === 'preview' ? view === 'preview' : view !== 'preview'}
            onClick={() => onViewChange(option)}
          >
            {labels[option]}
          </button>
        ))}
      </div>
    </div>
  );
}

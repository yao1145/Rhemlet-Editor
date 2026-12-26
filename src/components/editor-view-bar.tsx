import { useMemo } from 'react';
import { EDITOR_CHROME_COPY } from '../localization/editor-i18n';
import { useEditorLocale } from '../localization/locale';
import type { EditorViewMode } from '../contracts/types';
import { SVG_ICON_PROPS } from './toolbar-parts';

const VIEW_ICONS = {
  edit: <><path d="m16 3 5 5-12 12-6 1 1-6Z" /><path d="m13 6 5 5" /></>,
  split: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></>,
  preview: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
} as const;

export function EditorViewBar({ source, mode, onModeChange, sourceId, previewId, hasPreview, allowSplit, toolbar }: {
  source: string;
  mode: EditorViewMode;
  onModeChange(mode: EditorViewMode): void;
  sourceId: string;
  previewId: string;
  hasPreview: boolean;
  allowSplit: boolean;
  toolbar: boolean;
}) {
  const locale = useEditorLocale(), copy = EDITOR_CHROME_COPY[locale];
  // A UTF-16 surrogate pair represents one code point; lone halves stay separate.
  const count = useMemo(() => source.length - (source.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0), [source]);
  const views = allowSplit ? (['edit', 'split', 'preview'] as const) : (['edit', 'preview'] as const);

  return (
    <div className="editor-status-bar" role="group" aria-label={copy.viewLabel}>
      <span className="editor-status-count">{copy.count(count.toLocaleString(locale))}</span>
      <span className="editor-status-hint">{mode !== 'preview' && toolbar ? copy.keyboardHint : ''}</span>
      {hasPreview ? (
        <div className="editor-view-modes">
          {views.map((view) => (
            <button
              key={view} type="button" data-editor-view-option={view} aria-pressed={mode === view}
              aria-controls={view === 'edit' ? sourceId : view === 'preview' ? previewId : `${sourceId} ${previewId}`}
              onClick={() => onModeChange(view)}
            >
              <svg {...SVG_ICON_PROPS}>{VIEW_ICONS[view]}</svg>
              <span>{copy[view]}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

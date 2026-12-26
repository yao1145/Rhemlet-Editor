import { useMemo } from 'react';
import type { EditorLocale } from '../contracts/types';
import { EDITOR_TOOLBAR_COPY } from '../localization/editor-i18n';
import { COMPACT_TOOLBAR_COPY } from './compact-toolbar-copy';
import { trackCompactMenuPlacement } from './use-compact-menu-placement';
import { Icon, MenuItem, MenuPanel, ToolbarButton, type IconName } from '../components/toolbar-parts';
import type { CompactToolbarChrome, CompactToolbarOverflowProps } from '../components/toolbar-compact';

/** Mobile-only presentation the shared toolbar renders through `CompactToolbarChrome`. */
export function useCompactToolbarChrome(locale: EditorLocale): CompactToolbarChrome {
  const copy = EDITOR_TOOLBAR_COPY[locale];
  const compactCopy = COMPACT_TOOLBAR_COPY[locale];

  return useMemo<CompactToolbarChrome>(() => ({
    headingContent: (label, level) => (
      <>
        <span className="editor-toolbar-heading-label editor-toolbar-heading-label-full">{label}</span>
        <span className="editor-toolbar-heading-label editor-toolbar-heading-label-compact" aria-hidden="true">
          {level === 0 ? '¶' : `H${level}`}
        </span>
      </>
    ),
    componentsContent: () => (
      <>
        <Icon name="sparkle" className="editor-toolbar-components-icon-full" />
        <Icon name="sparkle" className="editor-toolbar-components-icon-compact" />
        <span className="editor-toolbar-components-label editor-toolbar-components-label-full">{copy.componentsLabel}</span>
        <span className="editor-toolbar-components-label editor-toolbar-components-label-compact">{compactCopy.componentsCompactLabel}</span>
      </>
    ),
    overflow(props: CompactToolbarOverflowProps) {
      const items: [IconName, string, boolean | undefined, () => void][] = [
        ['undo', copy.undo, !props.canUndo, props.onUndo],
        ['redo', copy.redo, !props.canRedo, props.onRedo],
        ...(props.showExport ? [['download', copy.download, undefined, props.onExport] as [IconName, string, undefined, () => void]] : []),
      ];
      return (
        <div className="editor-toolbar-slot editor-toolbar-mobile-only">
          <ToolbarButton
            toolbarId="more" label={compactCopy.more} className="editor-toolbar-more-trigger"
            tabStop={props.tabStop} onFocus={props.onFocus} disabled={props.disabled} popup="menu"
            expanded={props.open} controls={props.menuId} onClick={props.onToggle} onKeyDown={props.onKeyDown}
          >
            <Icon name="more" />
          </ToolbarButton>
          {props.open ? (
            <MenuPanel id={props.menuId} panelRef={props.menuRef} kind="more" label={compactCopy.moreMenuLabel} placement={props.placement}>
              {props.status ? <div className="editor-toolbar-more-status">{props.status}</div> : null}
              {items.map(([icon, label, disabled, onClick]) => (
                <MenuItem key={icon} className="editor-toolbar-more-item" icon={icon} disabled={disabled} onClick={onClick}>
                  <span>{label}</span>
                </MenuItem>
              ))}
            </MenuPanel>
          ) : null}
        </div>
      );
    },
    trackMenuPlacement: trackCompactMenuPlacement,
  }), [copy, compactCopy]);
}

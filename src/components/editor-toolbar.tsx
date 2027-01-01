/**
 * Editor toolbar for the Rhemlet editor.
 *
 * Reads the source surface and returns pure `EditorEdit` results to the host,
 * which owns history, focus restoration, and the controlled value.
 */
import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode,
} from 'react';
import {
  formatBold, formatBulletList, formatHeading, formatInlineCode, formatItalic,
  formatOrderedList, formatQuote, formatStrike, formatTaskList, indentSelection,
  insertCodeBlock, insertDivider, insertImage, insertLink, insertTable, insertText,
  outdentSelection, readFormatState, type EditorEdit, type EditorFormatState,
} from '../authoring/editor-commands';
import type { LocalCompileOptions } from '@rhemlet/engine/authoring';
import { useEditorLocale } from '../localization/locale';
import { EDITOR_TOOLBAR_COPY } from '../localization/editor-i18n';
import type { EditorImageInsertRequest, EditorLocale } from '../contracts/types';
import type { EditorSurface } from '../contracts/surface';
import {
  Icon, MenuItem, MenuPanel, ToolbarButton, getMenuItems, keepEditorFocus, moveListFocus,
  type IconName, type MenuEdge,
} from './toolbar-parts';
import type { CompactToolbarChrome } from './toolbar-compact';
import { NativeComponentPicker } from './native-component-picker';

export interface EditorToolbarProps {
  editorSurface: EditorSurface;
  onEdit(edit: EditorEdit): void;
  onUndo(): void;
  onRedo(): void;
  canUndo: boolean;
  canRedo: boolean;
  onExport?(): void;
  /** Handle image insertion from the toolbar menu instead of inserting placeholder syntax. */
  onInsertImage?(request: EditorImageInsertRequest): void;
  /** Render the download action only when the host supplies a handler. */
  showExport?: boolean;
  /** Read-only and disabled editors leave every action without effect. */
  disabled?: boolean;
  /** Same compile options as the preview; drives the component catalog. */
  compileOptions?: LocalCompileOptions;
  /** Host content at the far left of the toolbar. */
  leading?: ReactNode;
  /** Host content immediately before the history controls. */
  status?: ReactNode;
  /** Narrow-screen triggers and overflow supplied by the mobile layer. */
  compact?: CompactToolbarChrome;
}

type TextSelection = { start: number; end: number };
type MenuId = 'emoji' | 'heading' | 'insert' | 'list' | 'more' | 'native';
type HeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;
type SimpleCommand = (value: string, selection: TextSelection, locale?: EditorLocale) => EditorEdit;

const EMOJIS = [
  '😀', '😄', '😁', '😊', '🙂', '😉', '😍', '🤔', '😎', '😅', '😂', '🥳',
  '👍', '👎', '👏', '🙏', '💡', '✅', '❌', '⚠️', '🔥', '⭐', '🎉', '❤️',
  '💬', '📌', '🚀', '📈', '📉', '🧩', '⚙️', '🔍', '📎', '🗂️', '🕒', '✨',
] as const;
const HEADING_SAMPLES = ['¶', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'] as const;
const INLINE_FORMATS = [['bold', 'B', formatBold], ['italic', 'I', formatItalic]] as const;
const LIST_OPTIONS: readonly ['bullet' | 'ordered' | 'task', IconName, SimpleCommand][] = [
  ['bullet', 'bulletList', formatBulletList], ['ordered', 'orderedList', formatOrderedList], ['task', 'taskList', formatTaskList],
];
const LIST_ACTIONS: readonly ['decreaseIndent' | 'increaseIndent', IconName, SimpleCommand][] = [
  ['decreaseIndent', 'outdent', outdentSelection], ['increaseIndent', 'indent', indentSelection],
];
const INSERT_ITEMS: readonly [keyof typeof EDITOR_TOOLBAR_COPY.en.insertItems, IconName, SimpleCommand][] = [
  ['link', 'link', insertLink], ['image', 'image', insertImage],
  ['table', 'table', insertTable], ['divider', 'divider', insertDivider],
  ['codeBlock', 'codeBlock', insertCodeBlock], ['inlineCode', 'inlineCode', formatInlineCode],
  ['strikethrough', 'strike', formatStrike], ['quote', 'quote', formatQuote],
];
const INITIAL_FORMAT_STATE: EditorFormatState = {
  headingLevel: 0, bold: false, italic: false, strike: false, inlineCode: false, list: null, quote: false,
};
const FORMAT_KEYS = Object.keys(INITIAL_FORMAT_STATE) as (keyof EditorFormatState)[];
const sameFormatState = (a: EditorFormatState, b: EditorFormatState) => FORMAT_KEYS.every((k) => a[k] === b[k]);

const getToolbarButtons = (container: HTMLElement | null): HTMLButtonElement[] =>
  container
    ? Array.from(container.querySelectorAll<HTMLButtonElement>('[data-toolbar-item]'))
        .filter((button) => !button.disabled && button.getClientRects().length > 0)
    : [];

export function EditorToolbar({
  editorSurface, onEdit, onUndo, onRedo, canUndo, canRedo, onExport, onInsertImage,
  showExport = false, disabled = false, compileOptions, leading, status, compact,
}: EditorToolbarProps): ReactElement {
  const rootRef = useRef<HTMLDivElement>(null), menuPanelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), emojiGridRef = useRef<HTMLDivElement>(null);
  const pendingMenuFocus = useRef<MenuEdge | null>(null), formatFrame = useRef<number | null>(null);
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [tabStopId, setTabStopId] = useState('heading');
  const [searchReset, setSearchReset] = useState(0);
  const [formatState, setFormatState] = useState<EditorFormatState>(INITIAL_FORMAT_STATE);
  const [menuPlacement, setMenuPlacement] = useState<CSSProperties | null>(null);
  const idPrefix = useId(), locale = useEditorLocale(), copy = EDITOR_TOOLBAR_COPY[locale];
  const menuId = (id: MenuId) => `${idPrefix}-${id}-menu`;

  const syncFormatState = useCallback(() => {
    if (!editorSurface.element()) return setFormatState(INITIAL_FORMAT_STATE);
    const { value, selection } = editorSurface.read();
    const next = readFormatState(value, selection);
    setFormatState((current) => (sameFormatState(current, next) ? current : next));
  }, [editorSurface]);

  const queueFormatSync = useCallback(() => {
    if (formatFrame.current !== null) window.cancelAnimationFrame(formatFrame.current);
    formatFrame.current = window.requestAnimationFrame(() => { formatFrame.current = null; syncFormatState(); });
  }, [syncFormatState]);

  useEffect(() => {
    const release = editorSurface.subscribe(syncFormatState);
    syncFormatState();
    return () => { release(); if (formatFrame.current !== null) window.cancelAnimationFrame(formatFrame.current); };
  }, [editorSurface, syncFormatState]);

  const getMenuTrigger = useCallback((menu: MenuId): HTMLButtonElement | null => {
    const id = menu === 'emoji' ? 'insert' : menu === 'native' ? 'components' : menu;
    return rootRef.current?.querySelector<HTMLButtonElement>(`[data-toolbar-id="${id}"]`) ?? null;
  }, []);

  // Placement belongs to the mobile layer; keep the effect unconditional for hook order.
  const measureMenu = compact?.trackMenuPlacement;
  useEffect(() => {
    if (!measureMenu) return setMenuPlacement(null);
    const menu = openMenu && openMenu !== 'native' && openMenu !== 'emoji' ? openMenu : null;
    return measureMenu(menu, menu ? getMenuTrigger(menu) : null, setMenuPlacement);
  }, [openMenu, measureMenu, getMenuTrigger]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointer = (e: PointerEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenMenu(null); };
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (!target || menuPanelRef.current?.contains(target) || target === getMenuTrigger(openMenu)) return;
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation(); setOpenMenu(null); getMenuTrigger(openMenu)?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [openMenu, getMenuTrigger]);

  useEffect(() => {
    if (!openMenu) return;
    const edge = pendingMenuFocus.current;
    pendingMenuFocus.current = null;
    const frame = window.requestAnimationFrame(() => {
      const panel = menuPanelRef.current;
      if (edge) { const items = getMenuItems(panel); (edge === 'first' ? items[0] : items[items.length - 1])?.focus(); }
      else if (openMenu === 'native') searchRef.current?.focus();
      else if (openMenu === 'emoji') getMenuItems(panel)[0]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [openMenu]);

  const syncTabStop = useCallback(() => {
    const items = getToolbarButtons(rootRef.current);
    if (items.length) setTabStopId((cur) => items.some((i) => i.dataset.toolbarId === cur) ? cur : items[0]?.dataset.toolbarId ?? 'heading');
  }, []);

  // Resolve actual visibility after layout rather than measuring before CodeMirror attaches.
  useLayoutEffect(() => {
    window.addEventListener('resize', syncTabStop);
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') {
      syncTabStop();
      return () => window.removeEventListener('resize', syncTabStop);
    }
    const observer = new ResizeObserver(syncTabStop);
    observer.observe(root);
    return () => { window.removeEventListener('resize', syncTabStop); observer.disconnect(); };
  }, [syncTabStop]);

  useLayoutEffect(() => { if (tabStopId !== 'heading') syncTabStop(); }, [openMenu, canUndo, canRedo, tabStopId, syncTabStop]);

  const commitEdit = useCallback((edit: EditorEdit) => {
    if (disabled) return;
    setOpenMenu(null); onEdit(edit); queueFormatSync();
  }, [disabled, onEdit, queueFormatSync]);

  const applyEdit = (fn: (value: string, selection: TextSelection) => EditorEdit) => {
    if (disabled) return;
    const { value, selection } = editorSurface.read();
    commitEdit(fn(value, selection));
  };
  const applySimple = (command: SimpleCommand) => applyEdit((v, s) => command(v, s, locale));
  const runHistory = (action: () => void) => () => { if (!disabled) { setOpenMenu(null); action(); queueFormatSync(); } };
  const handleUndo = runHistory(onUndo), handleRedo = runHistory(onRedo);
  const handleExport = () => { setOpenMenu(null); if (showExport) onExport?.(); };
  const toggleMenu = (menu: MenuId) => {
    setOpenMenu((current) => (current === menu ? null : menu));
    if (menu === 'native') setSearchReset((value) => value + 1);
  };

  const handleTriggerKeyDown = (menu: MenuId, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const edge: MenuEdge = event.key === 'ArrowDown' ? 'first' : 'last';
    if (menu === 'native') setSearchReset((value) => value + 1);
    if (openMenu === menu) {
      const items = getMenuItems(menuPanelRef.current);
      (edge === 'first' ? items[0] : items[items.length - 1])?.focus();
      return;
    }
    pendingMenuFocus.current = edge;
    setOpenMenu(menu);
  };

  const handleToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-toolbar-item]');
    if (!button || button !== event.target) return;
    moveListFocus(event, getToolbarButtons(rootRef.current), (index, len, key) =>
      index < 0 ? -1 : key === 'ArrowLeft' ? (index - 1 + len) % len : key === 'ArrowRight' ? (index + 1) % len
        : key === 'Home' ? 0 : key === 'End' ? len - 1 : -1,
    { current: button, onMove: () => { if (openMenu) setOpenMenu(null); } });
  };

  const handleEmojiKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const grid = emojiGridRef.current;
    if (!grid) return;
    moveListFocus(event, Array.from(grid.querySelectorAll<HTMLButtonElement>('.editor-toolbar-emoji')), (index, len, key) => {
      if (index < 0) return -1;
      const last = len - 1;
      return key === 'ArrowRight' ? Math.min(index + 1, last) : key === 'ArrowLeft' ? Math.max(index - 1, 0)
        : key === 'ArrowDown' ? Math.min(index + 8, last) : key === 'ArrowUp' ? Math.max(index - 8, 0)
          : key === 'Home' ? 0 : key === 'End' ? last : -1;
    });
  };

  const navProps = (id: string) => ({ toolbarId: id, tabStop: tabStopId === id, onFocus: () => setTabStopId(id) });
  const renderMenuSlot = (
    id: MenuId,
    label: string,
    menuLabel: string,
    trigger: ReactNode,
    panel: ReactNode,
    opts?: { active?: boolean; expanded?: boolean; controls?: string; extra?: ReactNode },
  ) => (
    <div className="editor-toolbar-slot">
      <ToolbarButton
        {...navProps(id)} label={label} className={`editor-toolbar-${id}-trigger`} active={opts?.active}
        disabled={disabled} popup="menu" expanded={opts?.expanded ?? openMenu === id} controls={opts?.controls ?? menuId(id)}
        onClick={() => toggleMenu(id)} onKeyDown={(event) => handleTriggerKeyDown(id, event)}
      >
        {trigger}
      </ToolbarButton>
      {openMenu === id ? <MenuPanel id={menuId(id)} panelRef={menuPanelRef} kind={id} label={menuLabel} placement={menuPlacement}>{panel}</MenuPanel> : null}
      {opts?.extra}
    </div>
  );

  const headingLabel = copy.headingLabels[formatState.headingLevel];
  const headingContent = compact?.headingContent(headingLabel, formatState.headingLevel) ?? <span className="editor-toolbar-heading-label">{headingLabel}</span>;
  const listLabel = formatState.list ? copy.listLabelWithType(copy.listLabels[formatState.list]) : copy.listLabel;
  const listIcon: IconName = LIST_OPTIONS.find(([type]) => type === formatState.list)?.[1] ?? 'bulletList';
  const historyItems: [IconName, string, boolean, () => void][] = [
    ['undo', copy.undo, disabled || !canUndo, handleUndo],
    ['redo', copy.redo, disabled || !canRedo, handleRedo],
    ...(showExport ? [['download', copy.download, disabled, handleExport] as [IconName, string, boolean, () => void]] : []),
  ];

  return (
    <div
      className={`editor-toolbar${openMenu ? ' is-menu-open' : ''}`}
      role="toolbar" aria-label={copy.toolbarLabel} aria-orientation="horizontal" aria-disabled={disabled || undefined}
      ref={rootRef} onKeyDown={handleToolbarKeyDown}
    >
      {leading ? <div className="editor-toolbar-host-leading">{leading}</div> : null}

      {renderMenuSlot(
        'heading', copy.headingLevelLabel(headingLabel), copy.headingMenuLabel,
        <>{headingContent}<Icon name="chevron" className="editor-toolbar-chevron" /></>,
        HEADING_SAMPLES.map((sample, level) => (
          <MenuItem
            key={level} role="menuitemradio" checked={formatState.headingLevel === level} className="editor-toolbar-heading-item"
            onClick={() => applyEdit((v, s) => formatHeading(v, s, level as HeadingLevel))}
          >
            <span className={`editor-toolbar-heading-sample is-level-${level}`} aria-hidden="true">{sample}</span>
            <span>{copy.headingLabels[level as HeadingLevel]}</span>
          </MenuItem>
        )),
        { active: formatState.headingLevel > 0 },
      )}

      {INLINE_FORMATS.map(([id, glyph, command]) => (
        <ToolbarButton key={id} {...navProps(id)} label={copy[id]} disabled={disabled} onClick={() => applySimple(command)} pressed={formatState[id]} active={formatState[id]}>
          <span className={`editor-toolbar-glyph is-${id}`} aria-hidden="true">{glyph}</span>
        </ToolbarButton>
      ))}

      {renderMenuSlot(
        'list', listLabel, copy.listMenuLabel,
        <><Icon name={listIcon} /><Icon name="chevron" className="editor-toolbar-chevron" /></>,
        <>
          {LIST_OPTIONS.map(([type, icon, command]) => (
            <MenuItem key={type} role="menuitemradio" checked={formatState.list === type} className="editor-toolbar-list-item" icon={icon} onClick={() => applySimple(command)}>
              <span>{copy.listLabels[type]}</span>
            </MenuItem>
          ))}
          <div className="editor-toolbar-menu-divider" role="separator" />
          {LIST_ACTIONS.map(([labelKey, icon, command]) => (
            <MenuItem key={labelKey} className="editor-toolbar-list-item" icon={icon} onClick={() => applySimple(command)}>
              <span>{copy[labelKey]}</span>
            </MenuItem>
          ))}
        </>,
        { active: formatState.list !== null },
      )}

      {renderMenuSlot(
        'insert', copy.insert, copy.insertMenuLabel,
        <><Icon name="plus" /><span className="editor-toolbar-insert-label">{copy.insert}</span><Icon name="chevron" className="editor-toolbar-chevron" /></>,
        <>
          {INSERT_ITEMS.map(([labelKey, icon, command]) => (
            <MenuItem
              key={labelKey} className="editor-toolbar-insert-item" icon={icon}
              onClick={() => {
                if (labelKey === 'image' && onInsertImage) {
                  if (!disabled) { setOpenMenu(null); onInsertImage({ source: 'toolbar' }); }
                  return;
                }
                applySimple(command);
              }}
            >
              <span>{copy.insertItems[labelKey]}</span>
            </MenuItem>
          ))}
          <MenuItem className="editor-toolbar-insert-item" icon="smile" onClick={() => setOpenMenu('emoji')}>
            <span>{copy.emoji}</span>
          </MenuItem>
        </>,
        {
          expanded: openMenu === 'insert' || openMenu === 'emoji',
          controls: menuId(openMenu === 'emoji' ? 'emoji' : 'insert'),
          extra: openMenu === 'emoji' ? (
            <MenuPanel id={menuId('emoji')} panelRef={menuPanelRef} kind="emoji" label={copy.insertEmojiMenuLabel} onKeyDown={handleEmojiKeyDown}>
              <div className="editor-toolbar-emoji-grid" ref={emojiGridRef}>
                {EMOJIS.map((emoji) => (
                  <button
                    key={emoji} type="button" role="menuitem" tabIndex={-1} className="editor-toolbar-emoji"
                    aria-label={copy.insertEmojiLabel(emoji)} onMouseDown={keepEditorFocus}
                    onClick={() => applyEdit((v, s) => insertText(v, s, emoji))}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </MenuPanel>
          ) : null,
        },
      )}

      <NativeComponentPicker
        editorSurface={editorSurface} compileOptions={compileOptions} locale={locale} compact={compact} disabled={disabled}
        open={openMenu === 'native'} tabStop={tabStopId === 'components'} menuId={menuId('native')} menuPanelRef={menuPanelRef}
        searchRef={searchRef} searchReset={searchReset} onFocus={() => setTabStopId('components')} onToggle={() => toggleMenu('native')}
        onTriggerKeyDown={(event) => handleTriggerKeyDown('native', event)} onInsert={commitEdit}
        onClose={() => { setOpenMenu(null); getMenuTrigger('native')?.focus(); }}
      />

      <div className="editor-toolbar-history" role="group" aria-label={copy.historyLabel}>
        {status ? <div className="editor-toolbar-host-status">{status}</div> : null}
        {historyItems.map(([id, label, itemDisabled, onClick]) => (
          <ToolbarButton key={id} {...navProps(id)} label={label} disabled={itemDisabled} onClick={onClick}>
            <Icon name={id} />
          </ToolbarButton>
        ))}
        {compact?.overflow({
          menuId: menuId('more'), menuRef: menuPanelRef, open: openMenu === 'more', placement: menuPlacement,
          tabStop: tabStopId === 'more', onFocus: () => setTabStopId('more'), onToggle: () => toggleMenu('more'),
          onKeyDown: (event) => handleTriggerKeyDown('more', event),
          disabled, canUndo, canRedo, onUndo: handleUndo, onRedo: handleRedo, showExport, onExport: handleExport, status,
        })}
      </div>
    </div>
  );
}

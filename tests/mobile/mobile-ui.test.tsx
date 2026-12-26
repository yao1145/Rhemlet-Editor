/** @vitest-environment jsdom */
import { act, createRef, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReactiveMarkdownCodeEditor } from '../../src/codemirror/ReactiveMarkdownCodeEditor';
import { EditorToolbar } from '../../src/components/editor-toolbar';
import type { CompactToolbarChrome } from '../../src/components/toolbar-compact';
import type { EditorSurface } from '../../src/contracts/surface';
import type { EditorLocale } from '../../src/contracts/types';
import { useCompactToolbarChrome } from '../../src/mobile/compact-toolbar';
import { MobileDocBar } from '../../src/mobile/mobile-doc-bar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const mounted: Array<{ host: HTMLDivElement; root: Root }> = [];

afterEach(() => {
  for (const { host, root } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createMount() {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  mounted.push({ host, root });
  return { host, root };
}

describe('MobileDocBar', () => {
  const labels = { edit: 'Edit', preview: 'Preview', viewSwitch: 'Editor view' };
  const renderDocBar = (props: Partial<ComponentProps<typeof MobileDocBar>> = {}) =>
    renderToStaticMarkup(<MobileDocBar title="Document" view="edit" onViewChange={() => {}} labels={labels} {...props} />);

  it('marks itself for the paired editor and exposes the view switch', () => {
    const html = renderDocBar({ view: 'preview' });
    expect(html).toContain('data-mobile-doc-bar');
    expect(html).toContain('data-mobile-view-option="edit"');
    expect(html).toContain('data-mobile-view-option="preview"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Document');
  });

  it('carries the editor theme so it does not depend on host tokens', () => {
    expect(renderDocBar({ theme: 'dark' })).toContain('data-editor-theme="dark"');
    expect(renderDocBar({ theme: 'auto' })).toContain('data-editor-theme="auto"');
    expect(renderDocBar()).not.toContain('data-editor-theme');
  });
});

describe('EditorToolbar compact chrome', () => {
  const surface: EditorSurface = {
    read: () => ({ value: '', selection: { start: 0, end: 0 } }),
    element: () => null,
    subscribe: () => () => {},
    listenKeyDown: () => () => {},
  };

  /** Mirrors the shape the mobile layer supplies without importing it. */
  const chrome: CompactToolbarChrome = {
    headingContent: (label, level) => (
      <>
        <span className="editor-toolbar-heading-label editor-toolbar-heading-label-full">{label}</span>
        <span className="editor-toolbar-heading-label editor-toolbar-heading-label-compact" aria-hidden="true">
          {`compact:${level}`}
        </span>
      </>
    ),
    componentsContent: () => <span className="chrome-components">chrome components</span>,
    overflow: () => (
      <div className="editor-toolbar-slot editor-toolbar-mobile-only">
        <button type="button" data-toolbar-item="true" data-toolbar-id="more"
          className="editor-toolbar-button editor-toolbar-more-trigger" />
      </div>
    ),
    trackMenuPlacement: () => () => {},
  };

  const renderToolbar = (compact?: CompactToolbarChrome): string =>
    renderToStaticMarkup(
      <EditorToolbar editorSurface={surface} onEdit={() => {}} onUndo={() => {}} onRedo={() => {}}
        canUndo={false} canRedo={false} compact={compact} />,
    );

  it('renders the overflow trigger inside the mobile-only slot', () => {
    const html = renderToolbar(chrome);
    expect(html).toContain('editor-toolbar-mobile-only');
    expect(html).toContain('data-toolbar-id="more"');
    expect(html).toContain('editor-toolbar-more-trigger');
    expect(html).toMatch(/class="editor-toolbar-slot editor-toolbar-mobile-only"[\s\S]*?data-toolbar-id="more"/);
  });

  it('renders both heading labels through the chrome', () => {
    const html = renderToolbar(chrome);
    expect(html).toContain('editor-toolbar-heading-label-full');
    expect(html).toContain('editor-toolbar-heading-label-compact');
    expect(html).toContain('compact:0');
    expect(html).toContain('Body');
  });

  it('renders the components content supplied by the chrome', () => {
    expect(renderToolbar(chrome)).toContain('chrome-components');
  });

  it('omits the mobile-only trigger and compact heading without chrome', () => {
    const html = renderToolbar();
    expect(html).not.toContain('editor-toolbar-mobile-only');
    expect(html).not.toContain('data-toolbar-id="more"');
    expect(html).toContain('class="editor-toolbar-heading-label"');
    expect(html).not.toContain('editor-toolbar-heading-label-full');
    expect(html).not.toContain('editor-toolbar-heading-label-compact');
  });

  it('keeps the desktop components trigger without chrome', () => {
    const html = renderToolbar();
    expect(html).toContain('editor-toolbar-components-label');
    expect(html).toContain('Components');
    expect(html).not.toContain('chrome-components');
  });

  it('never emits a desktop-only marker', () => {
    expect(renderToolbar(chrome)).not.toContain('editor-toolbar-desktop-only');
    expect(renderToolbar()).not.toContain('editor-toolbar-desktop-only');
  });
});

describe('useCompactToolbarChrome locale', () => {
  /** Outside any `EditorLocaleProvider`: must read the explicit locale argument. */
  function Probe({ locale }: { locale: EditorLocale }) {
    const chrome = useCompactToolbarChrome(locale);
    const menuRef = createRef<HTMLDivElement>();
    return (
      <div>
        {chrome.componentsContent()}
        {chrome.overflow({
          menuId: 'more-menu', menuRef, open: true, placement: null, tabStop: false,
          onFocus: () => {}, onToggle: () => {}, onKeyDown: () => {}, disabled: false,
          canUndo: true, canRedo: false, onUndo: () => {}, onRedo: () => {},
          showExport: true, onExport: () => {}, status: undefined,
        })}
      </div>
    );
  }

  it.each([
    ['zh' as const, ['组件', '更多', '更多操作', '撤销', '重做', '导出'], ['Components', 'More', 'More actions']],
    ['en' as const, ['Components', 'More', 'More actions', 'Undo', 'Redo', 'Export'], ['组件', '更多', '撤销']],
  ])('renders %s copy from the explicit locale argument', (locale, expected, excluded) => {
    const html = renderToStaticMarkup(<Probe locale={locale} />);
    for (const text of expected) expect(html).toContain(text);
    for (const text of excluded) expect(html).not.toContain(text);
  });
});

describe('mobile mount layout', () => {
  const renderEditor = (root: Root, value: string) =>
    act(() => root.render(
      <ReactiveMarkdownCodeEditor value={value} onChange={() => {}} preview={<p>Preview</p>}
        analysis={null} viewMode="split" authoring={false} />,
    ));

  it('uses the first native resize notification instead of flushing editor layout on mount', () => {
    const { host, root } = createMount();
    const callbacks = new Map<Element, () => void>();
    let width = 610;
    let measured = 0;

    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(node: Element) { callbacks.set(node, this.callback); }
      unobserve(node: Element) { callbacks.delete(node); }
      disconnect() {
        for (const [node, callback] of callbacks) {
          if (this.callback === callback) callbacks.delete(node);
        }
      }
    });
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-toolbar-item')) measured++;
      return [] as unknown as DOMRectList;
    });
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      if (!this.classList.contains('editor-frame')) return 0;
      measured++;
      return width;
    });

    renderEditor(root, 'Body');
    const frame = host.querySelector('.editor-frame')!;
    expect(measured).toBe(0);
    act(() => callbacks.get(frame)!());
    expect(frame.getAttribute('data-editor-view')).toBe('edit');
    width = 1100;
    act(() => callbacks.get(frame)!());
    expect(frame.getAttribute('data-editor-view')).toBe('split');
    act(() => root.unmount());
    expect(callbacks.has(frame)).toBe(false);
  });

  it.each([[600, 'edit'], [1100, 'split']] as const)(
    'resolves the %i px frame before attaching CodeMirror',
    (width, expected) => {
      const { host, root } = createMount();
      const reads: boolean[] = [];
      const toolbarReads: boolean[] = [];

      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        if (this.hasAttribute('data-toolbar-item')) toolbarReads.push(!!host.querySelector('.cm-content'));
        return [] as unknown as DOMRectList;
      });
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
        if (!this.classList.contains('editor-frame')) return 0;
        reads.push(!!this.querySelector('.cm-content'));
        return width;
      });

      renderEditor(root, 'Hello 🌏!');
      expect(host.querySelector('.editor-frame')?.getAttribute('data-editor-view')).toBe(expected);
      expect(host.querySelector('.cm-content')?.textContent).toContain('Hello 🌏!');
      expect(host.querySelector('.editor-status-count')?.textContent).toContain('8');
      expect(reads[0]).toBe(false);
      expect(toolbarReads).not.toContain(true);
    },
  );
});

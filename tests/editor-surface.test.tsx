/** @vitest-environment jsdom */
import { act, createRef, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { forEachDiagnostic, type Action } from '@codemirror/lint';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { localCompileOptionsKey } from '@rhemlet/engine';
import * as authoring from '@rhemlet/engine/authoring';
import {
  LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2,
  negotiateLocalDocumentExpressions,
} from '@rhemlet/engine/sdk';
import { ReactiveMarkdownEditor, type EditorTransaction, type ReactiveMarkdownEditorHandle } from '../src';
import { completionWorkerThreshold, type CompletionRequest, type CompletionResponse } from '../src/codemirror/completion-query';
import { CodeEditorController, type ControllerOptions } from '../src/codemirror/controller';
import { ReactiveMarkdownCodeEditor } from '../src/codemirror/ReactiveMarkdownCodeEditor';
import type { ReactiveMarkdownCodeEditorHandle } from '../src/codemirror/types';
import { EditorToolbar } from '../src/components/editor-toolbar';
import type { EditorSurface } from '../src/contracts/surface';
import type { EditorImageInsertRequest, EditorSelection } from '../src/contracts/types';

vi.mock(import('@rhemlet/engine/authoring'), async importOriginal => {
  const engine = await importOriginal();
  return {
    ...engine,
    createLocalComponentCatalogForOptions: vi.fn(engine.createLocalComponentCatalogForOptions),
    localComponentCatalogKey: vi.fn(engine.localComponentCatalogKey),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  HTMLElement.prototype.scrollIntoView = () => {};
});

const controllers: CodeEditorController[] = [];
const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  for (const controller of controllers.splice(0)) controller.destroy();
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function createMount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

const createSurface = (value = '', selection: EditorSelection = { start: 0, end: 0 }): EditorSurface => ({
  read: () => ({ value, selection }),
  element: () => null,
  subscribe: () => () => {},
  listenKeyDown: () => () => {},
});

function mountToolbar(props: Partial<ComponentProps<typeof EditorToolbar>> = {}, surface = createSurface()) {
  const { host, root } = createMount();
  act(() => root.render(
    <EditorToolbar editorSurface={surface} onEdit={() => {}} onUndo={() => {}} onRedo={() => {}}
      canUndo={false} canRedo={false} {...props} />,
  ));
  return host;
}

function mountCodeEditor(props: Partial<ComponentProps<typeof ReactiveMarkdownCodeEditor>> = {}) {
  const { root } = createMount();
  const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
  act(() => root.render(
    <ReactiveMarkdownCodeEditor ref={ref} value="hello" onChange={() => {}} analysis={null} {...props} />,
  ));
  return ref;
}

function createController(value: string, overrides: Partial<ControllerOptions> = {}) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const controller = new CodeEditorController(parent, {
    value, readOnly: false, disabled: false, label: 'Source', locale: 'en',
    onChange() {}, onUpdate() {}, ...overrides,
  });
  controllers.push(controller);
  return controller;
}

function typeAtEnd(controller: CodeEditorController, text: string) {
  const from = controller.view.state.doc.length;
  controller.view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('keeps host theme scope across the package rename', () => {
  const { host, root } = createMount();
  act(() => root.render(<ReactiveMarkdownEditor value="hello" onChange={() => {}} analysis={null} className="host-theme" />));
  const current = host.querySelector('.rhemlet-editor.rhm-cm6.host-theme');
  expect(current).not.toBeNull();
  expect(host.querySelector('.reactive-md-editor.rmd-cm6.host-theme')).toBe(current);
  expect(current!.querySelector('.cm-editor')).not.toBeNull();
});

describe('native component picker', () => {
  it('opens the catalog and filters it independently from toolbar menu state', () => {
    const onEdit = vi.fn();
    const { createLocalComponentCatalogForOptions: build, localComponentCatalogKey: identify } = authoring;
    const host = mountToolbar({ onEdit });

    // An editor import must not validate insertion templates before any menu is used.
    expect(identify).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('[data-toolbar-id="components"]')?.click());
    expect(build).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="dialog"][aria-label="Insert native component"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="menuitem"].editor-toolbar-native-item').length).toBeGreaterThan(0);

    const search = host.querySelector<HTMLInputElement>('.editor-toolbar-search-input');
    expect(search).not.toBeNull();
    act(() => setInputValue(search!, 'no-component-can-match-this'));
    expect(host.textContent).toContain('No matching components');
    expect(host.querySelectorAll('.editor-toolbar-native-item')).toHaveLength(0);

    // Reopening clears the query and committing delegates the pure edit to the host.
    act(() => host.querySelector<HTMLButtonElement>('[data-toolbar-id="components"]')?.click());
    act(() => host.querySelector<HTMLButtonElement>('[data-toolbar-id="components"]')?.click());
    expect(host.querySelector<HTMLInputElement>('.editor-toolbar-search-input')?.value).toBe('');
    expect(build).toHaveBeenCalledTimes(1);
    const first = host.querySelector<HTMLButtonElement>('.editor-toolbar-native-item');
    expect(first).not.toBeNull();
    act(() => first?.click());
    expect(onEdit).toHaveBeenCalledTimes(1);
    const edit = onEdit.mock.calls[0][0];
    expect(edit.value.length).toBeGreaterThan(0);
    expect(edit.selection.start).toBeGreaterThanOrEqual(0);
    expect(edit.selection.end).toBeLessThanOrEqual(edit.value.length);
    expect(host.querySelector('.editor-toolbar-native-menu')).toBeNull();
  });
});

describe('CodeMirror document function authoring', () => {
  const compileOptions = {
    documentExpressionsV2: negotiateLocalDocumentExpressions({
      target: 'document',
      protocols: [LOCAL_DOCUMENT_EXPRESSIONS_PROTOCOL_V2],
      sdkRange: '^0.7.0',
      functions: [{
        name: 'discount', version: '1.0.0', result: 'number', dependencies: [],
        parameters: [{ name: 'price', kind: 'number' }, { name: 'rate', kind: 'number' }],
        body: 'price * (1 - rate / 100)',
      }],
    }),
  };
  const prefix =
    '中文🧾\r\n\r\n<number bind="price" label="Price" initial="200">\r\n<number bind="rate" label="Rate" initial="15">\r\n\r\n';

  function mountEditor() {
    const { host, root } = createMount();
    const ref = createRef<ReactiveMarkdownEditorHandle>();
    const transactions: EditorTransaction[] = [];
    let revision = 0;
    const render = async (source: string, documentKey = 'A', locale: 'en' | 'zh' = 'en', pending = false) => {
      const analysis = authoring.analyzeLocalSource(source, compileOptions);
      const envelope = { source, optionsKey: localCompileOptionsKey(compileOptions), analysis, documentKey, revision: ++revision };
      await act(async () => root.render(
        <ReactiveMarkdownEditor ref={ref} locale={locale} value={source} onChange={() => {}}
          onTransaction={tr => transactions.push(tr)} compileOptions={compileOptions} documentKey={documentKey}
          sourceRevision={revision} analysis={pending ? null : envelope} diagnostics={analysis.diagnostics} />,
      ));
      return EditorView.findFromDOM(ref.current!.getEditorElement()!)!;
    };
    return { host, ref, transactions, render };
  }

  it('completes a call in one transaction, placing the caret inside its parentheses', async () => {
    const { ref, transactions, render } = mountEditor();
    const source = prefix + '{{ dis';
    const view = await render(source);
    await act(async () => { ref.current!.focus({ start: source.length, end: source.length }); startCompletion(view); });
    await vi.waitFor(() =>
      expect(currentCompletions(view.state).find(c => c.label === 'discount')?.detail)
        .toBe('discount(price: number, rate: number): number'),
    );
    await act(async () => { runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Tab' }), 'editor'); });
    expect(ref.current!.getSource()).toBe(prefix + '{{ discount()');
    const caret = ref.current!.getSource().length - 1;
    expect(ref.current!.getSelection()).toEqual({ start: caret, end: caret });
    expect(transactions).toHaveLength(1);
    await act(async () => ref.current!.undo());
    expect(ref.current!.getSource()).toBe(source);
  });

  it('shows the active argument and all references, including a computed value and an unfinished call', async () => {
    const { host, ref, render } = mountEditor();
    const source = prefix + '<computed name="total" value="{{ discount(price, rate) }}">\r\n\r\n{{ discount(max(42, 90), ra';
    await render(source, 'A', 'zh');
    await act(async () => ref.current!.focus({ start: source.length, end: source.length }));
    expect(host.querySelector('[data-function="discount"]')?.textContent).toContain('宿主函数');
    await vi.waitFor(() => expect(host.querySelector('.rhm-function-signature strong')?.textContent).toBe('rate: number'));
    const locations = host.querySelectorAll<HTMLButtonElement>('[data-function-location]');
    expect(locations).toHaveLength(2);
    await act(async () => locations[0].click());
    expect(ref.current!.getSelection()).toEqual({ start: source.indexOf('discount'), end: source.indexOf('discount') + 8 });
  });

  it('retires signature help, panel items and queued CM completions on a text-identical revision', async () => {
    const { host, ref, render, transactions } = mountEditor();
    const source = prefix + '{{ discount(price, ra';
    const view = await render(source);
    await act(async () => ref.current!.focus({ start: source.length, end: source.length }));
    await vi.waitFor(() => expect(host.querySelector('.rhm-function-signature strong')?.textContent).toBe('rate: number'));
    await act(async () => host.querySelector<HTMLButtonElement>('[data-authoring-action="suggest"]')!.click());
    expect(host.querySelector('.authoring-completion-label')?.textContent).toBe('rate');
    await act(async () => { startCompletion(view); });
    const completion = await vi.waitFor(() => {
      const item = currentCompletions(view.state).find(c => c.label === 'rate');
      expect(item?.apply).toBeTypeOf('function');
      return item!;
    });
    const end = view.state.doc.length;
    await render(source, 'A', 'en', true);
    expect(host.querySelector('.authoring-completion')).toBeNull();
    await vi.waitFor(() => expect(host.querySelector('.rhm-function-signature')).toBeNull());
    await act(async () => { if (typeof completion.apply === 'function') completion.apply(view, completion, end - 2, end); });
    expect(ref.current!.getSource()).toBe(source);
    expect(transactions).toHaveLength(0);
    await render(source);
    await vi.waitFor(() => expect(host.querySelector('.rhm-function-signature strong')?.textContent).toBe('rate: number'));
  });

  it('does not finish a deferred scroll after the host has selected another revision', async () => {
    const { ref, render } = mountEditor();
    const source = prefix + '{{ discount(price, rate) }}';
    const view = await render(source);
    const measurements = vi.spyOn(view, 'requestMeasure');
    const start = source.lastIndexOf('rate');
    await act(async () => ref.current!.selectRange({ start, end: start + 4 }));
    const scroll = measurements.mock.calls.map(([request]) => request).find(item => item?.key instanceof CodeEditorController);
    measurements.mockRestore();
    expect(scroll?.write).toBeTypeOf('function');
    await render(source, 'A', 'en', true);
    view.scrollDOM.scrollTop = 10;
    expect(scroll!.read(view)).toBeNull();
    scroll!.write!(55, view);
    expect(view.scrollDOM.scrollTop).toBe(10);
  });

  it('offers an exact diagnostic jump and a single undoable repair in the panel and CM lint menu', async () => {
    const { host, ref, render, transactions } = mountEditor();
    const source = prefix + '{{ discount(price) }}';
    const view = await render(source);
    const position = source.lastIndexOf(')');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-authoring-diagnostic] .authoring-location')!.click());
    expect(ref.current!.getSelection()).toEqual({ start: position, end: position + 1 });
    const actions: Action[] = [];
    forEachDiagnostic(view.state, d => actions.push(...(d.actions ?? [])));
    expect(actions.map(action => action.name)).toEqual(['Insert argument: rate']);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-authoring-fix="insert-argument"]')!.click());
    expect(ref.current!.getSource()).toBe(prefix + '{{ discount(price, rate) }}');
    expect(transactions).toHaveLength(1);
    await act(async () => ref.current!.undo());
    expect(ref.current!.getSource()).toBe(source);
    await render(source, 'B');
    await act(async () => actions[0].apply(view, 0, 0));
    expect(ref.current!.getSource()).toBe(source);
    expect(transactions).toHaveLength(2);
    const fresh: Action[] = [];
    forEachDiagnostic(view.state, d => fresh.push(...(d.actions ?? [])));
    await act(async () => fresh[0].apply(view, 0, 0));
    expect(ref.current!.getSource()).toBe(prefix + '{{ discount(price, rate) }}');
  });

  it('renames only active references and undoes them as one edit', async () => {
    const { host, ref, render, transactions } = mountEditor();
    const suffix = '\r\n\r\nprice {{ "price" }}\r\n\r\n~~~\r\n{{ discount(price, rate) }}\r\n~~~';
    const source = prefix + '{{ discount(price, rate) }}' + suffix;
    await render(source);
    const input = host.querySelector<HTMLInputElement>('[data-authoring-action="rename-input"]')!;
    const button = host.querySelector<HTMLButtonElement>('[data-authoring-action="rename"]')!;
    const rename = async (value: string) => {
      await act(async () => setInputValue(input, value));
      await act(async () => button.click());
    };
    await rename('rate');
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/already exists/);
    expect(transactions).toHaveLength(0);
    await rename('cost');
    expect(ref.current!.getSource()).toBe(prefix.replace('price', 'cost') + '{{ discount(cost, rate) }}' + suffix);
    expect(transactions).toHaveLength(1);
    await act(async () => ref.current!.undo());
    expect(ref.current!.getSource()).toBe(source);
  });
});

describe('onInsertImage', () => {
  const surface = createSurface('hello', { start: 5, end: 5 });

  function createPasteEvent(files?: File[], text = '') {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const getData = vi.fn((type: string) => (type === 'text/plain' ? text : ''));
    Object.defineProperty(event, 'clipboardData', { value: files === undefined ? null : { files, getData } });
    return { event, getData };
  }

  function clickImageMenuItem(container: HTMLElement) {
    const insertTrigger = container.querySelector<HTMLButtonElement>('[data-toolbar-id="insert"]');
    expect(insertTrigger).not.toBeNull();
    act(() => insertTrigger!.click());
    const menu = container.querySelector('.editor-toolbar-insert-menu');
    expect(menu).not.toBeNull();
    const imageItem = Array.from(menu!.querySelectorAll<HTMLButtonElement>('button')).find(
      button => button.textContent?.trim() === 'Image',
    );
    expect(imageItem).not.toBeUndefined();
    act(() => imageItem!.click());
  }

  it('closes the insert menu and fires toolbar request instead of inserting markdown', () => {
    const onEdit = vi.fn();
    const onInsertImage = vi.fn<(request: EditorImageInsertRequest) => void>();
    const container = mountToolbar({ onEdit, onInsertImage }, surface);
    clickImageMenuItem(container);
    expect(onInsertImage).toHaveBeenCalledTimes(1);
    expect(onInsertImage).toHaveBeenCalledWith({ source: 'toolbar' });
    expect(onEdit).not.toHaveBeenCalled();
    expect(container.querySelector('.editor-toolbar-insert-menu')).toBeNull();
  });

  it('keeps the existing insertImage markdown fallback when onInsertImage is omitted', () => {
    const onEdit = vi.fn();
    const container = mountToolbar({ onEdit }, surface);
    clickImageMenuItem(container);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onEdit.mock.calls[0][0].value).toContain('![');
    expect(container.querySelector('.editor-toolbar-insert-menu')).toBeNull();
  });

  it('intercepts paste with files when writable and onInsertImage is provided', () => {
    const onInsertImage = vi.fn<(request: EditorImageInsertRequest) => void>();
    const controller = createController('hello', { onInsertImage });
    const image = new File(['pixels'], 'photo.png', { type: 'image/png' });
    const { event, getData } = createPasteEvent([image], 'ignored');

    expect(controller.view.contentDOM.dispatchEvent(event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(getData).not.toHaveBeenCalled();
    expect(onInsertImage).toHaveBeenCalledTimes(1);
    expect(onInsertImage).toHaveBeenCalledWith({ source: 'paste', files: [image] });
    expect(controller.source).toBe('hello');
  });

  it('ignores paste without files or when readOnly, disabled, or handler is omitted', () => {
    const image = new File(['pixels'], 'photo.png', { type: 'image/png' });
    const onInsertImage = vi.fn<(request: EditorImageInsertRequest) => void>();

    const writable = createController('hello', { onInsertImage });
    const emptyFiles = createPasteEvent([], '!');
    writable.view.contentDOM.dispatchEvent(emptyFiles.event);
    writable.view.contentDOM.dispatchEvent(createPasteEvent(undefined).event);
    expect(emptyFiles.getData).toHaveBeenCalled();
    expect(writable.source).toBe('!hello');

    const readOnly = createController('hello', { readOnly: true, onInsertImage });
    readOnly.view.contentDOM.dispatchEvent(createPasteEvent([image], 'blocked').event);
    expect(readOnly.source).toBe('hello');

    const disabled = createController('hello', { disabled: true, onInsertImage });
    disabled.view.contentDOM.dispatchEvent(createPasteEvent([image], 'blocked').event);
    expect(disabled.source).toBe('hello');

    const noHandler = createController('hello');
    const noHandlerPaste = createPasteEvent([image], 'plain');
    noHandler.view.contentDOM.dispatchEvent(noHandlerPaste.event);
    expect(noHandlerPaste.getData).toHaveBeenCalled();
    expect(noHandler.source).toBe('plainhello');

    expect(onInsertImage).not.toHaveBeenCalled();
  });

  it('delegates paste to CodeMirror in ReactiveMarkdownCodeEditor when onInsertImage is omitted', () => {
    const ref = mountCodeEditor();
    const image = new File(['pixels'], 'photo.png', { type: 'image/png' });
    const { event, getData } = createPasteEvent([image], 'ok');
    act(() => { ref.current!.getEditorElement()!.dispatchEvent(event); });
    expect(getData).toHaveBeenCalled();
    expect(ref.current!.getSource()).toBe('okhello');
  });

  it('wires paste through ReactiveMarkdownCodeEditor when onInsertImage is provided', () => {
    const onInsertImage = vi.fn<(request: EditorImageInsertRequest) => void>();
    const ref = mountCodeEditor({ onInsertImage });
    const image = new File(['pixels'], 'photo.png', { type: 'image/png' });
    const { event, getData } = createPasteEvent([image], 'ignored');
    ref.current!.getEditorElement()!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(getData).not.toHaveBeenCalled();
    expect(onInsertImage).toHaveBeenCalledTimes(1);
    expect(onInsertImage).toHaveBeenCalledWith({ source: 'paste', files: [image] });
    expect(ref.current!.getSource()).toBe('hello');
  });
});

describe('onSelectionChange', () => {
  it('emits deduplicated mapped selections across cursor moves, edits, focus, reset, and CRLF', () => {
    const selections: EditorSelection[] = [];
    const controller = createController('a\r\nb', { onSelectionChange: selection => selections.push(selection) });

    expect(selections).toEqual([]);
    // Moving past CRLF emits the raw CRLF source offset (4, not 3).
    controller.view.dispatch({ selection: { anchor: 3 } });
    expect(selections).toEqual([{ start: 4, end: 4 }]);

    // Identical selection, focus, and blur do not fire redundantly.
    controller.view.dispatch({ selection: { anchor: 3 } });
    controller.view.contentDOM.dispatchEvent(new FocusEvent('focus'));
    controller.view.contentDOM.dispatchEvent(new FocusEvent('blur'));
    expect(selections).toEqual([{ start: 4, end: 4 }]);

    controller.focus({ start: 0, end: 4 });
    controller.focus({ start: 0, end: 4 });
    expect(selections).toEqual([{ start: 4, end: 4 }, { start: 0, end: 4 }]);

    controller.edit({ value: 'a\r\nbc', selection: { start: 5, end: 5 } });
    expect(selections.at(-1)).toEqual({ start: 5, end: 5 });

    controller.setExternal('fresh', true);
    expect(selections.at(-1)).toEqual({ start: 0, end: 0 });
  });

  it('wires onSelectionChange through ReactiveMarkdownCodeEditor', () => {
    const onSelectionChange = vi.fn<(selection: EditorSelection) => void>();
    const ref = mountCodeEditor({ value: 'abcdef', onSelectionChange });

    expect(onSelectionChange).not.toHaveBeenCalled();
    act(() => ref.current!.focus({ start: 1, end: 4 }));
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({ start: 1, end: 4 });
  });
});

describe('createCompletionWorker', () => {
  function createFakeCompletionWorker() {
    const requests: CompletionRequest[] = [];
    const worker = {
      onmessage: null as ((event: { data: CompletionResponse }) => void) | null,
      onerror: null as ((event: unknown) => void) | null,
      onmessageerror: null as (() => void) | null,
      postMessage(request: CompletionRequest) { requests.push(request); },
      terminate: vi.fn(),
    };
    return { worker, requests };
  }

  it('skips the factory below 16 KB', async () => {
    const factory = vi.fn<() => Worker>();
    const controller = createController('<p', { createCompletionWorker: factory });

    typeAtEnd(controller, 'l');
    await vi.waitFor(() => expect(controller.source).toBe('<pl'));
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(factory).not.toHaveBeenCalled();
  });

  it('uses the factory at or above 16 KB, recreates when identity changes, and terminates on destroy', async () => {
    const first = createFakeCompletionWorker();
    const second = createFakeCompletionWorker();
    const firstFactory = vi.fn(() => first.worker as unknown as Worker);
    const secondFactory = vi.fn(() => second.worker as unknown as Worker);

    const longSource = 'Paragraph text.\n\n'.repeat(Math.ceil(completionWorkerThreshold / 17));
    const baseOptions: ControllerOptions = {
      value: longSource, readOnly: false, disabled: false, label: 'Source', locale: 'en',
      createCompletionWorker: firstFactory, onChange() {}, onUpdate() {},
    };
    const controller = createController(longSource, baseOptions);

    typeAtEnd(controller, '<p');
    await vi.waitFor(() => expect(first.requests).toHaveLength(1), { timeout: 3000 });
    expect(firstFactory).toHaveBeenCalledTimes(1);

    controller.setOptions({ ...baseOptions, createCompletionWorker: secondFactory });
    expect(first.worker.terminate).toHaveBeenCalledTimes(1);
    expect(secondFactory).not.toHaveBeenCalled();

    typeAtEnd(controller, 'r');
    await vi.waitFor(() => expect(second.requests).toHaveLength(1), { timeout: 3000 });
    expect(secondFactory).toHaveBeenCalledTimes(1);

    controller.destroy();
    expect(second.worker.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('toolbar Escape -> Tab focus exit and Tab traversal', () => {
  it('moves focus from CodeMirror to the first visible enabled toolbar button on Escape then Tab', () => {
    const { host, root } = createMount();
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    act(() => root.render(
      <ReactiveMarkdownCodeEditor ref={ref} value="hello" onChange={() => {}} analysis={null} />,
    ));

    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.editor-toolbar [data-toolbar-item="true"]'));
    expect(buttons.length).toBeGreaterThan(2);
    // All toolbar buttons stay natively Tab-traversable (no roving tabindex="-1").
    for (const button of buttons) expect(button.getAttribute('tabindex')).toBeNull();

    // Hide the first toolbar button and disable the second to confirm Escape -> Tab skips both.
    buttons[0].style.display = 'none';
    buttons[1].disabled = true;
    const expectedTarget = buttons[2];

    const view = EditorView.findFromDOM(ref.current!.getEditorElement()!)!;
    view.focus();
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Escape' }), 'editor')).toBe(true);
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Tab' }), 'editor')).toBe(true);
    expect(document.activeElement).toBe(expectedTarget);
  });

  it('does not attach ResizeObserver or window resize listeners for toolbar tabindex', () => {
    const observe = vi.fn();
    const addListener = vi.spyOn(window, 'addEventListener');
    vi.stubGlobal('ResizeObserver', class {
      observe = observe;
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
    try {
      mountToolbar();
      expect(observe).not.toHaveBeenCalled();
      expect(addListener.mock.calls.some(([type]) => type === 'resize')).toBe(false);
    } finally {
      addListener.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

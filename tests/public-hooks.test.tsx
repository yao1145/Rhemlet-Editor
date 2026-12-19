/** @vitest-environment jsdom */
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorToolbar } from '../src/components/editor-toolbar';
import { CodeEditorController, type ControllerOptions } from '../src/codemirror/controller';
import { completionWorkerThreshold, type CompletionRequest, type CompletionResponse } from '../src/codemirror/completion-query';
import { ReactiveMarkdownCodeEditor } from '../src/codemirror/ReactiveMarkdownCodeEditor';
import type { ReactiveMarkdownCodeEditorHandle } from '../src/codemirror/types';
import type { EditorSurface } from '../src/contracts/surface';
import type { EditorImageInsertRequest, EditorSelection } from '../src/contracts/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const controllers: CodeEditorController[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  for (const controller of controllers.splice(0)) controller.destroy();
  document.body.replaceChildren();
});

function createController(value: string, overrides: Partial<ControllerOptions> = {}) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const controller = new CodeEditorController(parent, {
    value,
    readOnly: false,
    disabled: false,
    label: 'Source',
    locale: 'en',
    onChange() {},
    onUpdate() {},
    ...overrides,
  });
  controllers.push(controller);
  return controller;
}

function createPasteEvent(files?: File[], text = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const getData = vi.fn((type: string) => (type === 'text/plain' ? text : ''));
  Object.defineProperty(event, 'clipboardData', {
    value: files === undefined ? null : { files, getData },
  });
  return { event, getData };
}

function createFakeWorker() {
  const requests: CompletionRequest[] = [];
  const worker = {
    onmessage: null as ((event: { data: CompletionResponse }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    onmessageerror: null as ((event: unknown) => void) | null,
    postMessage(request: CompletionRequest) {
      requests.push(request);
    },
    terminate: vi.fn(),
  };
  return { worker, requests };
}

function typeAtEnd(controller: CodeEditorController, text: string) {
  const from = controller.view.state.doc.length;
  controller.view.dispatch({
    changes: { from, insert: text },
    selection: { anchor: from + text.length },
    userEvent: 'input.type',
  });
}

describe('onInsertImage', () => {
  const surface: EditorSurface = {
    read: () => ({ value: 'hello', selection: { start: 5, end: 5 } }),
    element: () => null,
    subscribe: () => () => {},
    listenKeyDown: () => () => {},
  };

  function mountToolbar(props: Partial<Parameters<typeof EditorToolbar>[0]> = {}) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root?.render(
      <EditorToolbar
        editorSurface={surface}
        onEdit={() => {}}
        onUndo={() => {}}
        onRedo={() => {}}
        canUndo={false}
        canRedo={false}
        {...props}
      />,
    ));
    return host;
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
    const container = mountToolbar({ onEdit, onInsertImage });

    clickImageMenuItem(container);

    expect(onInsertImage).toHaveBeenCalledTimes(1);
    expect(onInsertImage).toHaveBeenCalledWith({ source: 'toolbar' });
    expect(onEdit).not.toHaveBeenCalled();
    expect(container.querySelector('.editor-toolbar-insert-menu')).toBeNull();
  });

  it('keeps the existing insertImage markdown fallback when onInsertImage is omitted', () => {
    const onEdit = vi.fn();
    const container = mountToolbar({ onEdit });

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

    const notPrevented = controller.view.contentDOM.dispatchEvent(event);

    expect(notPrevented).toBe(false);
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
    const missingClipboard = createPasteEvent(undefined);
    writable.view.contentDOM.dispatchEvent(emptyFiles.event);
    writable.view.contentDOM.dispatchEvent(missingClipboard.event);
    // Handler returned false so CodeMirror's default text paste ran.
    expect(emptyFiles.getData).toHaveBeenCalled();
    expect(writable.source).toBe('!hello');

    const readOnly = createController('hello', { readOnly: true, onInsertImage });
    const readOnlyPaste = createPasteEvent([image], 'blocked');
    readOnly.view.contentDOM.dispatchEvent(readOnlyPaste.event);
    expect(readOnly.source).toBe('hello');

    const disabled = createController('hello', { disabled: true, onInsertImage });
    const disabledPaste = createPasteEvent([image], 'blocked');
    disabled.view.contentDOM.dispatchEvent(disabledPaste.event);
    expect(disabled.source).toBe('hello');

    const noHandler = createController('hello');
    const noHandlerPaste = createPasteEvent([image], 'plain');
    noHandler.view.contentDOM.dispatchEvent(noHandlerPaste.event);
    expect(noHandlerPaste.getData).toHaveBeenCalled();
    expect(noHandler.source).toBe('plainhello');

    expect(onInsertImage).not.toHaveBeenCalled();
  });

  it('delegates paste to CodeMirror in ReactiveMarkdownCodeEditor when onInsertImage is omitted', () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();

    act(() => root?.render(
      <ReactiveMarkdownCodeEditor
        ref={ref}
        value="hello"
        onChange={() => {}}
        analysis={null}
      />,
    ));

    const image = new File(['pixels'], 'photo.png', { type: 'image/png' });
    const { event, getData } = createPasteEvent([image], 'ok');
    act(() => {
      ref.current!.getEditorElement()!.dispatchEvent(event);
    });
    expect(getData).toHaveBeenCalled();
    expect(ref.current!.getSource()).toBe('okhello');
  });

  it('wires paste through ReactiveMarkdownCodeEditor when onInsertImage is provided', () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    const onInsertImage = vi.fn<(request: EditorImageInsertRequest) => void>();

    act(() => root?.render(
      <ReactiveMarkdownCodeEditor
        ref={ref}
        value="hello"
        onChange={() => {}}
        analysis={null}
        onInsertImage={onInsertImage}
      />,
    ));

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
    const controller = createController('a\r\nb', {
      onSelectionChange: selection => selections.push(selection),
    });

    // Initial mount does not emit a redundant change.
    expect(selections).toEqual([]);

    // Moving past CRLF emits the raw CRLF source offset (4, not 3).
    controller.view.dispatch({ selection: { anchor: 3 } });
    expect(selections).toEqual([{ start: 4, end: 4 }]);

    // Identical selection, focus, and blur do not fire redundantly.
    controller.view.dispatch({ selection: { anchor: 3 } });
    controller.view.contentDOM.dispatchEvent(new FocusEvent('focus'));
    controller.view.contentDOM.dispatchEvent(new FocusEvent('blur'));
    expect(selections).toEqual([{ start: 4, end: 4 }]);

    // Programmatic focus with a new range emits once; repeating it deduplicates.
    controller.focus({ start: 0, end: 4 });
    controller.focus({ start: 0, end: 4 });
    expect(selections).toEqual([
      { start: 4, end: 4 },
      { start: 0, end: 4 },
    ]);

    // Edits emit the updated CRLF source selection.
    controller.edit({ value: 'a\r\nbc', selection: { start: 5, end: 5 } });
    expect(selections.at(-1)).toEqual({ start: 5, end: 5 });

    // Document reset emits { start: 0, end: 0 }.
    controller.setExternal('fresh', true);
    expect(selections.at(-1)).toEqual({ start: 0, end: 0 });
  });

  it('wires onSelectionChange through ReactiveMarkdownCodeEditor', () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    const onSelectionChange = vi.fn<(selection: EditorSelection) => void>();

    act(() => root?.render(
      <ReactiveMarkdownCodeEditor
        ref={ref}
        value="abcdef"
        onChange={() => {}}
        analysis={null}
        onSelectionChange={onSelectionChange}
      />,
    ));

    expect(onSelectionChange).not.toHaveBeenCalled();
    act(() => ref.current!.focus({ start: 1, end: 4 }));
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({ start: 1, end: 4 });
  });
});

describe('createCompletionWorker', () => {
  it('skips the factory below 16 KB', async () => {
    const factory = vi.fn<() => Worker>();
    const controller = createController('<p', { createCompletionWorker: factory });

    typeAtEnd(controller, 'l');
    await vi.waitFor(() => expect(controller.source).toBe('<pl'));
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(factory).not.toHaveBeenCalled();
  });

  it('uses the factory at or above 16 KB, recreates when identity changes, and terminates on destroy', async () => {
    const first = createFakeWorker();
    const second = createFakeWorker();
    const firstFactory = vi.fn(() => first.worker as unknown as Worker);
    const secondFactory = vi.fn(() => second.worker as unknown as Worker);

    const longSource = 'Paragraph text.\n\n'.repeat(Math.ceil(completionWorkerThreshold / 17));
    const baseOptions: ControllerOptions = {
      value: longSource,
      readOnly: false,
      disabled: false,
      label: 'Source',
      locale: 'en',
      createCompletionWorker: firstFactory,
      onChange() {},
      onUpdate() {},
    };
    const controller = createController(longSource, baseOptions);

    typeAtEnd(controller, '<p');
    await vi.waitFor(() => expect(first.requests).toHaveLength(1), { timeout: 3000 });
    expect(firstFactory).toHaveBeenCalledTimes(1);

    // Changing createCompletionWorker tears down the old worker and switches factories.
    controller.setOptions({ ...baseOptions, createCompletionWorker: secondFactory });
    expect(first.worker.terminate).toHaveBeenCalledTimes(1);
    expect(secondFactory).not.toHaveBeenCalled();

    typeAtEnd(controller, 'r');
    await vi.waitFor(() => expect(second.requests).toHaveLength(1), { timeout: 3000 });
    expect(secondFactory).toHaveBeenCalledTimes(1);

    // Destroying the controller terminates the replacement worker.
    controller.destroy();
    expect(second.worker.terminate).toHaveBeenCalledTimes(1);
  });
});

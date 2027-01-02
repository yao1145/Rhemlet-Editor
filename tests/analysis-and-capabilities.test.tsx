/** @vitest-environment jsdom */
import { act, createRef, type ComponentProps, type Ref } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeLocalSource,
  completeLocalSource,
  formatLocalSource,
  localCompileOptionsKey,
  LocalCompileScheduler,
  renameLocalBinding,
  type Diagnostic,
  type LocalCompileOptions,
  type LocalCompileWorker,
} from '@rhemlet/engine';
import {
  createLocalComponentCatalogForOptions,
  insertLocalComponentFromOptions,
} from '@rhemlet/engine/authoring';
import type { LocalObserver, LocalTraceEvent } from '@rhemlet/engine/observability';
import type { EditorAuthorAnalysis, ReactiveMarkdownCodeEditorHandle } from '../src';
import { bindingAtOffset } from '../src/authoring/source-selection';
import { ReactiveMarkdownCodeEditor } from '../src/codemirror/ReactiveMarkdownCodeEditor';

const analysisLoaderOverride = vi.hoisted(() => ({
  impl: null as (() => Promise<unknown>) | null,
}));

vi.mock('../src/codemirror/analysis-loader', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/codemirror/analysis-loader')>();
  return {
    ...actual,
    loadPrivateAnalysis: () => (analysisLoaderOverride.impl ?? actual.loadPrivateAnalysis)(),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

interface FakeWorker {
  messages: unknown[];
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: (() => void) | null;
  terminated: boolean;
  postMessage(message: unknown): void;
  terminate(): void;
}
interface CompileRequest {
  id: number;
  source: string;
  options?: LocalCompileOptions;
}
interface RecordedObserver extends LocalObserver {
  diagnostics: Diagnostic[];
  traces: LocalTraceEvent[];
}

function fakeWorker(): FakeWorker {
  const worker: FakeWorker = {
    messages: [],
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminated: false,
    postMessage(message) { worker.messages.push(message); },
    terminate() { worker.terminated = true; },
  };
  return worker;
}

function lastRequest(worker: FakeWorker): CompileRequest | undefined {
  for (let i = worker.messages.length - 1; i >= 0; i--) {
    const msg = worker.messages[i] as Partial<CompileRequest> | null;
    if (msg && typeof msg.source === 'string' && typeof msg.id === 'number') return msg as CompileRequest;
  }
  return undefined;
}

const issue = (message: string, severity: Diagnostic['severity'] = 'error'): Diagnostic => ({
  code: 'local.test.issue',
  message,
  severity,
  range: { start: 0, end: 1 },
  line: 1,
  column: 1,
});

const failedCompileEvent = (id: number, diagnostics: Diagnostic[]) => ({
  data: { id, ok: true, result: { ok: false, diagnostics } },
});

function recordObserver(): RecordedObserver {
  const diagnostics: Diagnostic[] = [];
  const traces: LocalTraceEvent[] = [];
  return {
    diagnostics,
    traces,
    onDiagnostic(diagnostic) { diagnostics.push(diagnostic); },
    onTrace(event) { traces.push(event); },
  };
}

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

type EditorProps = Omit<ComponentProps<typeof ReactiveMarkdownCodeEditor>, 'onChange'> & {
  onChange?: (value: string) => void;
  ref?: Ref<ReactiveMarkdownCodeEditorHandle>;
};

function createHost() {
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  const render = (props: EditorProps) =>
    act(async () => {
      root.render(<ReactiveMarkdownCodeEditor onChange={() => {}} {...props} />);
    });
  return { host, root, render };
}

async function unmount(root: Root) {
  await act(async () => { root.unmount(); });
  const index = roots.indexOf(root);
  if (index >= 0) roots.splice(index, 1);
}

/** Answers the latest request as a failed compile so the scheduler delivers diagnostics. */
async function complete(worker: FakeWorker, diagnostics: Diagnostic[]) {
  const request = lastRequest(worker);
  if (!request) throw new Error('The fake worker has no compile request to answer.');
  await act(async () => { worker.onmessage?.(failedCompileEvent(request.id, diagnostics)); });
}

afterEach(() => {
  analysisLoaderOverride.impl = null;
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const host of hosts.splice(0)) host.remove();
  vi.unstubAllGlobals();
});

describe('deferred private analysis loading', () => {
  it('edits before analysis loads and dispatches only the live source for the surviving owner', async () => {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    const started = vi.fn();
    const schedule = vi.fn();
    const dispose = vi.fn();
    const create = vi.fn(() => ({ schedule, dispose, cancel: vi.fn() }));
    analysisLoaderOverride.impl = () => {
      started();
      return wait.then(() => ({ createPrivateAnalysis: create }));
    };

    const { render } = createHost();
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    let source = 'alpha';
    const renderDoc = (key: string, shared?: boolean) =>
      render({
        ref,
        value: source,
        onChange: v => { source = v; },
        toolbar: false,
        documentKey: key,
        analysis: shared ? null : undefined,
      });

    try {
      await renderDoc('A', true);
      expect(started).not.toHaveBeenCalled();
      await renderDoc('A');
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
      act(() => {
        ref.current!.focus({ start: 5, end: 5 });
        ref.current!.insertText('!');
      });
      expect(source).toBe('alpha!');
      expect(ref.current!.getSelection()).toEqual({ start: 6, end: 6 });

      // Retire A while its import is pending. B must not inherit A's revision.
      await renderDoc('A', true);
      source = 'Beta';
      await renderDoc('B');
      act(() => {
        ref.current!.focus({ start: 4, end: 4 });
        ref.current!.insertText('2');
      });
      expect(create).not.toHaveBeenCalled();
      await act(async () => { open(); await wait; });
      await vi.waitFor(() => expect(schedule).toHaveBeenCalledTimes(1));
      expect(create).toHaveBeenCalledOnce();
      expect(schedule.mock.calls[0]).toEqual(['Beta2', undefined]);
      await renderDoc('B', true);
      expect(dispose).toHaveBeenCalledOnce();
    } finally {
      open();
    }
  });
});

describe('analysis observer boundary', () => {
  const SOURCE = '# Title\n\nBody';

  it('admits shared results only for the active host revision and document, even with identical text', async () => {
    const { host, render } = createHost();
    const source = '前缀🧾\r\n\r\n<number bind="price" initial="200">\r\n\r\n{{ price }}';
    const envelope = { analysis: analyzeLocalSource(source), source, optionsKey: localCompileOptionsKey() };
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    const renderRev = (documentKey: string, revision: number, analysis: EditorAuthorAnalysis | null) =>
      render({ ref, value: source, documentKey, sourceRevision: revision, analysis, diagnostics: [issue('Host')] });
    const current = { ...envelope, revision: 3, documentKey: 'A' };
    const markers = () => host.querySelectorAll('.cm-lint-marker-error').length;
    const locations = () => host.querySelectorAll('[data-binding-location]');

    await renderRev('A', 3, current);
    expect(locations()).toHaveLength(2);
    expect(markers()).toBeGreaterThan(0);
    const stale = locations()[1] as HTMLButtonElement;
    for (const [key, revision, result] of [
      ['A', 4, current], ['B', 3, current], ['A', 5, envelope], ['A', 6, null],
    ] as const) {
      await renderRev(key, revision, result);
      expect(locations()).toHaveLength(0);
      expect(markers()).toBe(0);
      stale.click();
      expect(ref.current!.getSelection()).toEqual({ start: 0, end: 0 });
    }
    await renderRev('B', 7, { ...envelope, revision: 7, documentKey: 'B' });
    expect(locations()).toHaveLength(2);
    await act(async () => { (locations()[1] as HTMLButtonElement).click(); });
    expect(ref.current!.getSelection()).toEqual(envelope.analysis.bindings[0].references[0]);
  });

  it('retires a pending private response when an edit and undo are batched in the same turn', async () => {
    const worker = fakeWorker();
    const { render } = createHost();
    const ref = createRef<ReactiveMarkdownCodeEditorHandle>();
    const received = recordObserver();
    await render({ ref, value: SOURCE, observer: received, createAnalysisWorker: () => worker as unknown as Worker });
    await vi.waitFor(() => expect(lastRequest(worker)).toBeDefined());
    const first = lastRequest(worker)!;
    await act(async () => { ref.current!.insertText('x'); ref.current!.undo(); });
    expect(ref.current!.getSource()).toBe(SOURCE);
    await act(async () => worker.onmessage?.(failedCompileEvent(first.id, [issue('Late')])));
    expect(received.diagnostics).toEqual([]);
    await vi.waitFor(() => expect(lastRequest(worker)?.id).not.toBe(first.id));
    await complete(worker, [issue('Current')]);
    expect(received.diagnostics.map(d => d.message)).toEqual(['Current']);
  });

  it('replaces the private worker on backend changes and yields to host analysis', async () => {
    const workers: { url: string; worker: FakeWorker }[] = [];
    vi.stubGlobal('Worker', class {
      constructor(url: URL) {
        const worker = fakeWorker();
        workers.push({ url: url.href, worker });
        return worker;
      }
    });
    const { render } = createHost();
    const renderBackend = (backend?: 'v2' | 'v3', shared = false) =>
      render({ value: SOURCE, analysisBackend: backend, analysis: shared ? null : undefined });

    await renderBackend();
    await vi.waitFor(() => expect(workers.some(item => item.url.includes('analysis-v3-worker'))).toBe(true));
    const first = workers.find(item => item.url.includes('analysis-v3-worker'))!;
    await renderBackend('v2');
    expect(first.worker.terminated).toBe(true);
    await vi.waitFor(() => expect(workers.some(item => item.url.includes('analysis-worker'))).toBe(true));
    const second = workers.find(item => item.url.includes('analysis-worker'))!;
    await renderBackend('v3', true);
    expect(second.worker.terminated).toBe(true);
    expect(workers.filter(item => item.url.includes('analysis-v3-worker'))).toHaveLength(1);
  });

  it('keeps private analysis usable when Workers are unavailable', async () => {
    const { host, render } = createHost();
    const source = '<number bind="price" initial="2">\n\n{{ price }}';
    await render({ value: source, createAnalysisWorker: () => { throw new Error('Workers disabled'); } });
    await vi.waitFor(() => expect(host.querySelector('[data-binding-name="price"]')).not.toBeNull());
  });

  it('forwards scheduler diagnostics and trace events to the observer prop', async () => {
    const worker = fakeWorker();
    const observer = recordObserver();
    const { render } = createHost();

    await render({ value: SOURCE, observer, createAnalysisWorker: () => worker as unknown as Worker });
    await vi.waitFor(() => expect(lastRequest(worker)).toBeDefined());
    expect(observer.traces.map(event => event.type)).toContain('worker-request');

    await complete(worker, [issue('First issue')]);
    expect(observer.diagnostics.map(d => d.message)).toEqual(['First issue']);
    expect(observer.diagnostics[0]).toMatchObject({ code: 'local.test.issue', severity: 'error', range: { start: 0, end: 1 } });
    expect(observer.traces.some(event => event.type === 'worker-response')).toBe(true);
  });

  it('recreates the scheduler when the observer changes and keeps instances isolated', async () => {
    const workers: FakeWorker[] = [];
    const createAnalysisWorker = () => {
      const worker = fakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    };
    const first = recordObserver();
    const second = recordObserver();
    const { render } = createHost();

    await render({ value: SOURCE, observer: first, createAnalysisWorker });
    await vi.waitFor(() => expect(lastRequest(workers[0])).toBeDefined());
    expect(first.traces.map(event => event.type)).toContain('worker-request');
    const firstRequest = lastRequest(workers[0])!;
    // Keep the old scheduler's pending handler to prove disposal, not just
    // detaching, stops it from delivering to either observer.
    const staleReceive = workers[0].onmessage!;

    await render({ value: SOURCE, observer: second, createAnalysisWorker });
    await vi.waitFor(() => expect(workers.length).toBe(2));
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].onmessage).toBeNull();
    await vi.waitFor(() => expect(lastRequest(workers[1])).toBeDefined());

    await complete(workers[1], [issue('Second issue')]);
    expect(second.diagnostics.map(d => d.message)).toEqual(['Second issue']);

    const diagnosed = first.diagnostics.length;
    const traced = first.traces.length;
    await act(async () => { staleReceive(failedCompileEvent(firstRequest.id, [issue('Stale issue')])); });
    expect(first.diagnostics).toHaveLength(diagnosed);
    expect(first.traces).toHaveLength(traced);
    expect(second.diagnostics.map(d => d.message)).toEqual(['Second issue']);
  });

  it('drops late worker results after unmount cleanup', async () => {
    const worker = fakeWorker();
    const observer = recordObserver();
    const { root, render } = createHost();

    await render({ value: SOURCE, observer, createAnalysisWorker: () => worker as unknown as Worker });
    await vi.waitFor(() => expect(lastRequest(worker)).toBeDefined());
    const request = lastRequest(worker)!;
    const staleReceive = worker.onmessage!;

    await unmount(root);
    expect(worker.terminated).toBe(true);
    expect(worker.onmessage).toBeNull();

    // The disposed scheduler reaches neither observer callback nor onResult.
    const diagnosed = observer.diagnostics.length;
    const traced = observer.traces.length;
    await act(async () => { staleReceive(failedCompileEvent(request.id, [issue('Late issue')])); });
    expect(observer.diagnostics).toHaveLength(diagnosed);
    expect(observer.traces).toHaveLength(traced);
  });

  it('reuses the warm analysis worker across documentKey and compileOptions switches and ignores stale responses', async () => {
    const workers: FakeWorker[] = [];
    const createAnalysisWorker = vi.fn(() => {
      const worker = fakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    });
    const observer = recordObserver();
    const { render } = createHost();

    await render({ value: '# Doc A', documentKey: 'A', observer, createAnalysisWorker });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    await vi.waitFor(() => expect(lastRequest(workers[0])?.source).toBe('# Doc A'));
    const docARequest = lastRequest(workers[0])!;

    // Switch documentKey with new text while Doc A is still in-flight:
    // the warm worker must be reused (not terminated/recreated), Doc A's late
    // response must be discarded, and Doc B must drain onto the same worker.
    await render({ value: '# Doc B', documentKey: 'B', observer, createAnalysisWorker });
    expect(createAnalysisWorker).toHaveBeenCalledTimes(1);
    expect(workers[0].terminated).toBe(false);
    await act(async () => { workers[0].onmessage?.(failedCompileEvent(docARequest.id, [issue('Stale Doc A')])); });
    expect(observer.diagnostics).toEqual([]);
    await vi.waitFor(() => expect(lastRequest(workers[0])?.source).toBe('# Doc B'));
    const docBRequest = lastRequest(workers[0])!;

    // Current response for Doc B is accepted.
    await act(async () => { workers[0].onmessage?.(failedCompileEvent(docBRequest.id, [issue('Current Doc B')])); });
    expect(observer.diagnostics.map(d => d.message)).toEqual(['Current Doc B']);

    // Switch documentKey with identical text: worker still reused and re-scheduled.
    await render({ value: '# Doc B', documentKey: 'C', observer, createAnalysisWorker });
    await vi.waitFor(() => expect(lastRequest(workers[0])?.id).not.toBe(docBRequest.id));
    expect(createAnalysisWorker).toHaveBeenCalledTimes(1);
    expect(workers[0].terminated).toBe(false);
    const docCRequest = lastRequest(workers[0])!;

    // Toggle compileOptions while Doc C is in-flight: worker still reused,
    // Doc C's late response ignored, and the new options request drains next.
    const nextOptions: LocalCompileOptions = { enableCss: false };
    await render({ value: '# Doc B', documentKey: 'C', compileOptions: nextOptions, observer, createAnalysisWorker });
    expect(createAnalysisWorker).toHaveBeenCalledTimes(1);
    expect(workers[0].terminated).toBe(false);
    await act(async () => { workers[0].onmessage?.(failedCompileEvent(docCRequest.id, [issue('Stale Doc C')])); });
    expect(observer.diagnostics.map(d => d.message)).toEqual(['Current Doc B']);
    await vi.waitFor(() => expect(lastRequest(workers[0])?.options).toMatchObject(nextOptions));
    const optRequest = lastRequest(workers[0])!;
    await act(async () => { workers[0].onmessage?.(failedCompileEvent(optRequest.id, [issue('Current Options')])); });
    expect(observer.diagnostics.map(d => d.message)).toEqual(['Current Doc B', 'Current Options']);
  });
});

describe('document capabilities at the editor boundary', () => {
  const MIXED = [
    '<css>',
    'h2 { color: #24549a; }',
    '</css>',
    '',
    '## 人数',
    '',
    '<slider bind="people" label="人数" initial="2" min="1" max="20"',
    '        css="max-width: 24rem; margin-block: 1rem">',
    '',
    '当前人数：{{ people }}',
    '',
    '<iframe title="嵌入样例" srcdoc="<p>嵌入样例</p>"></iframe>',
    '',
    '<javascript>',
    'await rmd.set("people", 10)',
    '</javascript>',
  ].join('\n');

  const CASES = Array.from({ length: 8 }, (_, policy) => ({
    enableCss: Boolean(policy & 1),
    enableJavaScript: Boolean(policy & 2),
    enableExtendedHtml: Boolean(policy & 4),
  }));
  const DEFAULTS: LocalCompileOptions = { enableCss: true, enableJavaScript: false, enableExtendedHtml: false };
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

  it('distinguishes explicit false from an omitted CSS flag in the canonical keys', () => {
    expect(localCompileOptionsKey(undefined)).toBe(localCompileOptionsKey({ enableCss: true }));
    expect(localCompileOptionsKey(undefined)).toBe(localCompileOptionsKey(DEFAULTS));
    expect(localCompileOptionsKey({ enableCss: false })).not.toBe(localCompileOptionsKey(undefined));
    expect(localCompileOptionsKey({ enableCss: false, enableJavaScript: false, enableExtendedHtml: false }))
      .not.toBe(localCompileOptionsKey(undefined));
    expect(new Set(CASES.map(option => localCompileOptionsKey(option))).size).toBe(8);
  });

  it('keeps Rhemlet components, bindings and binding completion under every switch combination', () => {
    const bindingOffset = MIXED.indexOf('{{ people }}') + '{{ peo'.length;
    const tagOffset = MIXED.indexOf('<slider') + '<sli'.length;
    for (const options of [...CASES, undefined] as (LocalCompileOptions | undefined)[]) {
      const analysis = analyzeLocalSource(MIXED, options);
      const people = analysis.bindings.find(binding => binding.name === 'people');
      expect(people).toBeDefined();
      expect(people!.declarations.length).toBeGreaterThan(0);
      expect(people!.references.length).toBeGreaterThan(0);
      expect(analysis.tokens.some(token => token.kind === 'tag')).toBe(true);
      expect(bindingAtOffset(analysis.bindings, bindingOffset)?.binding.name).toBe('people');

      expect(completeLocalSource(MIXED, bindingOffset, options).map(item => item.label)).toContain('people');
      expect(completeLocalSource(MIXED, tagOffset, options).map(item => item.label)).toContain('slider');

      const catalog = createLocalComponentCatalogForOptions(options, 'zh');
      expect(catalog.some(entry => entry.name === 'slider')).toBe(true);
      expect(insertLocalComponentFromOptions(options, 'slider', '', { start: 0, end: 0 }, 'zh').value)
        .toContain('<slider');
    }
  });

  it('keeps declaration text and authoring edits intact under every combination', () => {
    for (const options of [...CASES, undefined] as (LocalCompileOptions | undefined)[]) {
      const formatted = formatLocalSource(MIXED, options);
      expect(formatted).toContain('h2 { color: #24549a; }');
      expect(formatted).toContain('await rmd.set("people", 10)');
      expect(formatted).toContain('srcdoc="<p>嵌入样例</p>"');

      const renamed = renameLocalBinding(MIXED, 'people', 'attendees', options);
      expect(renamed.source).toContain('<slider bind="attendees"');
      expect(renamed.source).toContain('{{ attendees }}');
      expect(renamed.source).toContain('await rmd.set("people", 10)');
      expect(renamed.source).toContain('h2 { color: #24549a; }');
    }
  });

  it('reports author declarations as skipped only when their switch is off', () => {
    const off = analyzeLocalSource(MIXED, { enableCss: false, enableJavaScript: false }).diagnostics;
    const on = analyzeLocalSource(MIXED, { enableCss: true, enableJavaScript: true }).diagnostics;
    const skipped = off.filter(item => item.code === 'local.author.disabled');
    expect(skipped.length).toBeGreaterThanOrEqual(2);
    expect(skipped.every(item => item.range.start >= 0 && item.range.end > item.range.start)).toBe(true);
    expect(on.some(item => item.code === 'local.author.disabled')).toBe(false);
    expect(off.some(item => item.severity === 'error')).toBe(false);
    expect(on.some(item => item.severity === 'error')).toBe(false);
  });

  it('forwards the exact option snapshot through the Worker scheduling entry', async () => {
    const dispatch = async (options?: LocalCompileOptions) => {
      const worker = fakeWorker();
      const scheduler = new LocalCompileScheduler({
        createWorker: () => worker as unknown as LocalCompileWorker,
        onResult() {},
        delay: 5,
      });
      try {
        scheduler.schedule(MIXED, options);
        await sleep(30);
        return lastRequest(worker);
      } finally {
        scheduler.dispose();
      }
    };

    const omitted = await dispatch({ enableJavaScript: true, enableExtendedHtml: true });
    expect(omitted?.source).toBe(MIXED);
    expect(omitted?.options).not.toBeUndefined();
    expect(Object.hasOwn(omitted!.options!, 'enableCss')).toBe(false);
    expect(omitted!.options).toMatchObject({ enableJavaScript: true, enableExtendedHtml: true });

    const explicit = await dispatch({ enableCss: false, enableJavaScript: true, enableExtendedHtml: true });
    expect(explicit?.options).toMatchObject({ enableCss: false, enableJavaScript: true, enableExtendedHtml: true });
    expect(localCompileOptionsKey(omitted?.options)).not.toBe(localCompileOptionsKey(explicit?.options));
  });

  it('forwards the editor compileOptions to its private analysis worker', async () => {
    const worker = fakeWorker();
    const { render } = createHost();
    const compileOptions: LocalCompileOptions = { enableCss: false, enableJavaScript: true, enableExtendedHtml: false };
    const renderWith = async (options: LocalCompileOptions) => {
      await render({ value: MIXED, compileOptions: options, createAnalysisWorker: () => worker as unknown as Worker });
      await vi.waitFor(() => expect(lastRequest(worker)?.options).toMatchObject(options));
    };

    await renderWith(compileOptions);
    const request = lastRequest(worker);
    expect(request?.source).toBe(MIXED);
    expect(request?.options).toMatchObject(compileOptions);
    expect(Object.hasOwn(request!.options!, 'enableCss')).toBe(true);
    expect(request!.options!.enableCss).toBe(false);

    // An options-only change reschedules rather than reusing the previous capability key.
    await renderWith({ ...compileOptions, enableCss: true });
    const after = lastRequest(worker);
    expect(after?.options).toMatchObject({ enableCss: true, enableJavaScript: true, enableExtendedHtml: false });
    expect(localCompileOptionsKey(after?.options)).toBe(
      localCompileOptionsKey({ enableCss: true, enableJavaScript: true, enableExtendedHtml: false }),
    );
  });

  it('accepts shared analysis only under the matching options key', async () => {
    const { host, render } = createHost();
    const compileOptions: LocalCompileOptions = { enableCss: false, enableJavaScript: false, enableExtendedHtml: false };
    const analysis = analyzeLocalSource(MIXED, compileOptions);
    const envelope = { source: MIXED, optionsKey: localCompileOptionsKey(compileOptions), analysis };

    await render({ value: MIXED, compileOptions, analysis: envelope });
    expect(host.querySelector('[data-binding-name="people"]')).not.toBeNull();

    // A result produced under another option set must not decorate this source.
    await render({ value: MIXED, compileOptions, analysis: { ...envelope, optionsKey: localCompileOptionsKey({ enableCss: true }) } });
    expect(host.querySelector('[data-binding-name="people"]')).toBeNull();
  });
});

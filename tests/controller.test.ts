/** @vitest-environment jsdom */
import { completionStatus, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { foldable, syntaxTree } from '@codemirror/language';
import { forEachDiagnostic } from '@codemirror/lint';
import { activateHover, runScopeHandlers } from '@codemirror/view';
import { analyzeLocalSource, createLocalAuthoringLookup } from '@rhemlet/engine/authoring';
import { createLocalConfig, defineLocalTheme } from '@rhemlet/engine/sdk';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CompletionRequest, CompletionResponse } from '../src/codemirror/completion-query';
import { CodeEditorController, type ControllerOptions } from '../src/codemirror/controller';
import { SourceCoordinates } from '../src/codemirror/source-coordinates';
import type { EditorTransaction } from '../src/codemirror/types';

const controllers: CodeEditorController[] = [];
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

function create(value: string, overrides: Partial<ControllerOptions> = {}) {
  const parent = document.createElement('div');
  document.body.append(parent);
  const transactions: EditorTransaction[] = [];
  const controller = new CodeEditorController(parent, {
    value, readOnly: false, disabled: false, label: 'Source', locale: 'en',
    onChange(_value, transaction) { transactions.push(transaction); },
    onUpdate() {}, ...overrides,
  });
  controllers.push(controller);
  return { controller, transactions };
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.destroy();
  document.body.replaceChildren();
});

function typeAtEnd(controller: CodeEditorController, text: string) {
  const from = controller.view.state.doc.length;
  controller.view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
}

const key = (controller: CodeEditorController, value: string) =>
  runScopeHandlers(controller.view, new KeyboardEvent('keydown', { key: value }), 'editor');

const compose = (controller: CodeEditorController, type: 'compositionstart' | 'compositionend') =>
  controller.view.contentDOM.dispatchEvent(new CompositionEvent(type, { bubbles: true }));

const makeIssue = (message: string, start: number, end: number, line = 1, column = 1) => ({
  code: 'local.test', message, severity: 'error' as const, range: { start, end }, line, column,
});

describe('CodeEditorController', () => {
  it('materializes a long LF source only once for a local edit and retains raw edit ranges', () => {
    const block = 'A paragraph with enough text to span many editor chunks.\n\n';
    const source = block.repeat(4600);
    const { controller, transactions } = create(source, { authoring: false });
    const at = block.length * 2300;
    const changes = [{ from: at, to: at + 1, insert: '文' }, { from: at + 4, to: at + 4, insert: '\n' }];
    const applied = vi.spyOn(SourceCoordinates.prototype, 'apply');
    try {
      controller.view.dispatch({ changes, userEvent: 'input.type' });
      expect(applied).toHaveBeenCalledTimes(1);
      expect(transactions).toHaveLength(1);
      const edited = source.slice(0, at) + '文' + source.slice(at + 1, at + 4) + '\n' + source.slice(at + 4);
      expect(transactions[0]).toMatchObject({ previousSource: source, source: edited, changes });
      controller.undo();
      expect(controller.source).toBe(source);
      controller.redo();
      expect(controller.source).toBe(edited);
    } finally {
      applied.mockRestore();
    }
  });

  it('restores nonpreferred raw line endings removed by a native edit', () => {
    const source = '一\r\n二\n三\r四';
    const { controller } = create(source, { authoring: false });
    controller.view.dispatch({ changes: { from: 3, to: 6, insert: '!' }, userEvent: 'input.type' });
    expect(controller.source).toBe('一\r\n二!四');
    controller.undo();
    expect(controller.source).toBe(source);
    controller.redo();
    expect(controller.source).toBe('一\r\n二!四');
  });

  it('publishes decorations and lint in one update and clears them on reset', () => {
    const source = '<number bind="n" label="Value" initial="2">\n\n{{ n }}';
    const analysis = analyzeLocalSource(source);
    const issue = makeIssue('issue', 1, 7, 1, 2);
    const { controller, transactions } = create(source);
    const dispatch = vi.spyOn(controller.view, 'dispatch');
    controller.setAnalysis(analysis, source, [issue]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const messages: string[] = [];
    forEachDiagnostic(controller.view.state, d => messages.push(d.message));
    expect(messages).toEqual(['issue']);
    expect(controller.view.contentDOM.querySelector('.author-token-binding')).not.toBeNull();
    dispatch.mockClear();
    controller.setAnalysis(analysis, source, []);
    expect(dispatch).toHaveBeenCalledTimes(1);
    controller.setAnalysis(analysis, source, [issue]);
    controller.setExternal('New document', true);
    const stale = vi.fn();
    forEachDiagnostic(controller.view.state, stale);
    expect(stale).not.toHaveBeenCalled();
    expect(controller.view.contentDOM.querySelector('.author-token-binding')).toBeNull();
    expect(transactions).toEqual([]);
  });

  it('constructs a complete editor before inserting it into the host shadow root', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const parent = document.createElement('div');
    shadow.append(parent);
    const added: string[] = [];
    const append = parent.appendChild.bind(parent);
    vi.spyOn(parent, 'appendChild').mockImplementation(node => {
      if (node instanceof HTMLElement && node.querySelector('.cm-content')) added.push(node.textContent ?? '');
      return append(node);
    });
    const controller = new CodeEditorController(parent, {
      value: '# Ready', readOnly: false, disabled: false, label: 'Source', locale: 'en', onChange() {}, onUpdate() {},
    });
    controllers.push(controller);
    expect(added).toHaveLength(1);
    expect(added[0]).toContain('# Ready');
    expect(controller.view.root).toBe(shadow);
    expect(parent.firstElementChild).toBe(controller.view.dom);
    expect(shadow.querySelector('style')).not.toBeNull();
    typeAtEnd(controller, '!');
    expect(controller.source).toBe('# Ready!');
    controller.undo();
    expect(controller.source).toBe('# Ready');
  });

  it('drops stale IME results across an identical-text reset and never emits the outgoing commit', async () => {
    const source = '中文🧾\r\n{{ missing }}';
    const { controller, transactions } = create(source);
    compose(controller, 'compositionstart');
    controller.setAnalysis(null, source, [makeIssue('old', 9, 16, 2, 4)]);
    controller.setExternal(source, true);
    typeAtEnd(controller, '中');
    controller.focus({ start: 2, end: 4 });
    compose(controller, 'compositionend');
    await vi.waitFor(() => expect(controller.composing).toBe(false));
    await vi.waitFor(() => expect(controller.source).toBe(source));
    expect(transactions).toHaveLength(0);
    expect(controller.selection()).toEqual({ start: 0, end: 0 });
    const write = vi.fn();
    forEachDiagnostic(controller.view.state, write);
    expect(write).not.toHaveBeenCalled();
  });

  it('ignores wrong-source diagnostics and non-addressable raw ranges instead of clamping them', () => {
    const source = '中🧾\r\ntext';
    const { controller } = create(source);
    const issue = makeIssue('new', 5, 9, 2, 1);
    controller.setAnalysis(null, source, [issue, ...[2, 4, 10, -1].map(start => ({ ...issue, range: { start, end: 9 } }))]);
    controller.setAnalysis(null, 'older', [{ ...issue, message: 'old' }]);
    const messages: string[] = [];
    forEachDiagnostic(controller.view.state, d => messages.push(d.message));
    expect(messages).toEqual(['new']);
    controller.focus(issue.range);
    controller.focus({ start: 2, end: 3 });
    expect(controller.selection()).toEqual(issue.range);
  });

  it('invalidates a picked completion on undo and identical-text document replacement', async () => {
    const { controller } = create('<pl');
    controller.view.dispatch({ selection: { anchor: 3 } });
    startCompletion(controller.view);
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBe('active'));
    const match = currentCompletions(controller.view.state)[0];
    if (typeof match.apply !== 'function') throw new Error('Expected a unique tag command');
    typeAtEnd(controller, 'x');
    controller.undo();
    match.apply(controller.view, match, 1, 3);
    expect(controller.source).toBe('<pl');
    controller.setExternal('<pl', true);
    match.apply(controller.view, match, 1, 3);
    expect(controller.source).toBe('<pl');
    expect(controller.canUndo).toBe(false);
  });

  it('folds an analyzed macro body without including its opening or closing tags', () => {
    const source = [
      '<!-- rhemlet: v1 + macros -->', '<macro name="room">',
      'Ordinary text', '</macro>', '<use macro="room">',
    ].join('\r\n');
    const { controller } = create(source, { authoring: true });
    controller.setAnalysis(analyzeLocalSource(source), source);
    const state = controller.view.state;
    const line = state.doc.line(2);
    const folded = foldable(state, line.from, line.to)!;
    expect(state.sliceDoc(folded.from, folded.to)).toBe('\nOrdinary text\n');
  });

  it('keeps analyzed decorations through an edit and clears them on an empty update', () => {
    const source = ['<!-- rhemlet: v1 + macros -->', '<macro name="room">', 'Text', '</macro>'].join('\r\n');
    const { controller } = create(source, { authoring: true });
    controller.setAnalysis(analyzeLocalSource(source), source);
    const tokens = () => controller.view.dom.querySelectorAll('.author-token').length;
    expect(tokens()).toBeGreaterThan(0);
    typeAtEnd(controller, 'X');
    expect(tokens()).toBeGreaterThan(0);
    controller.setAnalysis(analyzeLocalSource(''), controller.source);
    expect(tokens()).toBe(0);
  });

  it('maps retained decorations through edits and drops tokens the edit touched', () => {
    const comment = '<!-- rhemlet: local-draft-4 + macros -->';
    const source = [comment, '<macro name="room">', 'Text', '</macro>'].join('\r\n');
    const { controller } = create(source, { authoring: true });
    controller.setAnalysis(analyzeLocalSource(source), source);
    controller.view.dispatch({ changes: { from: 0, insert: 'AB' }, userEvent: 'input.type' });
    expect(controller.view.dom.querySelector('.author-token-comment')?.textContent).toBe(comment);
    const inside = controller.source.indexOf('room') + 2;
    controller.view.dispatch({ changes: { from: inside, insert: 'X' }, userEvent: 'input.type' });
    expect(controller.view.dom.querySelector('.author-token-string')).toBeNull();
  });

  it('suggests a component while typing and accepts it with Tab as one undo step', async () => {
    const { controller, transactions } = create('# Chart\r\n\r\n');
    typeAtEnd(controller, 'pl');
    await vi.waitFor(() => expect(currentCompletions(controller.view.state).map(item => item.label)).toEqual(['plot']), { timeout: 3000 });

    expect(key(controller, 'Tab')).toBe(true);
    const template = createLocalAuthoringLookup().tag('plot')!.insertText.replaceAll('\n', '\r\n');
    expect(controller.source).toBe('# Chart\r\n\r\n' + template);
    expect(transactions.at(-1)?.changes).toEqual([{ from: 11, to: 13, insert: template }]);
    controller.undo();
    expect(controller.source).toBe('# Chart\r\n\r\npl');
  });

  it('accepts a unique tag immediately and continues with attribute suggestions', async () => {
    const { controller } = create('');
    typeAtEnd(controller, '<pl');
    expect(key(controller, 'Tab')).toBe(true);
    expect(controller.source).toBe('<plot');

    typeAtEnd(controller, ' x');
    await vi.waitFor(() => expect(currentCompletions(controller.view.state).map(item => item.label)).toEqual(['x-label']));
    key(controller, 'Tab');
    expect(controller.source).toBe('<plot x-label');
  });

  it('groups required attribute suggestions first and accepts the first with Tab', async () => {
    const { controller } = create('<progress');
    typeAtEnd(controller, ' ');
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBe('active'));

    const [first, ...rest] = currentCompletions(controller.view.state);
    expect(first).toMatchObject({ label: 'label', section: { name: 'Required attributes' } });
    expect(rest.find(item => item.label === 'value')).toMatchObject({ section: { name: 'Required attributes' } });
    expect(rest.find(item => item.label === 'max')).toMatchObject({ section: { name: 'Optional attributes' } });
    key(controller, 'Tab');
    expect(controller.source).toBe('<progress label');
  });

  it('ranks macro inputs before optional output bindings', async () => {
    const source = [
      '<!-- rhemlet: local-draft-4 + macros -->', '',
      '<macro name="seat" params="title" outputs="count">',
      '<number bind="count" label="{{title}}">', '</macro>', '', '<use macro="seat"',
    ].join('\n');
    const { controller } = create(source);
    typeAtEnd(controller, ' ');
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBe('active'), { timeout: 3000 });

    expect(currentCompletions(controller.view.state)).toMatchObject([
      { label: 'title', section: { name: 'Required attributes' } },
      { label: 'bind-count', section: { name: 'Optional attributes' } },
    ]);
    expect(key(controller, 'Tab')).toBe(true);
    expect(controller.source).toBe(source + ' title');
  });

  it.each(['```\n', '<!--\n', 'Some prose '])('keeps component shorthand inactive after %j', async prefix => {
    const { controller } = create(prefix);
    typeAtEnd(controller, 'pl');
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBeNull());
    expect(currentCompletions(controller.view.state)).toEqual([]);
    key(controller, 'Tab');
    expect(controller.source).not.toContain('<plot');
  });

  it('keeps Enter as a Markdown newline even when a suggestion is visible', async () => {
    const { controller } = create('');
    typeAtEnd(controller, 'pl');
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBe('active'));
    key(controller, 'Enter');
    expect(controller.source).toBe('pl\n');
  });

  it('keeps the remainder of a tag when accepting at an existing suffix', async () => {
    const { controller } = create('<plot>');
    controller.view.dispatch({ selection: { anchor: 3 } });
    startCompletion(controller.view);
    await vi.waitFor(() => expect(completionStatus(controller.view.state)).toBe('active'));
    key(controller, 'Tab');
    expect(controller.source).toBe('<plot>');
    expect(controller.selection()).toEqual({ start: 5, end: 5 });
  });

  it('ignores a pending completion after an edit in a long document', async () => {
    const requests: CompletionRequest[] = [];
    const worker = {
      onmessage: null as ((event: { data: CompletionResponse }) => void) | null,
      postMessage(request: CompletionRequest) { requests.push(request); },
      terminate: vi.fn(),
    };
    vi.stubGlobal('Worker', function () { return worker; });
    try {
      const original = 'Paragraph text.\n\n'.repeat(1100);
      const { controller } = create(original);
      typeAtEnd(controller, '<p');
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 3000 });
      typeAtEnd(controller, 'r');
      const send = (index: number, label: string) => {
        const { id, offset } = requests[index];
        worker.onmessage?.({ data: { id, items: [{ kind: 'tag', label, insertText: label, range: { start: original.length + 1, end: offset } }] } });
      };
      send(0, 'plot');
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 3000 });
      send(1, 'progress');
      await vi.waitFor(() => expect(currentCompletions(controller.view.state).map(item => item.label)).toEqual(['progress']), { timeout: 3000 });
      expect(key(controller, 'Tab')).toBe(true);
      expect(controller.source).toBe(original + '<progress');
      controller.undo();
      expect(controller.source).toBe(original + '<pr');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows localized schema help for a real tag and closes it when its source changes', async () => {
    const source = '`<plot>`\r\n\r\n<plot>\r\n$$ y=x^2 $$\r\n</plot>';
    const { controller } = create(source, { locale: 'zh', readOnly: true });
    controller.setAnalysis(analyzeLocalSource(source), source);
    activateHover(controller.view, 3, 1);
    expect(document.querySelector('.rhm-component-hover')).toBeNull();
    activateHover(controller.view, 11, 1);
    await vi.waitFor(() => expect(document.querySelector('.rhm-component-hover')?.textContent ?? '').toContain('函数曲线'));
    const help = document.querySelector('.rhm-component-hover')!;
    expect(help.textContent).toContain('x-label');
    expect(help.textContent).toContain('200');
    expect([...help.querySelectorAll('h4')].map(heading => heading.textContent)).toEqual(['可选属性']);
    controller.setExternal('ordinary text');
    expect(document.querySelector('.rhm-component-hover')).toBeNull();
  });

  it('lists required and optional properties in separate hover groups', async () => {
    const source = '<progress label="Build" value="50" />';
    const { controller } = create(source);
    controller.setAnalysis(analyzeLocalSource(source), source);
    activateHover(controller.view, 2, 1);
    await vi.waitFor(() => expect(document.querySelector('.rhm-component-hover')).not.toBeNull());

    const groups = [...document.querySelectorAll('.rhm-component-hover section')];
    expect(groups.map(group => group.querySelector('h4')?.textContent)).toEqual(['Required attributes', 'Optional attributes']);
    expect([...groups[0].querySelectorAll('dt')].map(term => term.textContent)).toEqual(['label', 'value']);
    expect([...groups[1].querySelectorAll('dt')].map(term => term.textContent)).toContain('max');
  });

  it('shows the selected theme’s font aliases in text hover', async () => {
    const theme = defineLocalTheme({ id: 'tests/paper', name: 'paper', version: '1.0.0', css: [], fonts: { display: 'Georgia' } });
    const compileOptions = { config: createLocalConfig({ themes: [theme], fonts: { brand: 'Arial' } }) };
    const source = '<theme name="paper">\n\n<text font="display">Note</text>';
    const { controller } = create(source, { compileOptions });
    controller.setAnalysis(analyzeLocalSource(source, compileOptions), source);
    activateHover(controller.view, source.indexOf('<text') + 2, 1);
    await vi.waitFor(() => expect(document.querySelector('.rhm-component-hover')?.textContent).toContain('sans | serif | mono | brand | display'));
  });

  it('applies an edit and reports the raw-source change', () => {
    const { controller, transactions } = create('hello');
    controller.edit({ value: '**hello**', selection: { start: 2, end: 7 } });
    expect(controller.source).toBe('**hello**');
    expect(controller.selection()).toEqual({ start: 2, end: 7 });
    expect(transactions.at(-1)).toMatchObject({
      previousSource: 'hello', source: '**hello**', changes: [{ from: 0, to: 5, insert: '**hello**' }],
    });
  });

  it('keeps CRLF line endings in the model and selection mapping', () => {
    const { controller } = create('a\r\nb');
    controller.edit({ value: 'a\r\nbc', selection: { start: 5, end: 5 } });
    expect(controller.model.text).toBe('a\nbc');
    expect(controller.source).toBe('a\r\nbc');
    expect(controller.selection()).toEqual({ start: 5, end: 5 });
    expect(controller.canUndo).toBe(true);
  });

  it('ignores edits while read-only', () => {
    const { controller, transactions } = create('fixed', { readOnly: true });
    controller.edit({ value: 'changed', selection: { start: 0, end: 0 } });
    expect(controller.source).toBe('fixed');
    expect(transactions).toHaveLength(0);
  });

  it('supports GFM strikethrough, HTML tag parsing, and markdown list continuation', () => {
    const source = '- item\n~~gone~~\n<number bind="n">';
    const { controller } = create(source);
    const tree = syntaxTree(controller.view.state);
    expect(tree.resolveInner(source.indexOf('gone') + 1).name).toBe('Strikethrough');
    expect(tree.resolveInner(source.indexOf('number') + 1).name).toBe('TagName');
    expect(tree.resolveInner(source.indexOf('bind') + 1).name).toBe('AttributeName');
    expect([...controller.view.dom.querySelectorAll('.rhm-syntax-tag')].map(el => el.textContent)).toContain('number');
    expect(controller.view.dom.querySelector('.rhm-syntax-attribute')?.textContent).toBe('bind');
    expect([...controller.view.dom.querySelectorAll('.rhm-syntax-markdown')].map(el => el.textContent)).toContain('gone');
    controller.view.dispatch({ selection: { anchor: 6 } });
    expect(key(controller, 'Enter')).toBe(true);
    expect(controller.source.startsWith('- item\n- ')).toBe(true);
  });

  it('preserves engine diagnostics and shows localized severity on hover', async () => {
    const { controller } = create('alpha beta', { locale: 'zh' });
    controller.setAnalysis(null, 'alpha beta', [
      { code: 'local.parse.unclosed', message: 'Unclosed block', severity: 'error', range: { start: 0, end: 5 }, line: 1, column: 1 },
      { code: 'local.parse.spacing', message: 'Spacing hint', severity: 'warning', range: { start: 6, end: 10 }, line: 1, column: 7 },
    ]);

    const diagnostics: { from: number; to: number; severity: string; message: string }[] = [];
    forEachDiagnostic(controller.view.state, d => {
      diagnostics.push({ from: d.from, to: d.to, severity: d.severity, message: d.message });
    });
    expect(diagnostics).toEqual([
      { from: 0, to: 5, severity: 'error', message: 'Unclosed block' },
      { from: 6, to: 10, severity: 'warning', message: 'Spacing hint' },
    ]);

    for (const [pos, severity, label, message] of [[2, 'error', '错误', 'Unclosed block'], [8, 'warning', '警告', 'Spacing hint']] as const) {
      activateHover(controller.view, pos, 1);
      const row = () => document.querySelector('.cm-tooltip-lint > .cm-diagnostic-' + severity);
      await vi.waitFor(() => expect(row()?.querySelector('.rhm-diagnostic-severity')?.textContent).toBe(label));
      expect(row()?.querySelector('.cm-diagnosticText > span:last-child')?.textContent).toBe(message);
    }
  });
});

describe('streaming source updates', () => {
  it('applies rapid snapshots without resetting selection, scroll, or history', () => {
    const { controller, transactions } = create('Title\n\nBody');
    controller.edit({ value: 'Title\n\nBody!', selection: { start: 8, end: 8 } });
    controller.view.scrollDOM.scrollTop = 240;
    for (const chunk of [' one', ' two', ' three', ' four']) controller.setExternal(controller.source + chunk);

    expect(controller.source).toBe('Title\n\nBody! one two three four');
    expect(controller.selection()).toEqual({ start: 8, end: 8 });
    expect(controller.view.scrollDOM.scrollTop).toBe(240);
    expect(controller.canUndo).toBe(true);
    expect(transactions).toHaveLength(1);
    controller.undo();
    expect(controller.source).toBe('Title\n\nBody one two three four');
  });

  it('maps the selection through an insertion before the cursor', () => {
    const { controller } = create('abcdef');
    controller.view.dispatch({ selection: { anchor: 4, head: 6 } });
    controller.setExternal('XXabcdef');
    expect(controller.source).toBe('XXabcdef');
    expect(controller.selection()).toEqual({ start: 6, end: 8 });
  });

  it('keeps CRLF source and mapping across snapshots', () => {
    const { controller } = create('a\r\nb');
    controller.view.dispatch({ selection: { anchor: 3 } });
    controller.setExternal('a\r\nbc');
    expect(controller.source).toBe('a\r\nbc');
    expect(controller.model.text).toBe('a\nbc');
    expect(controller.selection()).toEqual({ start: 4, end: 4 });
  });

  it('does not report host-applied updates', () => {
    const { controller, transactions } = create('alpha');
    controller.setExternal('alpha beta');
    controller.setExternal('alpha beta gamma');
    expect(controller.source).toBe('alpha beta gamma');
    expect(transactions).toHaveLength(0);
  });

  it('applies snapshots in place while read-only', () => {
    const { controller, transactions } = create('fixed', { readOnly: true });
    controller.setExternal('fixed text');
    expect(controller.source).toBe('fixed text');
    expect(transactions).toHaveLength(0);
  });

  it('defers snapshots during composition and applies the latest afterwards', async () => {
    const { controller, transactions } = create('abc');
    controller.view.dispatch({ selection: { anchor: 1 } });
    compose(controller, 'compositionstart');
    expect(controller.composing).toBe(true);

    controller.setExternal('abc one');
    controller.setExternal('abc one two');
    expect(controller.source).toBe('abc');
    expect(transactions).toHaveLength(0);

    compose(controller, 'compositionend');
    await settle();
    expect(controller.composing).toBe(false);
    expect(controller.source).toBe('abc one two');
    expect(controller.selection()).toEqual({ start: 1, end: 1 });
    expect(transactions).toHaveLength(0);
  });

  it('applies the host snapshot after composition committed text', async () => {
    const { controller } = create('abc');
    controller.view.dispatch({ selection: { anchor: 1 } });
    compose(controller, 'compositionstart');
    // CodeMirror commits the IME text before compositionend reaches the host.
    controller.view.dispatch({ changes: { from: 2, insert: 'X' }, selection: { anchor: 3 } });
    expect(controller.source).toBe('abXc');

    controller.setExternal('abXc from host');
    expect(controller.source).toBe('abXc');

    compose(controller, 'compositionend');
    await settle();
    expect(controller.composing).toBe(false);
    expect(controller.source).toBe('abXc from host');
  });

  it('defers a document switch during composition and resets afterwards', async () => {
    const { controller, transactions } = create('old text');
    controller.edit({ value: 'old text!', selection: { start: 4, end: 4 } });
    compose(controller, 'compositionstart');

    controller.setExternal('new document', true);
    controller.setExternal('new document!');
    expect(controller.source).toBe('old text!');

    compose(controller, 'compositionend');
    await settle();
    expect(controller.source).toBe('new document!');
    expect(controller.selection()).toEqual({ start: 0, end: 0 });
    expect(controller.canUndo).toBe(false);
    expect(transactions).toHaveLength(1);
  });

  it('resets state when documentKey changes', () => {
    const { controller, transactions } = create('first document');
    controller.edit({ value: 'first document!', selection: { start: 6, end: 6 } });
    controller.view.scrollDOM.scrollTop = 90;

    controller.setExternal('second document', true);
    expect(controller.source).toBe('second document');
    expect(controller.selection()).toEqual({ start: 0, end: 0 });
    expect(controller.view.scrollDOM.scrollTop).toBe(0);
    expect(controller.canUndo).toBe(false);
    expect(transactions).toHaveLength(1);
  });

  it('resets state for replacements unrelated to the current document', () => {
    const { controller } = create('alpha beta gamma');
    controller.view.dispatch({ selection: { anchor: 5 } });
    controller.view.scrollDOM.scrollTop = 80;
    controller.setExternal('something else entirely');
    expect(controller.source).toBe('something else entirely');
    expect(controller.selection()).toEqual({ start: 0, end: 0 });
    expect(controller.view.scrollDOM.scrollTop).toBe(0);
  });
});

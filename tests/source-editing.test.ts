import { describe, expect, it, vi } from 'vitest';
import { SourcePositionIndex } from '../src/authoring/source-positions';
import { bindingAtOffset, mapOffsetAcrossSources, mapOffsetThroughEdits } from '../src/authoring/source-selection';
import {
  completionWorkerThreshold,
  createCompletionQuery,
  type CompletionRequest,
  type CompletionResponse,
} from '../src/codemirror/completion-query';
import { isSourceRange, SourceCoordinates } from '../src/codemirror/source-coordinates';
import {
  formatBold,
  formatBulletList,
  formatHeading,
  formatInlineCode,
  formatItalic,
  formatTaskList,
  indentSelection,
  insertLink,
  insertTable,
  insertTemplate,
  outdentSelection,
  readFormatState,
} from '../src/commands';

const BOM = String.fromCharCode(0xfeff);

describe('SourcePositionIndex', () => {
  it.each(['', 'abc', 'one\ntwo\n', '\nfirst', 'a\r\nb\nc', 'a\rb', '😀\nx😀y'])(
    'indexes LF/UTF16 positions in %j',
    source => {
      const index = new SourcePositionIndex(source);
      for (let at = 0; at <= source.length; at++) {
        const prefix = source.slice(0, at);
        const line = prefix.split('\n').length;
        const column = at - (prefix.lastIndexOf('\n') + 1) + 1;
        expect(index.position(at)).toEqual({ line, column });
      }
      expect(index.position(-10)).toEqual({ line: 1, column: 1 });
      expect(index.position(source.length + 10)).toEqual(index.position(source.length));
    },
  );

  it('reuses the index across many reference lookups', () => {
    const index = new SourcePositionIndex('x\n'.repeat(10000));
    for (let line = 1; line <= 10000; line++) expect(index.position((line - 1) * 2)).toEqual({ line, column: 1 });
  });

  it('resolves backward and forward locations across a partially indexed source', () => {
    const source = '😀\nalpha\r\nbeta\n\nend', index = new SourcePositionIndex(source);
    for (const at of [1, 9, 4, 2, 8, source.length, 0, 14, 10, 3]) {
      const prefix = source.slice(0, at);
      expect(index.position(at)).toEqual({ line: prefix.split('\n').length, column: at - prefix.lastIndexOf('\n') });
    }
  });
});

describe('authoring selection projections', () => {
  it('selects the narrowest binding range and preserves declaration priority for ties', () => {
    const broad = { name: 'broad', declarations: [{ start: 0, end: 12 }], references: [] };
    const narrow = { name: 'narrow', declarations: [{ start: 3, end: 6 }], references: [{ start: 3, end: 6 }] };
    expect(bindingAtOffset([broad, narrow], 4)).toEqual({ binding: narrow, role: 'declaration' });
    expect(bindingAtOffset([broad, narrow], 6)?.binding.name).toBe('narrow');
    expect(bindingAtOffset([broad, narrow], 13)).toBeNull();
  });

  it('keeps the prefix and suffix selected when formatting changes the middle', () => {
    expect(mapOffsetAcrossSources('abcXdef', 'abcLONGdef', 2)).toBe(2);
    expect(mapOffsetAcrossSources('abcXdef', 'abcLONGdef', 5)).toBe(8);
    expect(mapOffsetAcrossSources('abcXdef', 'abcLONGdef', 100)).toBe(10);
    expect(mapOffsetAcrossSources('abcXdef', 'abcLONGdef', -1)).toBe(0);
    expect(mapOffsetAcrossSources('same', 'same', 2)).toBe(2);
  });

  it('maps carets through sorted rename replacements without mutating their order', () => {
    const edits = [{ range: { start: 8, end: 11 }, text: 'n' }, { range: { start: 0, end: 3 }, text: 'name' }];
    expect(mapOffsetThroughEdits(5, edits)).toBe(6);
    expect(mapOffsetThroughEdits(9, edits)).toBe(10);
    expect(mapOffsetThroughEdits(12, edits)).toBe(11);
    expect(edits[0].range.start).toBe(8);
  });
});

describe('SourceCoordinates', () => {
  it('preflights raw UTF-16 before mapping a jump, fix or diagnostic to CM', () => {
    const source = '中文🧾\r\nx';
    expect(isSourceRange(source, { start: 2, end: 4 })).toBe(true);
    expect(isSourceRange(source, { start: 6, end: 7 })).toBe(true);
    expect(isSourceRange(source, { start: 7, end: 7 })).toBe(true);
    for (const invalid of [-1, 0.5, NaN, 3, 5, 8, Infinity]) {
      expect(isSourceRange(source, { start: invalid, end: 7 })).toBe(false);
      expect(isSourceRange(source, { start: 0, end: invalid })).toBe(false);
    }
    expect(isSourceRange(source, { start: 6, end: 4 })).toBe(false);
  });

  it.each(['', 'text', 'a\nb', 'a\r\nb', 'a\rb', BOM + '😀\r\nx\ny\rz'])(
    'maps original UTF16 positions for %j',
    source => {
      const map = new SourceCoordinates(source);
      expect(map.text).toBe(source.replace(/\r\n?/g, '\n'));
      for (let view = 0; view <= map.text.length; view++) expect(map.toView(map.toSource(view))).toBe(view);
      expect(map.toSource(-20)).toBe(0);
      expect(map.toSource(1e9)).toBe(source.length);
      expect(map.toView(1e9)).toBe(map.text.length);
    },
  );

  it('uses a left bias inside CRLF and retains BOM/emoji', () => {
    const map = new SourceCoordinates(BOM + '😀\r\nx');
    expect(map.toView(3)).toBe(3);
    expect(map.toView(4)).toBe(3);
    expect(map.toView(5)).toBe(4);
    expect(map.toSource(4)).toBe(5);
  });

  it('preserves untouched mixed line endings and returns original-source edits', () => {
    const map = new SourceCoordinates('a\r\nb\nc\rd');
    expect(map.preferredLineBreak).toBe('\r\n');
    expect(map.apply([{ from: 2, to: 3, insert: 'B\nX' }, { from: 6, to: 7, insert: 'D' }])).toEqual({
      source: 'a\r\nB\r\nX\nc\rD',
      changes: [{ from: 3, to: 4, insert: 'B\r\nX' }, { from: 7, to: 8, insert: 'D' }],
    });
  });

  it('deletes complete CRLF breaks, and orders same-position insertions', () => {
    expect(new SourceCoordinates('a\r\nb').apply([{ from: 1, to: 2, insert: '' }]).source).toBe('ab');
    expect(new SourceCoordinates('').apply([{ from: 0, to: 0, insert: 'a' }, { from: 0, to: 0, insert: 'b' }]).source).toBe('ab');
  });

  it.each([
    { changes: [{ from: -1, to: 1, insert: '' }] },
    { changes: [{ from: 0, to: 20, insert: '' }] },
    { changes: [{ from: 0.5, to: 1, insert: '' }] },
    { changes: [{ from: 1, to: 3, insert: '' }, { from: 2, to: 3, insert: '' }] },
  ])('rejects invalid edits %j', ({ changes }) => {
    expect(() => new SourceCoordinates('abcd').apply(changes)).toThrow();
  });

  it('handles long LF and mixed files without changing preferred line endings or raw ranges', () => {
    const body = '中文 alphabet 😀 '.repeat(2500);
    const source = body + '\n' + body + '\r\n' + body + '\r';
    const mixed = new SourceCoordinates(source);
    expect(mixed.text).toBe(body + '\n' + body + '\n' + body + '\n');
    expect(mixed.preferredLineBreak).toBe('\n');
    const secondBreak = body.length * 2 + 1;
    expect(mixed.toView(secondBreak + 1)).toBe(secondBreak);
    expect(mixed.toSource(secondBreak + 1)).toBe(secondBreak + 2);
    expect(new SourceCoordinates(body + '\n', '\r\n').preferredLineBreak).toBe('\r\n');
  });

  it('retains the preferred break after deleting the final newline', () => {
    const original = new SourceCoordinates('a\r\nb');
    const next = new SourceCoordinates(original.apply([{ from: 1, to: 2, insert: '' }]).source, original.preferredLineBreak);
    expect(next.apply([{ from: 1, to: 1, insert: '\n' }]).source).toBe('a\r\nb');
  });
});

describe('command entry', () => {
  it('wraps and unwraps inline markers without changing the input string', () => {
    const source = 'hello world';
    const edit = formatBold(source, { start: 0, end: 5 });
    expect(edit.value).toBe('**hello** world');
    expect(edit.selection).toEqual({ start: 2, end: 7 });
    expect(source).toBe('hello world');
    expect(formatItalic('*hi*', { start: 0, end: 4 }).value).toBe('hi');
  });

  it('inserts localized placeholders for empty selections', () => {
    expect(formatBold('', { start: 0, end: 0 }, 'zh').value).toBe('**粗体文字**');
    expect(insertLink('', { start: 0, end: 0 }, 'zh').value).toBe('[链接文字](https://example.com)');
    expect(formatBold('', { start: 0, end: 0 }).value).toBe('**bold text**');
  });

  it('applies a heading to every covered line', () => {
    expect(formatHeading('a\nb\nc', { start: 0, end: 5 }, 2).value).toBe('## a\n## b\n## c');
  });

  it('toggles bullet and task prefixes', () => {
    expect(formatBulletList('a\nb', { start: 0, end: 3 }).value).toBe('- a\n- b');
    expect(formatTaskList('todo', { start: 0, end: 4 }).value).toBe('- [ ] todo');
  });

  it('indents and outdents covered lines', () => {
    expect(indentSelection('a\nb', { start: 0, end: 3 }).value).toBe('  a\n  b');
    expect(outdentSelection('    a\n  b', { start: 0, end: 9 }).value).toBe('  a\nb');
  });

  it('inserts a block table with its first cell selected', () => {
    const edit = insertTable('before after', { start: 7, end: 7 });
    expect(edit.value.startsWith('before \n\n| Column 1 |')).toBe(true);
    expect(edit.value.slice(edit.selection.start, edit.selection.end)).toBe('Example 1');
  });

  it('resolves selection, fallback, select and caret template tokens', () => {
    expect(insertTemplate('abc', { start: 0, end: 3 }, '**{{selection}}**').value).toBe('**abc**');
    expect(insertTemplate('', { start: 0, end: 0 }, '{{selection:Fallback}}').selection).toEqual({ start: 0, end: 8 });
    expect(insertTemplate('', { start: 0, end: 0 }, '{{select:Target}}').selection).toEqual({ start: 0, end: 6 });
    expect(insertTemplate('foo', { start: 1, end: 1 }, 'A{{caret}}B').value).toBe('fABoo');
  });

  it('leaves ordinary reactive expressions untouched', () => {
    expect(insertTemplate('', { start: 0, end: 0 }, 'Value: {{ 40 }}, cursor{{caret}}.').value)
      .toBe('Value: {{ 40 }}, cursor.');
  });

  it('clamps and orders out-of-range selections', () => {
    const wide = formatBold('abc', { start: 99, end: -3 });
    expect(wide.value).toBe('**abc**');
    expect(wide.selection).toEqual({ start: 2, end: 5 });
    expect(formatInlineCode('', { start: -1, end: 1 }).value).toBe('`code`');
  });

  it('reads block and inline formatting at the caret', () => {
    const task = readFormatState('- [x] **call** mom', { start: 10, end: 10 });
    expect(task).toMatchObject({ list: 'task', bold: true, italic: false });
    expect(readFormatState('title\n## second', { start: 9, end: 9 }).headingLevel).toBe(2);
    expect(readFormatState('#nospace', { start: 2, end: 2 }).headingLevel).toBe(0);
    expect(readFormatState('`code`', { start: 1, end: 5 }).inlineCode).toBe(true);
  });
});

describe('completion queries', () => {
  const longSource = 'ordinary paragraph\n\n'.repeat(completionWorkerThreshold / 20) + '<pl';
  const plot = [
    { kind: 'tag', label: 'plot', insertText: 'plot', range: { start: longSource.length - 2, end: longSource.length } },
  ] satisfies CompletionResponse['items'];

  it('keeps short documents synchronous without starting a Worker', () => {
    const factory = vi.fn<() => Worker>();
    const query = createCompletionQuery(factory);
    expect(query.run('<pl', 3)).toMatchObject([{ label: 'plot' }]);
    expect(factory).not.toHaveBeenCalled();
  });

  it('keeps one in-flight job and posts only the newest waiting query', async () => {
    const requests: CompletionRequest[] = [];
    const worker = {
      onmessage: null as ((event: { data: CompletionResponse }) => void) | null,
      postMessage(request: CompletionRequest) { requests.push(structuredClone(request)); },
      terminate: vi.fn(),
    };
    const factory = vi.fn(() => worker as unknown as Worker);
    const query = createCompletionQuery(factory);
    const oldOwner = {};
    const old = query.run(longSource, longSource.length, { observer: { onTrace: () => {} } }, oldOwner);
    expect(requests[0].options?.observer).toBeUndefined();
    const superseded = query.run(longSource + 'a', longSource.length + 1);
    const next = query.run(longSource, longSource.length);
    query.cancel(oldOwner);
    expect(requests).toHaveLength(1);
    expect(await old).toEqual([]);
    expect(await superseded).toEqual([]);
    worker.onmessage?.({ data: { id: requests[0].id, items: [] } });
    expect(requests.map(item => item.source)).toEqual([longSource, longSource]);
    expect(requests[1].id).toBe(requests[0].id + 2);
    worker.onmessage?.({ data: { id: requests[0].id, items: [] } });
    worker.onmessage?.({ data: { id: requests[1].id, items: plot } });
    expect(await next).toEqual(plot);
    expect(factory).toHaveBeenCalledTimes(1);
    query.destroy();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('falls back to the engine when the platform cannot create a Worker', () => {
    const query = createCompletionQuery(() => { throw new Error('Worker unavailable'); });
    expect(query.run(longSource, longSource.length)).toMatchObject([{ label: 'plot' }]);
  });
});

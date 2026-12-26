import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const src = join(root, 'src');

const readSource = (path: string): string => readFileSync(join(root, path), 'utf8');
const show = (path: string) => relative(root, path).replace(/\\/g, '/');

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

describe('mobile stylesheet', () => {
  const mobile = readSource('src/mobile/mobile.css');

  it('scopes footer suppression to the paired editor instance', () => {
    const block = mobile.slice(mobile.indexOf('@media (max-width: 760px) {', mobile.indexOf('data-mobile-bar')));
    expect(mobile).toContain('.reactive-md-editor[data-mobile-bar] .editor-status-bar');
    expect(mobile).not.toContain(':root:has(');
    expect(block).toBeTruthy();
  });

  it('gives the standalone bar its own theme tokens', () => {
    expect(mobile).toContain('.mobile-doc-bar[data-editor-theme="dark"]');
    expect(mobile).toContain('.mobile-doc-bar[data-editor-theme="auto"]');
    expect(mobile).toContain('--md-bar-surface');
    // The bar is a sibling of the editor, so its rules cannot read the
    // editor-scoped tokens directly.
    expect(mobile).not.toMatch(/\.mobile-doc-title[^{]*\{[^}]*var\(--ink, /);
  });

  it('is loaded after the base stylesheet so narrow overrides win', () => {
    const entryFiles = [readSource('src/library.ts'), readSource('src/codemirror/library.ts')];
    for (const entry of entryFiles) {
      expect(entry.indexOf('mobile/mobile.css')).toBeGreaterThan(entry.indexOf('styles/editor.css'));
      expect(entry.indexOf('mobile/mobile.css')).toBeLessThan(entry.indexOf('codemirror.css'));
    }
    expect(readSource('src/styles/editor.css')).not.toContain('mobile/mobile.css');
  });

  it('narrows the gutter and draws diagnostic markers as dots', () => {
    const block = mobile.slice(
      mobile.indexOf('/* Gutter and diagnostic markers'),
      mobile.indexOf('/* Touch gestures'),
    );
    // Line numbers and the marker column both shrink below the desktop metrics.
    expect(block).toContain('.cm-lineNumbers .cm-gutterElement');
    expect(block).toMatch(/min-width:\s*(?:9|10)px/);
    expect(block).toMatch(/\.cm-gutter-lint\s*\{[^}]*width:\s*11px/);
    // Dots replace the default svg artwork but keep the severity colours.
    expect(block).toContain('.cm-lint-marker-error::after');
    expect(block).toContain('.cm-lint-marker-warning::after');
    expect(block).toMatch(/\.cm-lint-marker-error\s*,\s*\.cm-lint-marker-warning\s*\{\s*content:\s*none/);
    expect(block).toContain('#d95050');
    expect(block).toContain('#ddab37');
    // The dot sits on the right edge of the gutter, next to the line number.
    expect(block).toMatch(/\.cm-gutter-lint \.cm-gutterElement[^}]*justify-content:\s*flex-end/);
  });

  it('uses one narrow threshold across the mobile layer', () => {
    // The editor frame decides narrow layout; host-facing chrome uses the same
    // number on the viewport. No second width may creep back in.
    for (const literal of ['max-width: 620px', 'max-width: 640px', 'max-width: 600px', 'max-width: 500px']) {
      expect(mobile).not.toContain(literal);
    }
    expect(mobile).toContain('@container editor-frame (max-width: 760px)');
    expect(mobile).toContain('@media (max-width: 760px)');
  });

  it('reduces tooltip motion on the pseudo-element itself', () => {
    const toolbar = readSource('src/components/editor-toolbar.css');
    const reduced = toolbar.split('@media (prefers-reduced-motion: reduce)')[1];
    // Pseudo-elements inside :is() are ignored by browsers.
    expect(reduced).toMatch(/(?:^|[{},])\s*\.editor-toolbar-button\[data-tooltip\]::after\s*(?:,[^{]*)?\{[^}]*transition-duration:\s*0\.01ms;/);
  });

  it('keeps toolbar narrow-screen rules in the toolbar layer', () => {
    const toolbar = readSource('src/mobile/toolbar-compact.css');
    const base = readSource('src/components/editor-toolbar.css');

    // mobile.css stays the entry point and pulls the toolbar rules in.
    expect(mobile).toContain("@import './toolbar-compact.css';");
    expect(mobile.indexOf("@import './toolbar-compact.css';")).toBeLessThan(
      mobile.indexOf('.reactive-md-editor'),
    );

    // Compact labels, the overflow menu and the id-based hiding all live here.
    for (const token of [
      '.editor-toolbar-mobile-only',
      '.editor-toolbar-heading-label-compact',
      '.editor-toolbar-more-menu',
      '.editor-toolbar-more-item',
      '.editor-toolbar-more-status',
      '[data-toolbar-id="undo"]',
      '[data-toolbar-id="redo"]',
      '[data-toolbar-id="download"]',
      '@container editor-frame (max-width: 760px)',
      '@media (max-width: 400px)',
    ]) {
      expect(toolbar).toContain(token);
    }
    // Link lives only in the Insert menu, and desktop-only is retired from JSX.
    for (const forbidden of [
      '[data-toolbar-id="link"]',
      'desktop-only',
      'max-width: 640px',
      'max-width: 500px',
      'max-width: 600px',
    ]) {
      expect(toolbar).not.toContain(forbidden);
    }

    // The base component stylesheet carries desktop rules only.
    for (const forbidden of [
      'editor-toolbar-mobile-only',
      'desktop-only',
      'heading-label-compact',
      'components-icon-compact',
      'components-label-compact',
      'max-width: 500px',
      'max-width: 640px',
      'max-width: 760px',
      'touch-action',
      'tap-highlight',
    ]) {
      expect(base).not.toContain(forbidden);
    }
  });
});

describe('mobile layer boundary', () => {
  it('keeps shared layers free of imports from src/mobile', () => {
    // `editor-toolbar.tsx` receives mobile presentation through
    // `CompactToolbarChrome`; `codemirror/` is the only composer.
    const importPatterns = [/\bfrom\s+['"](?:\.\.\/)+mobile\//, /\bfrom\s+['"]\.\/mobile\//];
    const offenders: string[] = [];
    for (const dir of ['components', 'contracts', 'localization']) {
      for (const file of walk(join(src, dir))) {
        if (!/\.(?:ts|tsx)$/.test(file)) continue;
        const text = readFileSync(file, 'utf8');
        if (importPatterns.some(pattern => pattern.test(text))) offenders.push(show(file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the public contract mobile-free', () => {
    const contract = readSource('src/contracts/types.ts');
    expect(contract).not.toContain('mobileBar');
    expect(contract).not.toContain('MobileDocBar');
  });

  it('keeps compact copy out of the shared locale table', () => {
    const i18n = readSource('src/localization/editor-i18n.ts');
    expect(i18n).not.toContain('componentsCompactLabel');
    expect(i18n).not.toContain('moreMenuLabel');
    expect(i18n).not.toContain('more:');
  });

  it('defines compact copy for both locales', () => {
    const copy = readSource('src/mobile/compact-toolbar-copy.ts');
    expect(copy).toContain('en:');
    expect(copy).toContain('zh:');
    for (const key of ['more', 'moreMenuLabel', 'componentsCompactLabel']) {
      expect(copy).toContain(`${key}:`);
    }
  });

  it('reads breakpoints from a single module', () => {
    const breakpoints = readSource('src/mobile/breakpoints.ts');
    // One primary threshold for the frame and the viewport, one tiny density
    // tier. No second width may creep back in.
    expect(breakpoints).toMatch(/NARROW_FRAME_WIDTH\s*=\s*760/);
    expect(breakpoints).toMatch(/NARROW_VIEWPORT_QUERY\s*=\s*['"]\(max-width: 760px\)['"]/);
    expect(breakpoints).toMatch(/TINY_SCREEN_WIDTH\s*=\s*400/);

    const narrow = readSource('src/mobile/use-narrow-editor.ts');
    expect(narrow).toContain('NARROW_FRAME_WIDTH');
    expect(narrow).not.toContain('760');

    const placement = readSource('src/mobile/use-compact-menu-placement.ts');
    expect(placement).toContain('NARROW_VIEWPORT_QUERY');
    expect(placement).not.toContain('760px');
  });

  it('has no viewport literal outside breakpoints.ts', () => {
    const offenders = walk(src)
      .filter(path => /\.(?:ts|tsx)$/.test(path))
      .filter(path => !path.endsWith('breakpoints.ts'))
      .filter(path => /max-width:\s*(?:5|6|7)\d\d/.test(readFileSync(path, 'utf8')))
      .map(show);
    expect(offenders).toEqual([]);
  });

  it('keeps stylesheet thresholds to the shared numbers', () => {
    // CSS cannot import breakpoints.ts, so guard the query conditions instead
    // of every declaration (width caps such as `max-width: 380px` are sizes).
    const allowed = new Set(['760px', '400px']);
    const offenders: string[] = [];
    for (const file of walk(join(src, 'mobile')).filter(path => path.endsWith('.css'))) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!/^\s*@(?:media|container)\b/.test(line)) continue;
        for (const [, value] of line.matchAll(/max-width:\s*(\d+px)/g)) {
          if (!allowed.has(value)) offenders.push(`${show(file)}: ${value}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

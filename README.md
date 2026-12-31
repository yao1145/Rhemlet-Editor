# @rhemlet/editor

**English** · [中文](README-ch.md)

CodeMirror 6 source editor for Rhemlet documents. It renders the Markdown
source with syntax highlighting, a formatting toolbar, authoring aids and an
optional preview slot.

`@rhemlet/editor@0.6.0` pairs with `@rhemlet/engine@0.13.0` and declares the engine peer `^0.13.0`.

## Install

Install the editor and its engine together.

```bash
npm install @rhemlet/editor@0.6.0 @rhemlet/engine@0.13.0 react@^19.0.0 react-dom@^19.0.0
```

React 19 is required, `react-dom` is an optional
peer, and the package requires Node 22.12 or newer.

The editor bundles CodeMirror into its output, and CodeMirror packages are development dependencies of the editor package rather than runtime dependencies, so consumers do not install them as transitive dependencies. Do not add CodeMirror packages separately.

## Support

The engine repository maintains the cross-package
[support matrix](https://github.com/yao1145/Rhemlet/blob/main/docs/compatibility/support-matrix-en.md)
and its verification commands. This package's checks supply the evidence listed
there, and support status is verified by running them locally.

The engine and editor share a
[stable public API contract](https://github.com/yao1145/Rhemlet/blob/main/docs/compatibility/api-stability-en.md)
and a [deprecation and migration policy](https://github.com/yao1145/Rhemlet/blob/main/docs/compatibility/deprecation-en.md).

## Use

```tsx
import { ReactiveMarkdownEditor } from '@rhemlet/editor';
import '@rhemlet/editor/styles.css';

export function Editor({ value, onChange }: { value: string; onChange(value: string): void }) {
  return (
    <ReactiveMarkdownEditor
      value={value}
      onChange={onChange}
      locale="en"
      height={560}
    />
  );
}
```

Pass `preview` to render a document beside the source. The toolbar and
authoring panel follow the same `compileOptions` as the preview, so analysis,
completion and insertion stay consistent.

Type `pl` on a line of its own and press Tab to insert a `<plot>` template.
Type `<pl` to complete just the tag name. Inside a tag, suggestions follow its
schema. Use Ctrl+Space to open suggestions explicitly, the arrow keys to choose
one, and Tab to accept it. Hover over a component name to see its attributes,
types and defaults. With the caret on the name, Ctrl+K then Ctrl+I opens the same
help (Command on macOS).

Use the toolbar's Export action (`onExport`) to open the host's format picker,
including PDF. To offer Default and Minimal component modes in host settings,
pass the selected mode's `compileOptions` to the editor and preview so the
catalog, analysis, rendering, and export use the same registry.

Version 0.5.0 adds host hooks. `onInsertImage` handles the toolbar Insert menu's
Image action and clipboard paste with files, receiving an
`EditorImageInsertRequest` from the root or `./codemirror` entry. When the prop
is omitted, the toolbar inserts Markdown image syntax and paste keeps
CodeMirror's default behavior. `onSelectionChange` reports the mapped source
selection whenever it changes. `createCompletionWorker` supplies the completion
Worker factory for CSP-sensitive hosts and recreates the Worker when the factory
changes.

Version 0.6.0 builds the analysis Worker from engine 0.13.0 (`v1` syntax with `local-draft-4` compatibility), avoids rebuilding long sources for edit metadata and undo, and keeps the editor API unchanged.

### Entry points

| Specifier | Contents |
| --- | --- |
| `@rhemlet/editor` | Editor component and its types |
| `@rhemlet/editor/codemirror` | Same component under the migration specifier |
| `@rhemlet/editor/commands` | DOM-free Markdown toolbar commands |
| `@rhemlet/editor/styles.css` | Component and CodeMirror styles |
| `@rhemlet/editor/codemirror/styles.css` | Alias of the same stylesheet |

`@rhemlet/editor/commands` re-exports the engine's `@rhemlet/engine/authoring`
commands, so hosts can import the pure text transformations without the React
component tree.

## Migrating an existing editor

Replace `reactive-md-editor` with `@rhemlet/editor` and `reactive-md` with `@rhemlet/engine` in your dependencies and imports. The two scoped packages belong together; an unscoped engine with the same version does not satisfy the editor's peer dependency. Keep your existing `.rmd` files, component names and props.

| Before | Now |
| --- | --- |
| `reactive-md-editor` or the historical `reactive-md/editor` | `@rhemlet/editor` |
| `reactive-md-editor/codemirror` or `reactive-md/editor/codemirror` | `@rhemlet/editor/codemirror` |
| `reactive-md-editor/commands` | `@rhemlet/editor/commands` |
| `reactive-md-editor/styles.css` or `reactive-md/editor/styles.css` | `@rhemlet/editor/styles.css` |
| `reactive-md-editor/codemirror/styles.css` | `@rhemlet/editor/codemirror/styles.css` |

`ReactiveMarkdownEditor` and `ReactiveMarkdownCodeEditor` still reference the same component. The root element carries `.rhemlet-editor` and `.rhm-cm6` alongside the legacy `.reactive-md-editor` and `.rmd-cm6` classes, so host theme rules scoped to the old root keep applying. If you target internal descendants with `rmd-` classes, update those selectors to `rhm-`.

For projects pinned to an older unscoped release, see the original engine/editor version pairs in the [changelog](CHANGELOG.md).

## Analysis Worker

Private analysis prefers V3 with embedded Wasm, including the main-thread path when a Worker cannot start. Set `analysisBackend="v2"` to force JavaScript. Changing backends disposes the previous Worker and reanalyzes the current source. If the browser blocks Wasm, the Worker falls back to V2. A custom `createAnalysisWorker` takes precedence. Hosts that already compile the preview can pass `analysis` directly and use `null` while a result is pending.

The editor runs analysis in a standalone browser Worker, emitted as
`dist/assets/analysis-worker-*.js`. The Worker bundle includes the engine code
it imports. The library entries keep React and every `@rhemlet/engine` subpath
external, and CodeMirror is bundled into one shared chunk. The packed-consumer
check fails if the emitted Worker still contains unresolved package imports.

Pass an `observer` from `@rhemlet/engine/observability` to receive compile diagnostics
and Worker trace events. The component calls `onDiagnostic` for each delivered
diagnostic and `onTrace` for scheduler and Worker events. Replacing the observer
recreates the analysis scheduler.

### Shared analysis and function signatures

Capture the document key, source revision, raw text and `localCompileOptionsKey(options)` from `@rhemlet/engine` **when dispatching**. Increase the revision on edits, undo and document changes. Pass `null` while pending, and only pass diagnostics from the same revision.

```tsx
const request = { documentKey, revision, source, optionsKey: localCompileOptionsKey(options) };
// Capture request when dispatching, then use: result = { ...request, analysis }.
<ReactiveMarkdownEditor
  value={source} onChange={onChange} compileOptions={options}
  documentKey={documentKey} sourceRevision={revision}
  analysis={result} diagnostics={currentDiagnostics}
/>
```

An envelope from another revision or document is ignored, even when the text matches. Hosts omitting both revision fields keep the original text/options check. The private Worker tracks each edit automatically. Source offsets use the original UTF-16 string; a jump inside CRLF or a surrogate pair is rejected.

With Editor 0.6.0 and engine 0.13.0, pass the preview's negotiated `compileOptions.documentExpressionsV2`. Typing `{{ dis` suggests `discount(price: number, rate: number): number` when the host has declared it. Tab places the caret inside the call. The current argument is underlined; the authoring panel shows the host version and every call site. For `discount(price)`, a unique `rate` binding allows a one-step repair. The editor rechecks the diagnostic before applying it. A conflicting name blocks rename. Use Editor 0.4.0 for standard authoring on 0.11.0.

To test a different compatible `@rhemlet/engine` archive, set `RHM_EDITOR_PEER_ARCHIVE` to its path and run `npm run test:package`. Existing scripts can keep using `RMD_EDITOR_PEER_ARCHIVE`; the new name takes precedence if both are set.

## Source layout

`src/` groups code by responsibility: `contracts`, `authoring`, `components`,
`mobile`, `localization`, `styles` and `codemirror`. See
[source-layout-en.md](https://github.com/yao1145/Rhemlet-Editor/blob/main/docs/source-layout-en.md)
for the directory map and import rules, or
[中文](https://github.com/yao1145/Rhemlet-Editor/blob/main/docs/source-layout-ch.md).

## Development

The development install resolves the engine from the content-addressed
`@rhemlet/engine@0.13.0` candidate tarball in `vendor/`. The dependency path includes
the SHA-256 prefix, and `package-lock.json` records the full npm integrity value.
The tarball is a development dependency used to build the Worker and matches the
0.6.0 peer range. `npm run check:vendor` verifies that `vendor/` contains only
the active candidate archives referenced by `package.json`.

```bash
npm ci --strict-peer-deps
npm run check
```

`check` runs the type checker, documentation and vendor checks, the vitest
suite, the Vite build and declaration emit, then packs the package and verifies
the packed consumer for SSR, entry identity, the Worker asset and NodeNext
declarations. The package ships `dist`,
the two READMEs, the two changelogs, `LICENSE` and `THIRD_PARTY_NOTICES.md`.

## Release

1. Confirm that the vendor tarball matches the intended `@rhemlet/engine` release.
   Editor 0.6.0 pairs with `@rhemlet/engine@0.13.0`. Update
   `devDependencies["@rhemlet/engine"]` to its content-addressed filename and refresh
   the lockfile when preparing it.
2. Run `npm run notices`. The Worker bundles engine code, so
   `THIRD_PARTY_NOTICES.md` must reflect the stable engine.
3. Run `npm run check` from a clean install. The workflow also runs
   `npm run notices` followed by
   `git diff --exit-code -- THIRD_PARTY_NOTICES.md`, because the release pack
   uses `--ignore-scripts`.
4. Publish the engine from its own repository. To publish the exact tarball
   verified against a committed engine ref, use `use_verified_release` in the
   engine workflow. Compare npm integrity with the pinned tarball. If the hashes
   differ, vendor the published artifact, refresh the lockfile and rerun the
   editor checks.
5. Publish `@rhemlet/editor@0.6.0` with the **Publish npm package** workflow and
   `dist_tag=latest` for the stable release. The workflow confirms the pinned
   engine version and verifies that its lockfile integrity matches npm's
   published engine artifact before publishing a new editor version.

Keep `update_latest=false` for candidate trials, so a `next` publish does not
move `latest`. A stable `dist_tag=latest` publish sets the tag directly and does
not use the extra `update_latest` step.

Publishing uses npm trusted publishing (OIDC). The `@rhemlet/editor`
package needs its own trusted publisher on npm for this repository and
`publish.yml`; the engine's publisher configuration does not apply. No
`NPM_TOKEN` secret is used. The workflow skips publishing when the version
already exists and only applies the requested dist-tags.

Candidate tarball filenames include a SHA256 prefix. Use the exact vendor
filenames in `package.json`; update those paths and lockfile integrity whenever
package contents change.

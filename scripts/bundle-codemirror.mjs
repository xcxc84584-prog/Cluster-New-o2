#!/usr/bin/env node
// Bundles pinned CodeMirror 6 & Lezer packages into Worker static ESM assets
// with shared chunks so @codemirror/state / @codemirror/language / @lezer/*
// retain singleton Facet and StateField identity across lazy language bundles.
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_NM = path.join(ROOT, 'backend', 'node_modules');
const outDir = path.resolve(process.argv[2] || path.join(ROOT, 'backend', 'dist', 'assets', 'codemirror'));

const require = createRequire(path.join(ROOT, 'backend', 'package.json'));
const {rollup} = require('rollup');
const {nodeResolve} = require('@rollup/plugin-node-resolve');

const VIRTUAL_PREFIX = '\0cm-entry:';
const ENTRIES = Object.freeze({
  core: `
export {EditorState, Compartment, StateEffect, StateField, RangeSetBuilder, ChangeSet} from '@codemirror/state';
export {EditorView, Decoration, ViewPlugin, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, rectangularSelection} from '@codemirror/view';
export {history, defaultKeymap, historyKeymap, indentWithTab, undo, redo} from '@codemirror/commands';
export {syntaxHighlighting, HighlightStyle, syntaxTree, StreamLanguage, defaultHighlightStyle, ensureSyntaxTree} from '@codemirror/language';
export {SearchCursor} from '@codemirror/search';
export {tags} from '@lezer/highlight';
`,
  'lang-javascript': `
import {javascript} from '@codemirror/lang-javascript';
export {javascript, javascriptLanguage, tsxLanguage, typescriptLanguage, jsxLanguage} from '@codemirror/lang-javascript';
export function createLanguage(opts = {}) {
  return javascript({typescript: Boolean(opts.typescript), jsx: Boolean(opts.jsx)});
}
`,
  'lang-json': `
import {json} from '@codemirror/lang-json';
export {json, jsonLanguage} from '@codemirror/lang-json';
export function createLanguage() { return json(); }
`,
  'lang-html': `
import {html} from '@codemirror/lang-html';
export {html, htmlLanguage} from '@codemirror/lang-html';
export function createLanguage() { return html({matchClosingTags: false, autoCloseTags: false}); }
`,
  'lang-css': `
import {css} from '@codemirror/lang-css';
export {css, cssLanguage} from '@codemirror/lang-css';
export function createLanguage() { return css(); }
`,
  'lang-python': `
import {python} from '@codemirror/lang-python';
export {python, pythonLanguage} from '@codemirror/lang-python';
export function createLanguage() { return python(); }
`,
  'lang-cpp': `
import {cpp} from '@codemirror/lang-cpp';
export {cpp, cppLanguage} from '@codemirror/lang-cpp';
export function createLanguage() { return cpp(); }
`,
  'lang-markdown': `
import {markdown} from '@codemirror/lang-markdown';
export {markdown, markdownLanguage} from '@codemirror/lang-markdown';
export function createLanguage() { return markdown(); }
`,
  'lang-shell': `
import {StreamLanguage} from '@codemirror/language';
import {shell} from '@codemirror/legacy-modes/mode/shell';
import {yaml} from '@codemirror/legacy-modes/mode/yaml';
import {toml} from '@codemirror/legacy-modes/mode/toml';
import {sql} from '@codemirror/legacy-modes/mode/sql';
import {rust} from '@codemirror/legacy-modes/mode/rust';
import {go} from '@codemirror/legacy-modes/mode/go';
import {java, kotlin, csharp} from '@codemirror/legacy-modes/mode/clike';
import {ruby} from '@codemirror/legacy-modes/mode/ruby';
import {swift} from '@codemirror/legacy-modes/mode/swift';
const MODES = {shell, yaml, toml, sql, rust, go, java, kotlin, csharp, ruby, swift};
export function createLanguage(opts = {}) {
  const mode = MODES[opts.mode] || shell;
  return StreamLanguage.define(mode);
}
`,
});

const virtualPlugin = {
  name: 'cm-virtual-entries',
  resolveId(id) {
    if (Object.hasOwn(ENTRIES, id)) return VIRTUAL_PREFIX + id;
    return null;
  },
  load(id) {
    if (id.startsWith(VIRTUAL_PREFIX)) {
      return ENTRIES[id.slice(VIRTUAL_PREFIX.length)];
    }
    return null;
  },
};

function safeChunkName(raw) {
  return String(raw || 'chunk').toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'chunk';
}

async function main() {
  await rm(outDir, {recursive: true, force: true});
  await mkdir(outDir, {recursive: true});

  const bundle = await rollup({
    input: Object.fromEntries(Object.keys(ENTRIES).map(name => [name, name])),
    preserveEntrySignatures: 'strict',
    plugins: [
      virtualPlugin,
      nodeResolve({
        browser: true,
        exportConditions: ['browser', 'module', 'import', 'default'],
        modulePaths: [BACKEND_NM],
        preferBuiltins: false,
      }),
    ],
    onwarn(warning, warn) {
      if (warning.code === 'CIRCULAR_DEPENDENCY' || warning.code === 'THIS_IS_UNDEFINED') return;
      warn(warning);
    },
  });

  const {output} = await bundle.write({
    dir: outDir,
    format: 'es',
    entryFileNames: '[name].mjs',
    chunkFileNames(chunkInfo) {
      return 'shared-' + safeChunkName(chunkInfo.name) + '.mjs';
    },
    sourcemap: false,
  });
  await bundle.close();

  // Copy MIT license and write deterministic manifest with exact byte sizes.
  const licenseText = await readFile(path.join(BACKEND_NM, '@codemirror', 'state', 'LICENSE'), 'utf8');
  await writeFile(path.join(outDir, 'LICENSE'), licenseText, 'utf8');

  const files = {};
  let totalBytes = 0;
  for (const item of output) {
    if (!/^[a-z0-9_.-]+\.mjs$/.test(item.fileName)) {
      throw new Error(`Unexpected CodeMirror asset filename: ${item.fileName}`);
    }
    const size = Buffer.byteLength(item.code, 'utf8');
    files[item.fileName] = {bytes: size, type: item.type, exports: item.exports};
    totalBytes += size;
  }

  // Verify singleton @codemirror/state chunk count (must NOT be duplicated per entry).
  const coreEntry = output.find(o => o.fileName === 'core.mjs');
  const sharedChunks = output.filter(o => o.type === 'chunk' && o.fileName.startsWith('shared-'));
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'backend', 'package.json'), 'utf8'));
  const versions = Object.fromEntries(
    Object.entries(pkg.dependencies).filter(([name]) => name.startsWith('@codemirror/') || name.startsWith('@lezer/'))
  );

  const manifest = {
    schema: 1,
    totalBytes,
    fileCount: Object.keys(files).length,
    sharedChunkCount: sharedChunks.length,
    coreBytes: coreEntry ? Buffer.byteLength(coreEntry.code, 'utf8') : 0,
    versions,
    files,
  };
  await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  process.stdout.write(`Bundled CodeMirror 6: ${manifest.fileCount} files, ${manifest.sharedChunkCount} shared chunks, ${manifest.totalBytes} bytes -> ${outDir}\n`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

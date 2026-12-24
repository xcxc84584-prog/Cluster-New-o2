#!/usr/bin/env node
// Bundles pinned CodeMirror 6 & Lezer packages into Worker static ESM assets
// with content-hashed immutable chunks, pruned exports, pure-JS Terser
// minification, and verified singleton @codemirror/state identity.
import crypto from 'node:crypto';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_NM = path.join(ROOT, 'backend', 'node_modules');
const outDir = path.resolve(process.argv[2] || path.join(ROOT, 'backend', 'dist', 'assets', 'codemirror'));

const require = createRequire(path.join(ROOT, 'backend', 'package.json'));
const {rollup} = require('rollup');
const {nodeResolve} = require('@rollup/plugin-node-resolve');
const {minify} = require('terser');

const VIRTUAL_PREFIX = '\0cm-entry:';
const ENTRIES = Object.freeze({
  core: `
export {EditorState, Compartment, StateEffect, StateField, RangeSetBuilder} from '@codemirror/state';
export {EditorView, Decoration, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection} from '@codemirror/view';
export {history, defaultKeymap, historyKeymap, indentWithTab} from '@codemirror/commands';
export {syntaxHighlighting, HighlightStyle, syntaxTree} from '@codemirror/language';
export {tags} from '@lezer/highlight';
`,
  'lang-javascript': `
import {javascript} from '@codemirror/lang-javascript';
export function createLanguage(opts = {}) {
  return javascript({typescript: Boolean(opts.typescript), jsx: Boolean(opts.jsx)});
}
`,
  'lang-json': `
import {json} from '@codemirror/lang-json';
export function createLanguage() { return json(); }
`,
  'lang-html': `
import {html} from '@codemirror/lang-html';
export function createLanguage() { return html({matchClosingTags: false, autoCloseTags: false}); }
`,
  'lang-css': `
import {css} from '@codemirror/lang-css';
export function createLanguage() { return css(); }
`,
  'lang-python': `
import {python} from '@codemirror/lang-python';
export function createLanguage() { return python(); }
`,
  'lang-cpp': `
import {cpp} from '@codemirror/lang-cpp';
export function createLanguage() { return cpp(); }
`,
  'lang-markdown': `
import {markdown} from '@codemirror/lang-markdown';
export function createLanguage() { return markdown(); }
`,
  'lang-shell': `
import {StreamLanguage} from '@codemirror/language';
import {shell} from '@codemirror/legacy-modes/mode/shell';
export function createLanguage() { return StreamLanguage.define(shell); }
`,
  'lang-config': `
import {StreamLanguage} from '@codemirror/language';
import {yaml} from '@codemirror/legacy-modes/mode/yaml';
import {toml} from '@codemirror/legacy-modes/mode/toml';
const MODES = {yaml, toml};
export function createLanguage(opts = {}) { return StreamLanguage.define(MODES[opts.mode] || yaml); }
`,
  'lang-sql': `
import {StreamLanguage} from '@codemirror/language';
import {sql} from '@codemirror/legacy-modes/mode/sql';
export function createLanguage() { return StreamLanguage.define(sql); }
`,
  'lang-clike': `
import {StreamLanguage} from '@codemirror/language';
import {rust} from '@codemirror/legacy-modes/mode/rust';
import {go} from '@codemirror/legacy-modes/mode/go';
import {java, kotlin, csharp} from '@codemirror/legacy-modes/mode/clike';
import {ruby} from '@codemirror/legacy-modes/mode/ruby';
import {swift} from '@codemirror/legacy-modes/mode/swift';
const MODES = {rust, go, java, kotlin, csharp, ruby, swift};
export function createLanguage(opts = {}) { return StreamLanguage.define(MODES[opts.mode] || rust); }
`,
});

const virtualPlugin = {
  name: 'cm-virtual-entries',
  resolveId(id) {
    if (Object.hasOwn(ENTRIES, id)) return VIRTUAL_PREFIX + id;
    return null;
  },
  load(id) {
    if (id.startsWith(VIRTUAL_PREFIX)) return ENTRIES[id.slice(VIRTUAL_PREFIX.length)];
    return null;
  },
};

const terserPlugin = {
  name: 'cm-terser-minify',
  async renderChunk(code) {
    const result = await minify(code, {
      module: true,
      compress: {passes: 2},
      mangle: true,
      format: {comments: false},
    });
    if (!result || typeof result.code !== 'string') {
      throw new Error('Terser returned empty output');
    }
    return {code: result.code, map: null};
  },
};

function normId(id) {
  return id.replaceAll('\\', '/');
}

function hasPkg(id, names) {
  return names.some(pkg => id.includes(`/node_modules/${pkg}/`));
}

// Keep @codemirror/state & core packages in one shared chunk (singleton Facet identity),
// while isolating Lezer LR, autocomplete, and JS/CSS/HTML parsers so languages stay on-demand.
function manualChunks(rawId) {
  if (!rawId || rawId.startsWith(VIRTUAL_PREFIX)) return undefined;
  const id = normId(rawId);
  if (hasPkg(id, [
    '@codemirror/state',
    '@codemirror/view',
    '@codemirror/commands',
    '@codemirror/language',
    '@lezer/common',
    '@lezer/highlight',
    'style-mod',
    'w3c-keyname',
    '@marijn/find-cluster-break',
  ])) return 'cm-core';
  if (hasPkg(id, ['@lezer/lr'])) return 'lezer-lr';
  if (hasPkg(id, ['@codemirror/autocomplete'])) return 'cm-autocomplete';
  if (hasPkg(id, ['@codemirror/lang-javascript', '@lezer/javascript'])) return 'lang-js-shared';
  if (hasPkg(id, ['@codemirror/lang-css', '@lezer/css'])) return 'lang-css-shared';
  if (hasPkg(id, ['@codemirror/lang-html', '@lezer/html'])) return 'lang-html-shared';
  return undefined;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function main() {
  await rm(outDir, {recursive: true, force: true});
  await mkdir(path.join(outDir, 'chunks'), {recursive: true});

  const bundle = await rollup({
    input: Object.fromEntries(Object.keys(ENTRIES).map(name => [name, name])),
    preserveEntrySignatures: 'strict',
    treeshake: {moduleSideEffects: false},
    plugins: [
      virtualPlugin,
      nodeResolve({
        browser: true,
        exportConditions: ['browser', 'module', 'import', 'default'],
        modulePaths: [BACKEND_NM],
        preferBuiltins: false,
      }),
      terserPlugin,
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
    chunkFileNames: 'chunks/[name]-[hash].mjs',
    manualChunks,
    sourcemap: false,
  });
  await bundle.close();

  // Copy MIT license.
  const licenseText = await readFile(path.join(BACKEND_NM, '@codemirror', 'state', 'LICENSE'), 'utf8');
  await writeFile(path.join(outDir, 'LICENSE'), licenseText, 'utf8');

  // Verify singleton @codemirror/state identity across all output chunks.
  const stateChunks = output.filter(o =>
    o.type === 'chunk' && Object.keys(o.modules).some(m => normId(m).includes('/@codemirror/state/'))
  );
  if (stateChunks.length !== 1) {
    throw new Error(`Expected exactly 1 chunk containing @codemirror/state, found ${stateChunks.length}: ${stateChunks.map(c => c.fileName).join(', ')}`);
  }

  // Verify no unexpected filenames and collect exact raw/gzip/brotli stats.
  const files = {};
  let totalRawBytes = 0;
  let totalGzipBytes = 0;
  let totalBrotliBytes = 0;
  for (const item of output) {
    if (item.type !== 'chunk') continue;
    if (!/^(?:chunks\/)?[a-z0-9_.-]+\.mjs$/i.test(item.fileName)) {
      throw new Error(`Unexpected CodeMirror asset filename: ${item.fileName}`);
    }
    const buf = Buffer.from(item.code, 'utf8');
    const gzipBytes = zlib.gzipSync(buf, {level: 9}).length;
    const brotliBytes = zlib.brotliCompressSync(buf).length;
    const imports = [...new Set(item.imports)];
    files[item.fileName] = {
      bytes: buf.length,
      gzipBytes,
      brotliBytes,
      sha256: sha256Hex(buf),
      type: item.type,
      immutable: item.fileName.startsWith('chunks/'),
      imports,
      exports: item.exports,
    };
    totalRawBytes += buf.length;
    totalGzipBytes += gzipBytes;
    totalBrotliBytes += brotliBytes;
  }

  // Compute transitive cold-open closure for core and core + each lang-* entry.
  function coldClosure(entryFiles) {
    const seen = new Set();
    const stack = [...entryFiles];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur) || !files[cur]) continue;
      seen.add(cur);
      for (const imp of files[cur].imports) stack.push(imp);
    }
    let rawBytes = 0, gzipBytes = 0, brotliBytes = 0;
    for (const f of seen) {
      rawBytes += files[f].bytes;
      gzipBytes += files[f].gzipBytes;
      brotliBytes += files[f].brotliBytes;
    }
    return {files: [...seen].sort(), requests: seen.size, rawBytes, gzipBytes, brotliBytes};
  }

  const coldOpen = {core: coldClosure(['core.mjs'])};
  for (const name of Object.keys(ENTRIES)) {
    if (name === 'core') continue;
    coldOpen[name] = coldClosure(['core.mjs', `${name}.mjs`]);
  }

  const buildHash = sha256Hex(Buffer.from(
    Object.keys(files).sort().map(k => `${k}:${files[k].sha256}`).join('\n')
  )).slice(0, 16);

  const sharedChunks = Object.keys(files).filter(f => f.startsWith('chunks/'));
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'backend', 'package.json'), 'utf8'));
  const versions = Object.fromEntries(
    Object.entries(pkg.dependencies).filter(([name]) => name.startsWith('@codemirror/') || name.startsWith('@lezer/') || name === 'terser')
  );

  const manifest = {
    schema: 2,
    buildHash,
    singletonStateChunk: stateChunks[0].fileName,
    totalBytes: totalRawBytes,
    totalRawBytes,
    totalGzipBytes,
    totalBrotliBytes,
    fileCount: Object.keys(files).length,
    sharedChunkCount: sharedChunks.length,
    coreBytes: files['core.mjs']?.bytes ?? 0,
    coldOpen,
    versions,
    files,
  };
  await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  process.stdout.write(
    `Bundled CodeMirror 6 (v2): ${manifest.fileCount} files, ${manifest.sharedChunkCount} immutable chunks, ` +
    `raw=${totalRawBytes} gz=${totalGzipBytes} br=${totalBrotliBytes} ` +
    `coreCold(raw=${coldOpen.core.rawBytes} gz=${coldOpen.core.gzipBytes} br=${coldOpen.core.brotliBytes}) -> ${outDir}\n`
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

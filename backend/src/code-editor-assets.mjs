// Explicit public Code Editor V1.1 browser modules. Shared by Worker and HTTPS fixture.
// Never wildcard arbitrary files or backend-only modules.
export const CODE_EDITOR_ASSET_PATHS=Object.freeze([
 '/assets/code-editor/core.mjs',
 '/assets/code-editor/session.mjs',
 '/assets/code-editor/large-range.mjs',
 '/assets/code-editor/edit-journal.mjs',
 '/assets/code-editor/large-controller.mjs',
 '/assets/chat/viewer-shell.mjs',
 '/assets/chat/code-editor.mjs',
 '/assets/chat/code-editor.css',
]);
const CODE_EDITOR_ASSET_SET=new Set(CODE_EDITOR_ASSET_PATHS);
const CODEMIRROR_ASSET_RE=/^\/assets\/codemirror\/(?:(?:chunks\/)?[a-z0-9_.-]+\.mjs|LICENSE|manifest\.json)$/i;
const CODEMIRROR_IMMUTABLE_RE=/^\/assets\/codemirror\/chunks\/[a-z0-9_-]+-[a-zA-Z0-9_-]{8,}\.mjs$/;
export function isCodeMirrorAssetPath(path){
 return typeof path==='string'&&CODEMIRROR_ASSET_RE.test(path);
}
export function isImmutableCodeMirrorAsset(path){
 return typeof path==='string'&&CODEMIRROR_IMMUTABLE_RE.test(path);
}
export function isCacheableCodeEditorAsset(path){
 return typeof path==='string'&&(isCodeMirrorAssetPath(path)||CODE_EDITOR_ASSET_SET.has(path));
}

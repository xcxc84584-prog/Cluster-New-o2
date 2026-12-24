// Explicit public Code Editor V1 browser modules. Shared by Worker and HTTPS fixture.
// Never wildcard arbitrary files or backend-only modules.
export const CODE_EDITOR_ASSET_PATHS=Object.freeze([
 '/assets/code-editor/core.mjs',
 '/assets/code-editor/session.mjs',
 '/assets/chat/viewer-shell.mjs',
 '/assets/chat/code-editor.mjs',
 '/assets/chat/code-editor.css',
]);
const CODEMIRROR_ASSET_RE=/^\/assets\/codemirror\/(?:[a-z0-9_.-]+\.mjs|LICENSE|manifest\.json)$/;
export function isCodeMirrorAssetPath(path){
 return typeof path==='string'&&CODEMIRROR_ASSET_RE.test(path);
}

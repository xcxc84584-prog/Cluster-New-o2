// Explicit public Imagine x Web Plugin browser modules. Shared by Worker and HTTPS fixture.
// Never wildcard arbitrary files or backend-only modules.
export const PLUGIN_ASSET_PATHS=Object.freeze([
 ...['registry.mjs','gateway.mjs','task-ledger.mjs','concurrency.mjs'].map(n=>'/assets/plugin-core/'+n),
 ...['image-validator.mjs','image-processor.mjs','adapter.mjs','image-stream.mjs','stream-diagnostic.mjs'].map(n=>'/assets/imagine/'+n),
 ...['ssrf.mjs','extractor.mjs','native-search.mjs','providers.mjs','engine.mjs'].map(n=>'/assets/web/'+n),
 '/assets/chat/plugin-host.mjs',
]);

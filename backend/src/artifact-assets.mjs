// Explicit public Artifact browser modules. Shared by Worker and HTTPS fixture.
// Never wildcard arbitrary files or backend-only modules.
export const ARTIFACT_ASSET_PATHS=Object.freeze(['registry.mjs','cli.mjs','markdown.mjs','pdf.mjs','pdf-worker.mjs','pdf-compose.mjs','pdf-quality.mjs','templates.mjs','references.mjs','lifecycle.mjs','text.mjs','text-engine.mjs','text-security.mjs','text-linker.mjs','text-collab.mjs'].map(name=>'/assets/artifact/'+name));

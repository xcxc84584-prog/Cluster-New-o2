// Shared MainCore policy; secrets remain Worker bindings.
export const POLICY = Object.freeze({visitorSeconds:7*86400, logLimit:250, schemaVersion:1});
export const ROUTES = Object.freeze({guest:'/api/v1/auth/visitor',logs:'/api/v1/log/system'});

// Product releases use V1, V2, V3...; increment by one per release.
export const APP_VERSION = 'V12';

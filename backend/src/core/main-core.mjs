// Shared MainCore policy; secrets remain Worker bindings.
export const POLICY = Object.freeze({visitorSeconds:7*86400, logLimit:250, schemaVersion:1});
export const ROUTES = Object.freeze({guest:'/api/v1/auth/visitor',logs:'/api/v1/log/system'});

export const APP_VERSION = 'v1.0.1';

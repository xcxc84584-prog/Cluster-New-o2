// Standalone Google Cloud Run standby AI runtime service (PRD 25, 33, 39).
// Zero Cloudflare HTTP/DNS dependency: connects directly to DB02 authority when configured.
import http from 'node:http';
import crypto from 'node:crypto';

export function createStandbyRuntimeServer({
  token = process.env.CHAT_GCP_RUNTIME_TOKEN || '',
  onDispatch = null,
  onCancel = null,
} = {}) {
  const active = new Map();
  const safeEqual = (a, b) => {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
  };
  const send = (res, status, body) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(data);
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    req.on('data', (c) => {
      bytes += c.length;
      if (bytes > 65536) { reject(Error('BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Error('INVALID_JSON')); }
    });
    req.on('error', reject);
  });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, runtimeId: 'google-cloud-run', active: active.size });
    }
    const auth = req.headers.authorization || '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token || !safeEqual(presented, token)) {
      return send(res, 401, { error: { code: 'AUTH_REQUIRED' } });
    }
    if (req.method !== 'POST') return send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED' } });
    let body;
    try { body = await readJson(req); } catch (e) { return send(res, e.message === 'BODY_TOO_LARGE' ? 413 : 400, { error: { code: 'INVALID_REQUEST' } }); }
    if (url.pathname === '/runtime/v1/dispatch') {
      const { actorId, taskId, roomId } = body || {};
      if (!actorId || !taskId || !roomId) return send(res, 400, { error: { code: 'INVALID_REQUEST' } });
      const ac = new AbortController();
      active.set(taskId, ac);
      send(res, 202, { accepted: true, runtimeId: 'google-cloud-run', taskId });
      if (typeof onDispatch === 'function') {
        Promise.resolve().then(() => onDispatch({ actorId, taskId, roomId, signal: ac.signal }))
          .catch(() => {})
          .finally(() => active.delete(taskId));
      } else {
        active.delete(taskId);
      }
      return;
    }
    if (url.pathname === '/runtime/v1/cancel') {
      const { actorId, taskId } = body || {};
      const ac = active.get(taskId);
      if (ac) { ac.abort(); active.delete(taskId); }
      if (typeof onCancel === 'function') {
        try { await onCancel({ actorId, taskId }); } catch {}
      }
      return send(res, 200, { ok: true, taskId, signalled: Boolean(ac) });
    }
    return send(res, 404, { error: { code: 'ROUTE_NOT_FOUND' } });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  createStandbyRuntimeServer().listen(port, () => {
    console.log(JSON.stringify({ event: 'GCP_STANDBY_RUNTIME_READY', port }));
  });
}

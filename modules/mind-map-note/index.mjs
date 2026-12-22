// Mind Map Note V1: the workspace owns routing, locale and palette.
// Future editor, persistence and command adapters belong to this plugin.
const instances = new WeakMap();

export function attachMindMapNote(host) {
  if (!host || host.localName !== 'main') throw new TypeError('Invalid note workspace host');
  const existing = instances.get(host);
  if (existing) return existing;
  // V1 deliberately mounts no visible elements, listeners or storage.
  host.dataset.noteMounted = 'true';
  const instance = Object.freeze({
    dispose() {
      if (instances.get(host) !== instance) return;
      instances.delete(host);
      delete host.dataset.noteMounted;
    },
  });
  instances.set(host, instance);
  return instance;
}

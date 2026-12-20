// An in-memory KVNamespace covering the calls workers-oauth-provider makes: get (text or json),
// put with expirationTtl and metadata, delete, and list by prefix with metadata. Tests only.

type Entry = { value: string; metadata?: unknown; expiresAt?: number };

export function createTestKv(): KVNamespace {
  const store = new Map<string, Entry>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) store.delete(key);
    return store.get(key);
  };
  const kv = {
    async get(key: string, options?: string | { type?: string }) {
      const entry = live(key);
      if (!entry) return null;
      const type = typeof options === "string" ? options : options?.type;
      return type === "json" ? JSON.parse(entry.value) : entry.value;
    },
    async put(key: string, value: string, options: { expirationTtl?: number; metadata?: unknown } = {}) {
      const expiresAt = options.expirationTtl === undefined ? undefined : Date.now() + options.expirationTtl * 1000;
      store.set(key, { value, metadata: options.metadata, expiresAt });
    },
    async delete(key: string) {
      store.delete(key);
    },
    async list(options: { prefix?: string } = {}) {
      const names = [...store.keys()].filter((name) => name.startsWith(options.prefix ?? "") && live(name)).sort();
      return { keys: names.map((name) => ({ name, metadata: store.get(name)?.metadata })), list_complete: true, cacheStatus: null };
    },
  };
  return kv as unknown as KVNamespace;
}

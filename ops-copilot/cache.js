import { pathToFileURL } from "node:url";

function normalizeQuery(query) {
  return String(query || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function makePlaybookCacheKey(query, topK = 3, minVectorScore = 0.58) {
  return `playbook:${normalizeQuery(query)}|k=${topK}|min=${minVectorScore}`;
}

export function makeOwnerCacheKey(team) {
  return `owner:${String(team || "")
    .trim()
    .toLowerCase()}`;
}

export function createTtlCache({
  defaultTtlMs = 60_000,
  maxEntries = 200,
} = {}) {
  const store = new Map();

  function sweepExpired(now = Date.now()) {
    for (const [key, entry] of store.entries()) {
      if (entry.expiresAt <= now) {
        store.delete(key);
      }
    }
  }

  function get(key) {
    const now = Date.now();
    const entry = store.get(key);
    if (!entry) return { hit: false, value: null };

    if (entry.expiresAt <= now) {
      store.delete(key);
      return { hit: false, value: null };
    }

    // Refresh insertion order for lightweight LRU eviction
    store.delete(key);
    store.set(key, entry);
    return { hit: true, value: entry.value };
  }

  function set(key, value, ttlMs = defaultTtlMs) {
    const now = Date.now();
    sweepExpired(now);

    if (store.has(key)) {
      store.delete(key);
    }

    store.set(key, {
      value,
      createdAt: now,
      expiresAt: now + Math.max(0, ttlMs),
    });

    while (store.size > maxEntries) {
      const oldestKey = store.keys().next().value;
      store.delete(oldestKey);
    }
  }

  function clear() {
    store.clear();
  }

  function stats() {
    sweepExpired();
    return { size: store.size, maxEntries, defaultTtlMs };
  }

  return { get, set, clear, stats };
}

// CLI smoke test
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cache = createTtlCache({ defaultTtlMs: 250, maxEntries: 50 });
  const key = makePlaybookCacheKey("  Checkout   ERR_502  ", 2, 0.58);

  cache.set(key, [{ id: "SOP-01" }]);
  console.log(
    "Immediate hit:",
    cache.get(makePlaybookCacheKey("checkout err_502", 2, 0.58)),
  );

  await new Promise((r) => setTimeout(r, 300));
  console.log("After TTL expiry:", cache.get(key));
}

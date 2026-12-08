/**
 * One request per key, shared by everyone who asks while it is in flight or after it lands.
 *
 * A rejection is evicted. Cached, one transient failure would make that key unloadable for
 * the life of the page, and quietly: a year of the map, a block of names or a zone's history
 * just never arrives. Callers already waiting keep the rejected promise; the next one retries.
 */
export function once<K, V>(cache: Map<K, Promise<V>>, key: K, start: () => Promise<V>): Promise<V> {
  const existing = cache.get(key);
  if (existing) return existing;
  const promise = start();
  cache.set(key, promise);
  promise.catch(() => {
    if (cache.get(key) === promise) cache.delete(key);
  });
  return promise;
}

/**
 * The fetch function the SDK uses for every HTTP request. Pass your own to
 * route traffic through a proxy, e.g. undici's `fetch` with a `ProxyAgent`.
 */
export type FetchFunction = typeof globalThis.fetch

/** Resolve the fetch to use: the given one, or the global fetch at call time. */
export function resolveFetch(custom?: FetchFunction): FetchFunction {
  return custom ?? ((input, init) => globalThis.fetch(input, init))
}

import { RateLimited, SessionExpired } from './errors.js';

/**
 * The ONLY place that talks HTTP to *.bandcamp.com.
 * Politeness: one request at a time, small gap between requests,
 * realistic User-Agent.
 */

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const MIN_GAP_MS = 500;

let chain: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface BandcampFetchOptions {
  /** identity cookie value; sent as `identity=<value>` when present. */
  identityCookie?: string;
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
}

/** Serialized, rate-limited fetch. Resolves to the Response (status checked by caller for 404 etc.). */
export function bandcampFetch(url: string, opts: BandcampFetchOptions = {}): Promise<Response> {
  const task = chain.then(async () => {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
    if (opts.identityCookie) headers['Cookie'] = `identity=${opts.identityCookie}`;
    if (opts.contentType) headers['Content-Type'] = opts.contentType;

    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      redirect: 'follow',
    });
    if (res.status === 429) throw new RateLimited(`429 from ${new URL(url).pathname}`);
    if (res.status === 401 || res.status === 403) {
      if (opts.identityCookie) throw new SessionExpired(`${res.status} with identity cookie set`);
    }
    return res;
  });
  // keep the chain alive even when a request fails
  chain = task.catch(() => undefined);
  return task;
}

/** Fetch a page and return its HTML body; throws on non-2xx. */
export async function fetchPage(url: string, opts: BandcampFetchOptions = {}): Promise<string> {
  const res = await bandcampFetch(url, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

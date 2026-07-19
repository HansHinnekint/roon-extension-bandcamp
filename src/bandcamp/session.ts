import { fetchFanCollectionPage } from './collection.js';
import { SessionExpired } from './errors.js';

/**
 * Validate a Bandcamp `identity` cookie by fetching the fan's own collection
 * page — if the cookie is invalid/expired the page loads as anonymous
 * (no fan_data.fan_id matching, or a private collection returns none of
 * "our" data), which we can't always distinguish from a wrong username.
 * The stronger signal is a 401/403 on an authenticated request, surfaced by
 * bandcampFetch as SessionExpired; this function just wraps that for a
 * clear settings-page validation call.
 */
export async function validateSession(
  username: string,
  identityCookie: string,
): Promise<{ fanId: number }> {
  try {
    const page = await fetchFanCollectionPage(username, identityCookie);
    return { fanId: page.fanId };
  } catch (err) {
    if (err instanceof SessionExpired) throw err;
    throw new SessionExpired(`could not validate session for "${username}"`, { cause: err });
  }
}

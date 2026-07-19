/**
 * Error taxonomy for everything Bandcamp. Callers switch on these to show
 * the right message in the Roon UI instead of failing silently.
 */

export class BandcampError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Track has no stream (play limit reached, artist disabled streaming, preorder). */
export class NotStreamable extends BandcampError {
  constructor(
    message: string,
    public readonly reason: 'no-file' | 'streaming-disabled' | 'play-capped' | 'http-error',
  ) {
    super(message);
  }
}

/** identity cookie no longer accepted — user must re-paste it in settings. */
export class SessionExpired extends BandcampError {}

/** Page/JSON no longer matches our zod schema — Bandcamp changed something. */
export class SchemaDrift extends BandcampError {}

/** 429 or similar throttling response. */
export class RateLimited extends BandcampError {}

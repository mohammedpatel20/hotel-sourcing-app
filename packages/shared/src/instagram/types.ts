// InstagramSource: the only thing pipeline code depends on (ADR-001). Implementations: fixture.ts, live.ts (AIE).

export interface ReelListing {
  code: string; // shortcode
  url: string; // https://www.instagram.com/reel/{code}/
  coverUrl: string | null;
  caption: string | null;
  durationS: number | null;
  takenAt: string | null; // ISO timestamp
}

export interface DownloadedReel {
  path: string; // local file path of the mp4 (== destPath)
  width: number;
  height: number;
  durationS: number;
}

export interface InstagramSource {
  /** Newest first, at most `limit`. handle without "@". Throws IgNotFoundError if the account does not exist. */
  listReels(handle: string, limit: number): Promise<ReelListing[]>;
  /** Download reel `code` to `destPath` (mp4). */
  downloadReel(code: string, destPath: string): Promise<DownloadedReel>;
}

export class IgError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}
/** Challenge / login prompt / checkpoint: trip the circuit breaker (pause local jobs 3 h). */
export class IgChallengeError extends IgError {}
/** HTTP 429 or "please wait": trip the circuit breaker. */
export class IgRateLimitError extends IgError {
  constructor(message: string, public readonly retryAfterS?: number, options?: { cause?: unknown }) {
    super(message, options);
  }
}
/** Account or reel does not exist / is private. Not retryable. */
export class IgNotFoundError extends IgError {}

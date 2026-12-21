// Minimal client for one Apify call: run an Actor synchronously and get its
// dataset items (POST /v2/acts/{actor}/run-sync-get-dataset-items).
//
// Network goes through an injected `fetchImpl` (never the global fetch, per
// the adapters lint rule), and only to https://api.apify.com. The token is
// sent as a Bearer header, never in the URL, and never appears in an error
// message or log line. No retries: every run is billed by Apify.

export const APIFY_API_ORIGIN = 'https://api.apify.com';
/** Apify's documented cap for synchronous runs is 300 s; stay under it. */
export const DEFAULT_APIFY_TIMEOUT_S = 240;
export const DEFAULT_APIFY_MAX_BYTES = 5 * 1024 * 1024;

export interface ApifyFetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type ApifyFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<ApifyFetchResponse>;

export type ApifyErrorKind =
  | 'config'
  | 'bad_input'
  | 'auth'
  | 'payment'
  | 'not_found'
  | 'timeout'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'bad_response';

export class ApifyError extends Error {
  constructor(
    readonly kind: ApifyErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApifyError';
  }
}

export interface ApifyActorRunner {
  runSyncGetItems(input: Record<string, unknown>): Promise<unknown[]>;
}

export interface ApifyActorClientOptions {
  token: string;
  /** "owner/name" or "owner~name". */
  actorId: string;
  fetchImpl: ApifyFetch;
  timeoutSeconds?: number;
  maxBytes?: number;
}

const ACTOR_ID_RE = /^[a-z0-9][a-z0-9_-]*[~/][a-z0-9][a-z0-9_.-]*$/i;

const STATUS_KIND: Record<number, ApifyErrorKind> = {
  400: 'bad_input',
  401: 'auth',
  402: 'payment',
  403: 'auth',
  404: 'not_found',
  408: 'timeout',
  429: 'rate_limited',
};

export class ApifyActorClient implements ApifyActorRunner {
  private readonly url: string;
  private readonly timeoutSeconds: number;
  private readonly maxBytes: number;

  constructor(private readonly opts: ApifyActorClientOptions) {
    if (!opts.token) throw new ApifyError('config', 'APIFY_TOKEN is not set');
    if (!ACTOR_ID_RE.test(opts.actorId)) {
      throw new ApifyError('config', `invalid Apify actor id: ${opts.actorId}`);
    }
    this.timeoutSeconds = opts.timeoutSeconds ?? DEFAULT_APIFY_TIMEOUT_S;
    this.maxBytes = opts.maxBytes ?? DEFAULT_APIFY_MAX_BYTES;
    const actor = encodeURIComponent(opts.actorId.replace('/', '~')).replace('%7E', '~');
    this.url =
      `${APIFY_API_ORIGIN}/v2/acts/${actor}/run-sync-get-dataset-items` +
      `?format=json&clean=true&timeout=${this.timeoutSeconds}`;
  }

  /** The request URL (no token in it). Exposed for tests and logs. */
  get requestUrl(): string {
    return this.url;
  }

  async runSyncGetItems(input: Record<string, unknown>): Promise<unknown[]> {
    let res: ApifyFetchResponse;
    try {
      res = await this.opts.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(input),
        // Client-side bound slightly above the Actor timeout.
        signal: AbortSignal.timeout((this.timeoutSeconds + 30) * 1000),
      });
    } catch (e) {
      const aborted = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new ApifyError(
        aborted ? 'timeout' : 'network',
        aborted
          ? 'Apify run timed out'
          : `Apify request failed (${e instanceof Error ? e.name : 'error'})`,
      );
    }

    const body = await res.text();
    if (res.status < 200 || res.status >= 300) {
      const kind = STATUS_KIND[res.status] ?? (res.status >= 500 ? 'server' : 'bad_response');
      throw new ApifyError(
        kind,
        `Apify returned HTTP ${res.status}${apifyErrorType(body)}`,
        res.status,
      );
    }
    if (body.length > this.maxBytes) {
      throw new ApifyError(
        'bad_response',
        `Apify response too large (${body.length} bytes)`,
        res.status,
      );
    }
    const ct = res.headers.get('content-type');
    if (ct !== null && !/json/i.test(ct)) {
      throw new ApifyError(
        'bad_response',
        `Apify returned non-JSON content-type ${ct}`,
        res.status,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new ApifyError('bad_response', 'Apify returned a body that is not JSON', res.status);
    }
    if (!Array.isArray(parsed)) {
      throw new ApifyError('bad_response', 'Apify dataset items are not a JSON array', res.status);
    }
    return parsed;
  }
}

/** Only Apify's machine-readable error type, never free text. */
function apifyErrorType(body: string): string {
  try {
    const t = (JSON.parse(body) as { error?: { type?: unknown } })?.error?.type;
    return typeof t === 'string' && /^[a-z0-9-]{1,64}$/i.test(t) ? ` (${t})` : '';
  } catch {
    return '';
  }
}

/**
 * Typed errors for the Penpot RPC API. The backend answers errors with a
 * body `{type, code, hint, …}` (JSON or Transit); see Penpot's
 * `backend/src/app/http/errors.clj` for the status mapping:
 *
 *   authentication → 401, authorization → 403, not-found → 404,
 *   restriction → 400 (405 for method-not-allowed), validation → 400
 *   (409 only for `vern-conflict`, 413 for `request-body-too-large`),
 *   rate-limit / concurrency-limit → 429, internal → 500.
 *
 * There is no "stale revn" 409: Penpot applies a write sent with an old
 * `revn` and only refuses one *greater* than the stored revision
 * (`revn-conflict`, 400).
 */

export interface PenpotErrorBody {
  type?: string;
  code?: string;
  hint?: string;
  [key: string]: unknown;
}

export class PenpotApiError extends Error {
  /** RPC method that failed, e.g. `update-file`. */
  readonly method: string;
  readonly status: number;
  /** Penpot error type: `validation`, `restriction`, `not-found`, `authentication`… */
  readonly type: string | undefined;
  /** Penpot error code: `revn-conflict`, `feature-not-supported`, `object-not-found`… */
  readonly code: string | undefined;
  readonly hint: string | undefined;
  /** `: <rule> at layer <id> (<why>); …` when Penpot says what a refused save has wrong, else empty. */
  readonly problems: string;
  /** Full decoded error body. */
  readonly body: PenpotErrorBody | string | undefined;
  /** The file the request named (`fileId`, or `id` of a file method), when it named one. */
  fileId: string | undefined;

  constructor(method: string, status: number, body: PenpotErrorBody | string | undefined) {
    const b = typeof body === 'object' && body !== null ? body : undefined;
    super(describe(method, status, b, typeof body === 'string' ? body : undefined));
    this.name = 'PenpotApiError';
    this.method = method;
    this.status = status;
    this.type = b?.type;
    this.code = b?.code;
    this.hint = b?.hint;
    this.problems = problems(b?.['details']);
    this.body = body;
    this.fileId = undefined;
  }
}

/** What a save Penpot refused has wrong (`details` of `referential-integrity` and `invalid-move`), three at most. */
function problems(details: unknown): string {
  if (!Array.isArray(details)) return '';
  const lines = (details as Record<string, unknown>[])
    .filter((d) => typeof d?.['code'] === 'string')
    .map((d) => {
      // a refused move: the layers it could not find, or the parent
      const moved = d['reason'] === 'shape-not-found' && Array.isArray(d['shapeIds']);
      const at = moved
        ? (d['shapeIds'] as unknown[]).slice(0, 3).join(', ')
        : (d['shapeId'] ?? d['parentId']);
      const why = d['reason'] ?? d['hint'];
      return `${String(d['code'])}${at ? ` at layer ${String(at)}` : ''}${why ? ` (${String(why)})` : ''}`;
    });
  if (!lines.length) return '';
  const rest = lines.length - 3;
  return `: ${lines.slice(0, 3).join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`;
}

function describe(
  method: string,
  status: number,
  b: PenpotErrorBody | undefined,
  raw: string | undefined,
): string {
  const what = [b?.type, b?.code].filter(Boolean).join('/');
  let msg = `Penpot ${method} failed (${status}${what ? ` ${what}` : ''})`;
  const hint =
    b?.hint ??
    (typeof b?.['explain'] === 'string' ? (b['explain'] as string).split('\n')[0] : undefined);
  if (hint) msg += `: ${hint}`;
  else if (raw) msg += `: ${raw.slice(0, 300)}`;
  msg += problems(b?.['details']);
  const advice = ADVICE[b?.code ?? ''];
  if (advice) msg += `. ${advice}`;
  return msg;
}

const ADVICE: Record<string, string> = {
  'revn-conflict':
    'The revn sent is newer than the stored one: the cached file is from a different timeline; re-read the file.',
  'vern-conflict':
    'A different version of the file was restored meanwhile; re-read the file before writing.',
  'feature-not-supported': 'The team uses a feature this client did not declare.',
  'file-feature-mismatch':
    'The file and its team disagree on features (missing migration); open it in Penpot first.',
  'object-not-found':
    'The connected account cannot see it (it may belong to another account or team, be deleted, or the id is wrong).',
};

/** The backend answered but the request could not even reach it (network, timeout). */
export class PenpotNetworkError extends Error {
  readonly method: string;
  constructor(method: string, cause: unknown) {
    super(
      `Penpot ${method}: request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'PenpotNetworkError';
    this.method = method;
  }
}

export function isPenpotError(e: unknown, code?: string): e is PenpotApiError {
  return e instanceof PenpotApiError && (code === undefined || e.code === code);
}

/**
 * `get-file` answered with data still in a storage encoding the engine
 * cannot read (an unresolved `penpot/pointer`, an unknown Transit tag where
 * a page or shape belongs). Thrown instead of reading the file as empty.
 */
export class PenpotUndecodedDataError extends Error {
  readonly fileId: string;
  /** Where in the file data, e.g. `pagesIndex.<id>.objects`. */
  readonly path: string;
  /** The Transit tag left undecoded. */
  readonly tag: string;
  constructor(fileId: string, path: string, tag: string) {
    super(
      `Penpot file ${fileId}: ${path} arrived as Transit tag '${tag}', a storage encoding ` +
        `penpot-tools cannot decode, so the file cannot be read safely. Update penpot-tools ` +
        `or report the Penpot version.`,
    );
    this.name = 'PenpotUndecodedDataError';
    this.fileId = fileId;
    this.path = path;
    this.tag = tag;
  }
}

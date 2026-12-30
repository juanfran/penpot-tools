/** Checking a Penpot address and access token before they are saved. */

export interface PenpotProfile {
  id: string;
  fullname?: string;
}

export type LoginProblem = 'unreachable' | 'not-penpot' | 'token-rejected' | 'mcp-key';

export class LoginError extends Error {
  constructor(
    readonly problem: LoginProblem,
    message: string,
  ) {
    super(message);
    this.name = 'LoginError';
  }
}

const ANONYMOUS_PROFILE_ID = '00000000-0000-0000-0000-000000000000';
const TIMEOUT_MS = 10_000;

/** The profile `token` acts as on `baseUrl`. Throws {@link LoginError}. */
export async function checkLogin(
  baseUrl: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<PenpotProfile> {
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(`${baseUrl}/api/main/methods/get-profile`, {
      headers: { ...headers, Authorization: `Token ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await res.json().catch(() => null);
  } catch {
    throw new LoginError('unreachable', `Could not reach a Penpot instance at ${baseUrl}`);
  }
  const { id, fullname, code } = (body ?? {}) as { id?: string; fullname?: string; code?: string };
  // A key of Penpot's own MCP server: Penpot takes it on that server's commands only.
  if (res.status === 403 && code === 'token-auth-required') {
    throw new LoginError('mcp-key', `${baseUrl}: this is an MCP key, not an access token`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new LoginError('token-rejected', `${baseUrl} rejected the access token`);
  }
  if (!res.ok) {
    throw new LoginError(
      'not-penpot',
      `${baseUrl} answered HTTP ${res.status}. Is this a Penpot instance?`,
    );
  }
  if (typeof id !== 'string') {
    throw new LoginError('not-penpot', `${baseUrl} does not look like a Penpot instance`);
  }
  // Penpot answers an unknown token with the anonymous profile, not a 401.
  if (id === ANONYMOUS_PROFILE_ID) {
    throw new LoginError('token-rejected', `${baseUrl} rejected the access token`);
  }
  return { id, ...(fullname ? { fullname } : {}) };
}

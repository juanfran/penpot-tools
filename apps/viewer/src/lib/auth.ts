import { createServerFn, createServerOnlyFn } from '@tanstack/react-start';
import { getRequest, setCookie } from '@tanstack/react-start/server';
import { updateMcpLogin } from './server/mcp-state';
import { checkLogin } from '@penpot-tools/local-state';
import { DEFAULT_PENPOT_URL, normalizePenpotUrl } from '@penpot-tools/local-state/instance';

const TOKEN_COOKIE = 'penpot_token';
const BASE_URL_COOKIE = 'penpot_base_url';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function readCookie(name: string): string | null {
  const cookieHeader = getRequest().headers.get('cookie');
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export const getTokenFromCookie = createServerOnlyFn(() => readCookie(TOKEN_COOKIE));

/** Instance the viewer starts on before anyone picks one at login. */
function getDefaultPenpotUrl(): string {
  const fromEnv = process.env['PENPOT_BASE_URL'];
  if (!fromEnv) return DEFAULT_PENPOT_URL;
  try {
    return normalizePenpotUrl(fromEnv);
  } catch {
    console.warn(`Ignoring invalid PENPOT_BASE_URL "${fromEnv}"`);
    return DEFAULT_PENPOT_URL;
  }
}

/**
 * Base URL of the Penpot instance this browser session talks to: the one
 * chosen at login, else `PENPOT_BASE_URL`, else design.penpot.app.
 */
export const getPenpotBaseUrl = createServerOnlyFn((): string => {
  const fromCookie = readCookie(BASE_URL_COOKIE);
  if (fromCookie) {
    try {
      return normalizePenpotUrl(fromCookie);
    } catch {
      // Tampered or stale cookie: fall through to the default.
    }
  }
  return getDefaultPenpotUrl();
});

export const getPenpotBaseUrlFn = createServerFn({ method: 'GET' }).handler(() =>
  getPenpotBaseUrl(),
);

export const saveApiKeyFn = createServerFn({ method: 'POST' })
  .inputValidator((data: { token: string; baseUrl: string }) => ({
    token: data.token.trim(),
    baseUrl: normalizePenpotUrl(data.baseUrl),
  }))
  .handler(async ({ data }) => {
    await checkLogin(data.baseUrl, data.token);
    const cookieOptions = {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: COOKIE_MAX_AGE,
    } as const;
    // setCookie URL-encodes the value itself; readCookie decodes it once.
    setCookie(TOKEN_COOKIE, data.token, cookieOptions);
    setCookie(BASE_URL_COOKIE, data.baseUrl, cookieOptions);
    await updateMcpLogin(data.token, data.baseUrl);
  });

export const isAuthenticatedFn = createServerFn({ method: 'GET' }).handler(async () => {
  return !!getTokenFromCookie();
});

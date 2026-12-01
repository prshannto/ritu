import { Auth } from '@auth/core';
import {
  FALLBACK_COOKIE_NAME,
  buildCookieHeader,
  createAuthConfig,
  getAuthorizedSession,
  getCookieValue,
  isAuthConfigured,
  isHttpsUrl,
  renderAccessDeniedResponse,
  sendWebResponse,
  startGoogleAuth,
  toWebRequest,
} from '../lib/auth.js';

const INTERACTION_ERRORS = new Set([
  'interaction_required',
  'login_required',
  'consent_required',
  'account_selection_required',
]);

function normalizeAuthRequest(webReq) {
  const url = new URL(webReq.url);
  if (!url.searchParams.has('authPath')) {
    return { req: webReq, url };
  }

  const rawSubPath = (url.searchParams.get('authPath') || '').replace(/^\/+/, '');
  url.searchParams.delete('authPath');
  url.pathname = rawSubPath ? `/api/auth/${rawSubPath}` : '/api/auth';

  const cleanedReq = new Request(url.toString(), {
    method: webReq.method,
    headers: webReq.headers,
    body: webReq.method !== 'GET' && webReq.method !== 'HEAD' ? webReq.body : undefined,
    duplex: webReq.method !== 'GET' && webReq.method !== 'HEAD' ? 'half' : undefined,
  });

  return { req: cleanedReq, url };
}

export async function handleAuthRequest(rawReq) {
  if (!isAuthConfigured()) {
    return renderAccessDeniedResponse(503);
  }

  const { req: webReq, url } = normalizeAuthRequest(rawReq);
  const isHttps = isHttpsUrl(webReq.url);
  const clearFallbackCookie = buildCookieHeader(FALLBACK_COOKIE_NAME, '', {
    maxAge: 0,
    isHttps,
  });

  if (url.pathname === '/api/auth/callback/google') {
    const oauthError = url.searchParams.get('error');
    if (oauthError) {
      if (INTERACTION_ERRORS.has(oauthError)) {
        const cookieHeader = webReq.headers.get('cookie') || '';
        const alreadyTried = getCookieValue(cookieHeader, FALLBACK_COOKIE_NAME) === '1';
        if (!alreadyTried) {
          const markTriedCookie = buildCookieHeader(FALLBACK_COOKIE_NAME, '1', {
            maxAge: 120,
            isHttps,
          });
          return await startGoogleAuth(webReq, 'select_account', [markTriedCookie]);
        }
      }
      return renderAccessDeniedResponse(403, [clearFallbackCookie]);
    }

    const authRes = await Auth(webReq, createAuthConfig({ isHttps }));
    const location = authRes.headers.get('location') || '';
    if (location.includes('/api/auth/denied')) {
      return renderAccessDeniedResponse(403, [clearFallbackCookie]);
    }

    const outHeaders = new Headers(authRes.headers);
    outHeaders.set('Cache-Control', 'private, no-store');
    outHeaders.set('X-Robots-Tag', 'noindex, nofollow');
    outHeaders.append('Set-Cookie', clearFallbackCookie);

    return new Response(authRes.body, {
      status: authRes.status,
      headers: outHeaders,
    });
  }

  if (url.pathname === '/api/auth/session' && webReq.method === 'GET') {
    const session = await getAuthorizedSession(webReq);
    return new Response(
      JSON.stringify({
        authenticated: Boolean(session),
        user: session ? { email: session.email } : null,
      }),
      {
        status: session ? 200 : 401,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'private, no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      }
    );
  }

  // Never expose Auth.js built-in login screen, Google button, provider list, or error UI
  return renderAccessDeniedResponse(403, [clearFallbackCookie]);
}

export default async function handler(nodeReq, nodeRes) {
  const webReq = await toWebRequest(nodeReq);
  const webRes = await handleAuthRequest(webReq);
  await sendWebResponse(nodeRes, webRes);
}


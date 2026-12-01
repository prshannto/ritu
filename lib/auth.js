import { Auth, skipCSRFCheck } from '@auth/core';
import { getToken } from '@auth/core/jwt';
import Google from '@auth/core/providers/google';

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const FALLBACK_COOKIE_NAME = 'auth_fallback_tried';

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function getAuthSecret() {
  return process.env.AUTH_SECRET || '';
}

export function getAllowedEmails() {
  const raw = process.env.ALLOWED_EMAIL || process.env.ALLOWED_EMAILS || '';
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((entry) => normalizeEmail(entry))
      .filter(Boolean)
  );
}

export function isEmailAllowed(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  return getAllowedEmails().has(normalized);
}

export function getGoogleCredentials() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || process.env.AUTH_GOOGLE_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || process.env.AUTH_GOOGLE_SECRET || '',
  };
}

export function isAuthConfigured() {
  const { clientId, clientSecret } = getGoogleCredentials();
  return Boolean(getAuthSecret() && getAllowedEmails().size > 0 && clientId && clientSecret);
}

export function isHttpsUrl(urlStr) {
  return typeof urlStr === 'string' && urlStr.startsWith('https://');
}

export function getCookieValue(cookieHeader, name) {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

export function buildCookieHeader(name, value, { maxAge, isHttps }) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function createAuthConfig({ isHttps, skipCsrf = false } = {}) {
  const { clientId, clientSecret } = getGoogleCredentials();

  const config = {
    basePath: '/api/auth',
    trustHost: true,
    secret: getAuthSecret(),
    useSecureCookies: Boolean(isHttps),
    session: {
      strategy: 'jwt',
      maxAge: SESSION_MAX_AGE_SECONDS,
      updateAge: 24 * 60 * 60,
    },
    pages: {
      signIn: '/api/auth/denied',
      error: '/api/auth/denied',
    },
    providers: [
      Google({
        clientId,
        clientSecret,
        authorization: {
          params: {
            scope: 'openid email profile',
          },
        },
      }),
    ],
    callbacks: {
      async signIn({ account, profile }) {
        if (account?.provider !== 'google' || !profile) {
          return false;
        }
        return profile.email_verified === true && isEmailAllowed(profile.email);
      },
      async jwt({ token, account, profile }) {
        if (account && profile) {
          token.email = normalizeEmail(profile.email);
          token.emailVerified = profile.email_verified === true;
        }
        if (token?.emailVerified !== true || !isEmailAllowed(token?.email)) {
          return null;
        }
        return token;
      },
      async session({ session, token }) {
        return {
          user: {
            email: token?.email || null,
          },
          expires: session.expires,
        };
      },
    },
  };

  if (skipCsrf) {
    config.skipCSRFCheck = skipCSRFCheck;
  }

  return config;
}

/**
 * Verifies the existing HTTP-only Auth.js session cookie locally using AUTH_SECRET.
 * Avoids any Google network requests on subsequent visits.
 */
export async function getAuthorizedSession(webReq) {
  if (!isAuthConfigured()) return null;
  const secret = getAuthSecret();
  const secureCookie = isHttpsUrl(webReq.url);

  try {
    const token = await getToken({
      req: webReq,
      secret,
      secureCookie,
    });

    if (token && token.emailVerified === true && isEmailAllowed(token.email)) {
      return { email: normalizeEmail(token.email) };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Initiates a server-side Google OAuth redirect through Auth.js without rendering any login page.
 */
export async function startGoogleAuth(webReq, promptMode = 'none', extraSetCookies = []) {
  const origin = new URL(webReq.url).origin;
  const isHttps = isHttpsUrl(webReq.url);
  const signinUrl = new URL('/api/auth/signin/google', origin);
  signinUrl.searchParams.set('prompt', promptMode);
  signinUrl.searchParams.set('callbackUrl', '/');

  const headers = new Headers();
  const cookieHeader = webReq.headers.get('cookie');
  if (cookieHeader) {
    headers.set('cookie', cookieHeader);
  }
  headers.set('content-type', 'application/x-www-form-urlencoded');

  const internalReq = new Request(signinUrl.toString(), {
    method: 'POST',
    headers,
    body: new URLSearchParams({ callbackUrl: '/' }).toString(),
  });

  const authRes = await Auth(internalReq, createAuthConfig({ isHttps, skipCsrf: true }));
  const location = authRes.headers.get('location');

  if (!location || !location.startsWith('https://accounts.google.com/')) {
    return renderAccessDeniedResponse(403);
  }

  const outHeaders = new Headers({
    Location: location,
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  });

  const setCookies =
    typeof authRes.headers.getSetCookie === 'function' ? authRes.headers.getSetCookie() : [];
  for (const c of setCookies) {
    outHeaders.append('Set-Cookie', c);
  }
  for (const c of extraSetCookies) {
    outHeaders.append('Set-Cookie', c);
  }

  return new Response(null, {
    status: 302,
    headers: outHeaders,
  });
}

export function renderAccessDeniedResponse(status = 403, extraSetCookies = []) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex,nofollow" />
  <title>Access Denied</title>
  <style>
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      background: #000;
      color: rgba(255, 255, 255, 0.55);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: grid;
      place-items: center;
    }
    p {
      font-size: 0.9rem;
      letter-spacing: 0.08em;
      text-transform: lowercase;
    }
  </style>
</head>
<body>
  <p>access denied</p>
</body>
</html>`;

  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  for (const c of extraSetCookies) {
    headers.append('Set-Cookie', c);
  }

  return new Response(html, { status, headers });
}

export function getExternalOrigin(nodeReq) {
  const xfProto = nodeReq.headers['x-forwarded-proto'];
  const protoRaw = Array.isArray(xfProto) ? xfProto[0] : xfProto;
  const proto = protoRaw
    ? protoRaw.split(',')[0].trim()
    : nodeReq.socket?.encrypted
      ? 'https'
      : 'http';

  const xfHost = nodeReq.headers['x-forwarded-host'];
  const hostRaw = Array.isArray(xfHost) ? xfHost[0] : xfHost || nodeReq.headers.host || 'localhost';
  const host = hostRaw.split(',')[0].trim();

  return `${proto}://${host}`;
}

export async function toWebRequest(nodeReq) {
  const origin = getExternalOrigin(nodeReq);
  const fullUrl = new URL(nodeReq.url || '/', origin);

  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeReq.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  const method = (nodeReq.method || 'GET').toUpperCase();
  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of nodeReq) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    if (chunks.length > 0) {
      body = Buffer.concat(chunks);
    }
  }

  return new Request(fullUrl.toString(), {
    method,
    headers,
    body,
  });
}

export async function sendWebResponse(nodeRes, webRes) {
  nodeRes.statusCode = webRes.status;

  const setCookies =
    typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
  if (setCookies.length > 0) {
    nodeRes.setHeader('Set-Cookie', setCookies);
  }

  for (const [key, value] of webRes.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') continue;
    nodeRes.setHeader(key, value);
  }

  if (!webRes.body || webRes.status === 204 || webRes.status === 302) {
    nodeRes.end();
    return;
  }

  const arrayBuf = await webRes.arrayBuffer();
  nodeRes.end(Buffer.from(arrayBuf));
}


import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getAuthorizedSession,
  isAuthConfigured,
  renderAccessDeniedResponse,
  sendWebResponse,
  startGoogleAuth,
  toWebRequest,
} from '../lib/auth.js';

const PRIVATE_ROOT = path.resolve(process.cwd(), 'private');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sanitizeRelativePath(rawPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath || '');
  } catch {
    return null;
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }

  const trimmed = decoded.replace(/^\/+/, '');
  const normalized = path.posix.normalize(trimmed || 'index.html');

  if (
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/') ||
    normalized === '.'
  ) {
    return normalized === '.' ? 'index.html' : null;
  }

  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return null;
  }

  return normalized;
}

function isTopLevelHtmlNavigation(webReq, relPath) {
  if (webReq.method !== 'GET') return false;
  if (relPath !== 'index.html') return false;

  const fetchDest = (webReq.headers.get('sec-fetch-dest') || '').toLowerCase();
  const accept = (webReq.headers.get('accept') || '').toLowerCase();
  return fetchDest === 'document' || accept.includes('text/html');
}

export async function handleServeRequest(webReq) {
  if (!isAuthConfigured()) {
    return renderAccessDeniedResponse(503);
  }

  const url = new URL(webReq.url);
  const rawPath = url.searchParams.has('path') ? url.searchParams.get('path') : url.pathname;
  const relPath = sanitizeRelativePath(rawPath);

  if (!relPath) {
    return new Response('Forbidden', {
      status: 403,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  // Always check existing HTTP-only session cookie first (local verification, zero Google request)
  const session = await getAuthorizedSession(webReq);

  if (!session) {
    if (isTopLevelHtmlNavigation(webReq, relPath)) {
      return await startGoogleAuth(webReq, 'none');
    }
    return new Response('Unauthorized', {
      status: 401,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  if (webReq.method !== 'GET' && webReq.method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  const fullPath = path.resolve(PRIVATE_ROOT, relPath);
  if (!fullPath.startsWith(PRIVATE_ROOT + path.sep)) {
    return new Response('Forbidden', {
      status: 403,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext];
  if (!contentType) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  try {
    const fileBuf = await fs.readFile(fullPath);
    return new Response(webReq.method === 'HEAD' ? null : fileBuf, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'EISDIR')) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
    return new Response('Internal Server Error', {
      status: 500,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }
}

export default async function handler(nodeReq, nodeRes) {
  const webReq = await toWebRequest(nodeReq);
  const webRes = await handleServeRequest(webReq);
  await sendWebResponse(nodeRes, webRes);
}


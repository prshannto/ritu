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
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <meta name="theme-color" content="#000000" />
  <meta name="robots" content="noindex,nofollow" />
  <title>It's Not You Honey</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: #000;
      overflow: hidden;
      touch-action: none;
      user-select: none;
      -webkit-tap-highlight-color: transparent;
    }
    canvas {
      display: block;
      width: 100vw;
      height: 100dvh;
      touch-action: none;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
  </style>
</head>
<body>
  <canvas id="c" aria-label="it's not you honey, this is only for my honey"></canvas>
  <p class="sr-only">it's not you honey — this is only for my honey</p>
  <script>
  (() => {
    const RAMP = ' .:-=+*#%&$@';
    const SCRAMBLE = '@#%&$*+=-:.';
    const AMBIENT = ['·', '✦', '+', '♡', '.'];
    const TRAIL = ['♡', '✦', '*', '·'];

    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d', { alpha: false });
    const sampleCanvas = document.createElement('canvas');
    const sCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

    const st = {
      vw: 0, vh: 0, dpr: 1, cols: 0, rows: 0, cellW: 5, cellH: 6.2,
      ox: 0, oy: 0, fontSpec: '600 6px monospace',
      buf: null, dispX: new Float32Array(0), dispY: new Float32Array(0),
      velX: new Float32Array(0), velY: new Float32Array(0),
      px: 0, py: 0, pActive: false, pEnergy: 0, lx: -9999, ly: -9999,
      introElapsed: 0, introMs: 1450,
      ambient: [], sparks: [], pulses: [], lastTime: null,
    };

    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const smoothstep = (e0, e1, x) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    };

    function wrapLines(mCtx, text, maxW) {
      const words = text.split(/\\s+/);
      const lines = [];
      let cur = '';
      for (const w of words) {
        const next = cur ? cur + ' ' + w : w;
        if (mCtx.measureText(next).width <= maxW) cur = next;
        else { if (cur) lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
      return lines;
    }

    function buildGridBuffer() {
      const { cols, rows, cellW, cellH } = st;
      const total = cols * rows;
      const rArr = new Uint8Array(total);
      const gArr = new Uint8Array(total);
      const bArr = new Uint8Array(total);
      const lumArr = new Float32Array(total);

      const aspectY = cellW / cellH;
      const vH = rows / aspectY;
      const maxW = cols * 0.88;
      const maxH = vH * 0.82;

      let fSize = clamp(Math.floor(cols / 7.2), 11, 22);
      let lines1 = [];
      let lines2 = [];
      let emojiR = 0;

      sCtx.save();
      if ('letterSpacing' in sCtx) sCtx.letterSpacing = '0.6px';
      while (fSize >= 8) {
        sCtx.font = '700 ' + fSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        lines1 = wrapLines(sCtx, "it's not you honey", maxW);
        const subSize = Math.max(7, Math.round(fSize * 0.78));
        sCtx.font = '700 ' + subSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        lines2 = wrapLines(sCtx, 'this is only for my honey ♥', maxW);
        emojiR = fSize * 1.45;
        const needH = emojiR * 2.3 + lines1.length * fSize * 1.3 + lines2.length * subSize * 1.35 + fSize * 1.2;
        if (needH <= maxH) break;
        fSize -= 1;
      }

      const subSize = Math.max(7, Math.round(fSize * 0.78));
      const step1 = fSize * 1.3;
      const step2 = subSize * 1.35;
      const gapEmoji = fSize * 0.9;
      const gapSub = fSize * 0.55;
      const blockH = emojiR * 2 + gapEmoji + lines1.length * step1 + gapSub + lines2.length * step2;
      const topY = (vH - blockH) * 0.5;

      sCtx.fillStyle = '#000';
      sCtx.fillRect(0, 0, cols, rows);
      sCtx.scale(1, aspectY);

      // Draw glowing sad pixel emoji
      const ex = cols * 0.5;
      const ey = topY + emojiR;
      const sw = Math.max(1.6, emojiR * 0.14);

      sCtx.lineCap = 'round';
      sCtx.lineJoin = 'round';
      sCtx.fillStyle = 'rgba(255, 196, 86, 0.22)';
      sCtx.beginPath();
      sCtx.arc(ex, ey, emojiR, 0, Math.PI * 2);
      sCtx.fill();

      sCtx.strokeStyle = '#ffd166';
      sCtx.lineWidth = sw;
      sCtx.beginPath();
      sCtx.arc(ex, ey, emojiR, 0, Math.PI * 2);
      sCtx.stroke();

      // Sad eyebrows & downcast eyes
      const eyeX = emojiR * 0.36;
      const eyeY = ey - emojiR * 0.12;
      sCtx.fillStyle = '#ffd166';
      sCtx.beginPath();
      sCtx.arc(ex - eyeX, eyeY, Math.max(1.3, emojiR * 0.13), 0, Math.PI * 2);
      sCtx.arc(ex + eyeX, eyeY, Math.max(1.3, emojiR * 0.13), 0, Math.PI * 2);
      sCtx.fill();

      // Sad brows
      sCtx.lineWidth = Math.max(1.2, sw * 0.78);
      sCtx.beginPath();
      sCtx.moveTo(ex - eyeX - emojiR * 0.18, eyeY - emojiR * 0.18);
      sCtx.lineTo(ex - eyeX + emojiR * 0.16, eyeY - emojiR * 0.30);
      sCtx.moveTo(ex + eyeX + emojiR * 0.18, eyeY - emojiR * 0.18);
      sCtx.lineTo(ex + eyeX - emojiR * 0.16, eyeY - emojiR * 0.30);
      sCtx.stroke();

      // Frown mouth
      sCtx.strokeStyle = '#ff9ec0';
      sCtx.lineWidth = sw;
      sCtx.beginPath();
      sCtx.arc(ex, ey + emojiR * 0.56, emojiR * 0.36, Math.PI * 1.18, Math.PI * 1.82);
      sCtx.stroke();

      // Glowing teardrop
      sCtx.fillStyle = '#6ecbff';
      sCtx.beginPath();
      sCtx.arc(ex + eyeX + emojiR * 0.12, eyeY + emojiR * 0.28, Math.max(1.2, emojiR * 0.12), 0, Math.PI * 2);
      sCtx.fill();

      // Main line: "it's not you honey"
      sCtx.textAlign = 'center';
      sCtx.textBaseline = 'middle';
      const y1Start = topY + emojiR * 2 + gapEmoji;
      const g1 = sCtx.createLinearGradient(0, y1Start, 0, y1Start + lines1.length * step1);
      g1.addColorStop(0, '#ffffff');
      g1.addColorStop(1, '#ffd6e6');
      sCtx.fillStyle = g1;
      sCtx.font = '700 ' + fSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      for (let i = 0; i < lines1.length; i++) {
        sCtx.fillText(lines1[i], ex, y1Start + (i + 0.5) * step1);
      }

      // Sub line: "this is only for my honey ♥"
      const y2Start = y1Start + lines1.length * step1 + gapSub;
      sCtx.fillStyle = '#ff6b9d';
      sCtx.font = '700 ' + subSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      for (let i = 0; i < lines2.length; i++) {
        sCtx.fillText(lines2[i], ex, y2Start + (i + 0.5) * step2);
      }
      sCtx.restore();

      const pixels = sCtx.getImageData(0, 0, cols, rows).data;
      for (let i = 0; i < total; i++) {
        const p = i * 4;
        const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        if (lum > 0.16) {
          rArr[i] = Math.min(255, (r * 1.2) | 0);
          gArr[i] = Math.min(255, (g * 1.2) | 0);
          bArr[i] = Math.min(255, (b * 1.2) | 0);
          lumArr[i] = clamp(0.62 + (lum - 0.16) * 0.46, 0.62, 1);
        }
      }
      st.buf = { r: rArr, g: gArr, b: bArr, lum: lumArr };
    }

    function initAmbient() {
      const n = st.vw < 560 ? 22 : 38;
      st.ambient = [];
      for (let i = 0; i < n; i++) {
        const ch = AMBIENT[i % AMBIENT.length];
        st.ambient.push({
          x: Math.random() * st.vw, y: Math.random() * st.vh,
          vy: 8 + Math.random() * 14, vx: (Math.random() - 0.5) * 6,
          alpha: 0.1 + Math.random() * 0.24, phase: Math.random() * Math.PI * 2,
          ch, heart: ch === '♡',
        });
      }
    }

    function resize() {
      st.vw = window.innerWidth;
      st.vh = window.innerHeight;
      st.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(st.vw * st.dpr);
      canvas.height = Math.floor(st.vh * st.dpr);

      const areaW = Math.min(st.vw * 0.94, st.vh * 0.92);
      const tCols = st.vw < 480 ? 86 : st.vw < 900 ? 106 : 122;
      st.cellW = clamp(areaW / tCols, 3.8, 6.6);
      st.cellH = st.cellW * 1.24;
      st.cols = Math.max(32, Math.floor(st.vw / st.cellW));
      st.rows = Math.max(32, Math.floor(st.vh / st.cellH));
      st.ox = (st.vw - st.cols * st.cellW) * 0.5;
      st.oy = (st.vh - st.rows * st.cellH) * 0.5;
      st.fontSpec = '600 ' + (st.cellH * 0.94).toFixed(2) + 'px "JetBrains Mono", "Fira Code", monospace';

      const total = st.cols * st.rows;
      st.dispX = new Float32Array(total);
      st.dispY = new Float32Array(total);
      st.velX = new Float32Array(total);
      st.velY = new Float32Array(total);
      sampleCanvas.width = st.cols;
      sampleCanvas.height = st.rows;

      buildGridBuffer();
      initAmbient();
    }

    function spawnSpark(x, y, burst) {
      const ch = TRAIL[Math.floor(Math.random() * TRAIL.length)];
      st.sparks.push({
        x: x + (Math.random() - 0.5) * (burst ? 24 : 10),
        y: y + (Math.random() - 0.5) * (burst ? 24 : 10),
        vx: (Math.random() - 0.5) * (burst ? 56 : 20),
        vy: -12 - Math.random() * (burst ? 44 : 22),
        life: 0, max: burst ? 900 : 680, ch, heart: ch === '♡',
      });
      if (st.sparks.length > 36) st.sparks.shift();
    }

    function frame(now) {
      requestAnimationFrame(frame);
      if (st.lastTime === null) st.lastTime = now;
      const dt = Math.min(64, Math.max(0, now - st.lastTime));
      st.lastTime = now;
      st.introElapsed = Math.min(st.introMs, st.introElapsed + dt);

      st.pEnergy = st.pActive ? Math.min(1, st.pEnergy + dt * 0.012) : Math.max(0, st.pEnergy - dt * 0.003);
      st.pulses = st.pulses.filter((p) => now - p.t < 1200);

      ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, st.vw, st.vh);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.font = st.fontSpec;

      const tSec = now * 0.001;
      for (const pt of st.ambient) {
        pt.y -= pt.vy * (dt * 0.001);
        pt.x += Math.sin(tSec * 0.8 + pt.phase) * pt.vx * (dt * 0.001);
        if (pt.y < -16) { pt.y = st.vh + 16; pt.x = Math.random() * st.vw; }
        const a = (pt.alpha * (0.55 + 0.45 * Math.sin(tSec * 2.1 + pt.phase))).toFixed(3);
        ctx.fillStyle = pt.heart ? 'rgba(255,92,138,' + a + ')' : 'rgba(245,225,255,' + a + ')';
        ctx.fillText(pt.ch, pt.x, pt.y);
      }
      for (let i = st.sparks.length - 1; i >= 0; i--) {
        const sp = st.sparks[i];
        sp.life += dt;
        if (sp.life >= sp.max) { st.sparks.splice(i, 1); continue; }
        const p = sp.life / sp.max;
        sp.x += sp.vx * (dt * 0.001);
        sp.y += sp.vy * (dt * 0.001);
        const a = ((1 - p) * (1 - p) * 0.88).toFixed(3);
        ctx.fillStyle = sp.heart ? 'rgba(255,92,138,' + a + ')' : 'rgba(255,214,153,' + a + ')';
        ctx.fillText(sp.ch, sp.x, sp.y);
      }

      if (!st.buf) return;
      const { cols, rows, cellW, cellH, ox, oy, buf, dispX, dispY, velX, velY } = st;
      const introT = clamp(st.introElapsed / st.introMs, 0, 1);
      const halfC = cols * 0.5, halfR = rows * 0.5;
      const cxScreen = st.vw * 0.5, cyScreen = st.vh * 0.48;
      const dtStep = Math.min(2.2, dt / 16.67);
      const repR = st.vw < 560 ? 96 : 148, repRSq = repR * repR;
      const repStr = st.vw < 560 ? 4.4 : 6.2;
      const damp = Math.pow(0.79, dtStep);
      const breathY = Math.sin(tSec * 1.45) * 1.0;

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const idx = row * cols + col;
          let lum = buf.lum[idx];
          let r = buf.r[idx], g = buf.g[idx], b = buf.b[idx];
          let homeX = ox + (col + 0.5) * cellW;
          let homeY = oy + (row + 0.5) * cellH + breathY;
          let scrambleBoost = 0;

          if (introT < 1) {
            const rNorm = Math.min(1, Math.hypot((col - halfC) / halfC, (row - halfR) / halfR));
            const loc = clamp(introT * 1.35 - rNorm * 0.35, 0, 1);
            if (loc <= 0.01) continue;
            const u = loc - 1, c1 = 1.95, c3 = c1 + 1;
            const back = 1 + c3 * u * u * u + c1 * u * u;
            const popScale = 0.24 + 0.76 * back;
            homeX = cxScreen + (homeX - cxScreen) * popScale;
            homeY = cyScreen + (homeY - cyScreen) * popScale;
            const em = smoothstep(0, 0.45, loc);
            const sg = Math.sin(loc * Math.PI) * 0.28;
            lum = clamp(lum * em + sg * lum, 0, 1);
            r = Math.min(255, r * (em + sg)); g = Math.min(255, g * (em + sg)); b = Math.min(255, b * (em + sg));
            if (loc < 0.72) scrambleBoost = (1 - loc / 0.72) * 0.75;
          }

          let dx = dispX[idx], dy = dispY[idx], vx = velX[idx], vy = velY[idx];
          const active = lum >= 0.032 || scrambleBoost >= 0.15;

          if (active && st.pEnergy > 0.02) {
            const pdx = homeX + dx * 0.35 - st.px, pdy = homeY + dy * 0.35 - st.py;
            const dSq = pdx * pdx + pdy * pdy;
            if (dSq < repRSq && dSq > 0.5) {
              const d = Math.sqrt(dSq), t = 1 - d / repR;
              const f = t * t * repStr * st.pEnergy * dtStep;
              const nx = pdx / d, ny = pdy / d;
              vx += (nx - ny * 0.18) * f;
              vy += (ny + nx * 0.18) * f;
            }
          }

          if (dx || dy || vx || vy) {
            vx = (vx - dx * 0.095 * dtStep) * damp;
            vy = (vy - dy * 0.095 * dtStep) * damp;
            dx += vx * dtStep; dy += vy * dtStep;
            if (Math.abs(dx) < 0.04 && Math.abs(dy) < 0.04 && Math.abs(vx) < 0.04 && Math.abs(vy) < 0.04) {
              dx = dy = vx = vy = 0;
            } else {
              dx = clamp(dx, -38, 38); dy = clamp(dy, -38, 38);
            }
            dispX[idx] = dx; dispY[idx] = dy; velX[idx] = vx; velY[idx] = vy;
          }

          if (!active) continue;
          const drawX = homeX + dx, drawY = homeY + dy;
          const dGlow = clamp(Math.hypot(dx, dy) / 22, 0, 1);
          const shim = Math.sin(col * 0.14 + row * 0.09 - tSec * 1.9) * 0.04;
          let dLum = clamp(lum + shim + scrambleBoost * 0.14 + dGlow * 0.22, 0, 1);

          if (dGlow > 0.05) {
            r = Math.min(255, r + dGlow * 85);
            g = Math.min(255, g + dGlow * 32);
            b = Math.min(255, b + dGlow * 62);
          }

          let heart = false;
          for (const pu of st.pulses) {
            const age = (now - pu.t) / 1200, ringR = age * pu.r;
            const diff = Math.abs(Math.hypot(drawX - pu.x, drawY - pu.y) - ringR);
            if (diff < 32) {
              const wf = (1 - diff / 32) * (1 - age);
              dLum = clamp(dLum + wf * 0.4, 0, 1);
              r = Math.min(255, r + wf * 95); g = Math.min(255, g + wf * 38); b = Math.min(255, b + wf * 68);
              if (wf > 0.4 && (col + row) % 7 === 0) heart = true;
            }
          }

          let ch;
          if (heart) ch = '♡';
          else if (scrambleBoost > 0.28) {
            ch = SCRAMBLE[Math.floor(Math.abs(Math.sin(col * 19.3 + row * 7.1 + tSec * 18)) * SCRAMBLE.length) % SCRAMBLE.length];
          } else {
            ch = RAMP[Math.min(RAMP.length - 1, Math.floor(dLum * (RAMP.length - 1)))];
          }
          if (ch === ' ') continue;

          ctx.fillStyle = 'rgb(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ')';
          ctx.fillText(ch, drawX, drawY);
        }
      }
    }

    window.addEventListener('resize', resize);
    window.addEventListener('pointerdown', (e) => {
      st.px = e.clientX; st.py = e.clientY; st.pActive = true;
      st.pulses.push({ x: e.clientX, y: e.clientY, t: performance.now(), r: Math.max(st.vw, st.vh) * 0.36 });
      for (let i = 0; i < 6; i++) spawnSpark(e.clientX, e.clientY, true);
    });
    window.addEventListener('pointermove', (e) => {
      st.px = e.clientX; st.py = e.clientY; st.pActive = true;
      if (Math.hypot(e.clientX - st.lx, e.clientY - st.ly) > 18) {
        st.lx = e.clientX; st.ly = e.clientY;
        spawnSpark(e.clientX, e.clientY, false);
      }
    });
    window.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') st.pActive = false; });
    window.addEventListener('pointercancel', () => { st.pActive = false; });
    document.addEventListener('mouseleave', () => { st.pActive = false; });

    resize();
    requestAnimationFrame(frame);
  })();
  </script>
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


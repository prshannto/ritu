# I Love You Ritu — Private Animated ASCII Portrait

A glowing, interactive, mobile-responsive **Animated ASCII Portrait** website protected by server-side **Auth.js + Google OAuth** with background silent authentication, zero login UI, and a 30-day HTTP-only encrypted session.

## Security Model

- All private files (`index.html`, `styles.css`, `app.js`, `notes.js`, and `private/images/*`) live inside `private/` — outside Vercel's `public/` directory (`outputDirectory: "public"`).
- Every page and asset request routes through `/api/serve`, which validates the HTTP-only Auth.js JWT cookie locally with `AUTH_SECRET` and enforces `email_verified === true` and membership in `ALLOWED_EMAIL`.
- On unauthenticated visits to `/`:
  1. The server initiates Google OAuth silently (`prompt=none`) via Auth.js without displaying any login screen or button.
  2. If Google requires user interaction (e.g., first-time consent or multiple signed-in Google accounts), the callback falls back once to Google's account/consent flow (`prompt=select_account`) without rendering any custom login page.
  3. If authentication fails or the verified Google email does not match `ALLOWED_EMAIL`, a minimal `access denied` (`403`) page is returned with zero private website content.

## Setup (Vercel + Google OAuth)

1. In **Google Cloud Console → APIs & Services → Credentials**, create an **OAuth 2.0 Web Application** client and add Authorized Redirect URIs:
   - `https://<your-vercel-domain>/api/auth/callback/google`
   - `http://localhost:4173/api/auth/callback/google` *(for local testing)*
2. In **Vercel Project Settings → Environment Variables**, configure:
   - `AUTH_SECRET` — generate with `openssl rand -base64 32`
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `ALLOWED_EMAIL` — comma-separated list of verified Google emails allowed to view the site (e.g. `her@gmail.com,you@gmail.com`)
3. Deploy to Vercel.

## Adding Photos & Editing Notes

- Add photos into `private/images/` — Vercel runs `node sync-images.mjs` automatically during build.
- Edit love notes in `private/notes.js`.

## Local Preview

Update `.env` with your Google OAuth credentials and `ALLOWED_EMAIL`, then run:

```bash
./start.sh
```

# Flashlink Studio — Vercel deployment package

This package deploys the static frontend to Vercel and the Python + FFmpeg media engine separately to a Docker-capable host (Render is used in this guide).

## Why the backend is separate

Vercel is suitable for the static HTML/CSS/JS frontend. The current media engine accepts large uploads, runs FFmpeg, and streams converted output; it should run as a persistent container service rather than as a Vercel Function. Vercel Functions have request-body and execution-duration limits. The browser, not the cloud server, writes the finished response to the user's selected USB folder.

## A. Deploy frontend to Vercel

1. Create a GitHub repository and upload the contents of this package.
2. In Vercel, choose **Add New → Project**, then import that repository.
3. Set **Framework Preset: Other**.
4. Leave **Build Command** and **Install Command** empty.
5. Set **Output Directory** to `public`.
6. Deploy. Vercel will provide a URL such as `https://your-project.vercel.app`.

The frontend will load, but conversion stays disabled until the media engine URL is configured in step C.

## B. Configure Firebase Google sign-in (required for hosted processing)

1. Create/select a Firebase project and add a Web App.
2. Enable **Authentication → Sign-in method → Google**.
3. Create a Firestore database and deploy `firestore.rules` from the project root (if using cloud history).
4. Add your Vercel domain under **Authentication → Settings → Authorized domains**.
5. Copy the Firebase Web App config into `public/firebase-config.js` (this web config is public; never put a service-account key there).
6. In Firebase Project Settings → Service accounts, generate a private key JSON. Keep it private; do not commit it to Git.

## C. Deploy backend to Render (Docker Web Service)

1. In Render, create **New → Web Service** and connect the same GitHub repository.
2. Set **Root Directory** to `backend`.
3. Choose the Docker runtime / use the included `backend/Dockerfile`.
4. Add these environment variables:

   - `FLASHLINK_REQUIRE_AUTH` = `true`
   - `FLASHLINK_ALLOWED_ORIGINS` = `https://your-project.vercel.app` (add your custom domain too, comma-separated)
   - `FLASHLINK_ALLOWED_EMAILS` = `your-google-email@gmail.com` (comma-separated allowlist; use your own Google account)
   - `FIREBASE_SERVICE_ACCOUNT_JSON` = the complete Firebase service-account JSON as a secret value
   - `FLASHLINK_MAX_INPUT_BYTES` = `104857600` (100 MiB initial limit)
   - `FLASHLINK_PROCESS_TIMEOUT` = `180`

5. Deploy and wait for the service URL, e.g. `https://flashlink-media-engine.onrender.com`.
6. Open `https://YOUR-API-URL/api/health`. Confirm `ok: true` and `ffmpeg_available: true`.

## D. Connect Vercel frontend to backend

Edit `public/api-config.js` and set the production API URL:

```js
window.FLASHLINK_API_BASE = 'https://YOUR-API-URL';
```

Keep the local development branch if you still want to run the app on localhost. Commit and push the change; Vercel will redeploy automatically.

## E. Test end-to-end

1. Open the Vercel URL in current Chrome or Edge (HTTPS is required for the File System Access API).
2. Sign in with the Google account on the allowlist.
3. Connect the USB folder and run **Test Write**.
4. Choose a media file you own / are authorized to process.
5. Select MP3 or MP4 and click **Process**.
6. Confirm the browser writes the response directly to the selected USB folder.

## Security and operating notes

- The hosted API requires a Firebase ID token and can be restricted to explicit Google email addresses. Keep `FLASHLINK_ALLOWED_EMAILS` set for a personal deployment.
- CORS is not authentication; Firebase token verification is enabled separately on processing endpoints.
- Never commit `FIREBASE_SERVICE_ACCOUNT_JSON`, private keys, or `.env` files.
- This is a personal-use starting deployment, not yet a multi-user production service. Add per-user rate limits, quotas, observability, and stronger egress controls before opening it to the public.
- Render free web services may sleep when idle; the first request can take longer while the service wakes. Use an always-on plan for reliable media processing.
- Temporary source/output files are stored on the backend container during conversion and cleaned after response completion. The final file is written by the browser to the USB folder.
- YouTube links are preview/metadata only. This app does not extract or download arbitrary YouTube streams. Use files you own or direct download sources that explicitly permit downloading.

## Local development

- Run `backend/server.py` locally with the root `requirements.txt` if needed, or use the original v0.3 project package for the Windows start scripts.
- `public/api-config.js` uses `http://127.0.0.1:8000` automatically on localhost.

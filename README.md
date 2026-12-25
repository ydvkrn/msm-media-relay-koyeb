# S.A.G.E Media & API Relay v2.2 (Koyeb / Render Edition)

Standalone zero-dependency Node.js relay built to replace Vercel Serverless (avoids Vercel's 10 GB Fast Origin Transfer pause).

## Deploy on Koyeb (Dashboard Only — 2 Minutes)
1. Upload all files from this ZIP to a GitHub repo (e.g. `msm-media-relay-koyeb`).
2. In **Koyeb Dashboard -> Create Service -> Web Service -> GitHub**, select the repo.
3. Settings:
   - **Instance:** Free (Eco)
   - **Region:** Pick the closest region available (Singapore if available, else Frankfurt)
   - **Builder:** Dockerfile (auto-detected) or Buildpack (`npm start`)
   - **Port:** `8000`
   - **Health Check Path:** `/health`
4. **Environment Variables:**
   - `RELAY_SECRET` = *(exact same value as `RELAY_SECRET` in MSM Study & `MSM_RELAY_KEY` in GitHub Actions)*
5. Click **Deploy** and test `https://<your-app>.koyeb.app/health` -> should return `"ok": true, "secretConfigured": true`.
6. Update your new Koyeb URL (no trailing `/`) in:
   - GitHub Repo (`SAGE-Cloud`) -> **Settings -> Secrets -> Actions -> `PROXY_BASE`**
   - MSM Study Admin Panel -> **Own Private Media Proxy** (and **Primary Relay Origin** if needed)

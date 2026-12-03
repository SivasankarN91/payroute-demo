# Deploy the live demo for free (Render)

The whole platform (landing page, console, every brand's CRM and client portal, orchestrator API, three mock PSPs) runs as **one free web
service** using `services/src/hosted.ts`. Everything is at one URL:

| Path | What |
|---|---|
| `/` | Landing page with a guided tour and a "break a PSP" failure lab |
| `/console/` | Orchestration Console (platform team) |
| `/crm/<brand>/` · `/portal/<brand>/` | A brand's CRM and its customers' cashier, e.g. `/crm/acme-trading/` |
| `/api/...` | Orchestrator API (use it from Postman: set `baseUrl` to `https://<your-app>.onrender.com/api`) |
| `/psp/alphapay/...` etc. | The mock PSPs (including `/_sim/mode`) |

## 1. Put the code on GitHub

Create an **empty public** repository called `payroute-demo` on github.com (no README, no .gitignore), then:

```powershell
cd "C:\Users\Gayathri Bowshya\Downloads\Siva\Naukri Update\payroute-demo"
git init
git add .
git commit -m "PayRoute: payment orchestration platform with console, client portal, back office and test suite"
git branch -M main
git remote add origin https://github.com/SivasankarN91/payroute-demo.git
git push -u origin main
```

## 2. Create the service on Render

1. Sign up at https://render.com with **"Sign in with GitHub"**. The free tier needs no credit card.
2. **New + → Blueprint** → pick the `payroute-demo` repository. Render reads `render.yaml`.
3. When it asks for `GITHUB_REPO_URL`, paste `https://github.com/SivasankarN91/payroute-demo`. It is shown on the landing page.
4. Click **Apply**. The first build takes about 3 to 5 minutes.
5. Open `https://payroute-demo.onrender.com` (Render adds a suffix if the name is taken; the URL is on the service page).
   `/health` should answer `{"status":"UP"}`.

Every `git push` to `main` redeploys automatically.

## 3. Things to know about the free tier

- **Sleeps after ~15 minutes without visitors.** The next visit wakes it in roughly 30 to 60 seconds; the landing page says so.
- **Data resets on every wake/redeploy**, and fresh sample transactions are created automatically. For a public demo that's a feature: it's always clean.
- 750 free instance hours per month covers one always-on service.
- Optional, to avoid the wake-up delay while you are job hunting: a free uptime monitor (e.g. UptimeRobot) that requests `/health` every 10 minutes. Check Render's current free-tier terms first.
- Optional, to keep data across restarts: create a free Postgres (e.g. Neon) and set `DATABASE_URL` on the Render service.

## 4. Public-demo safety (already on)

`hosted.ts` sets `PUBLIC_DEMO=true`, which means:

- Brand callback URLs, PSP base URLs and sandbox lookups may only point at the demo's own server (no SSRF to other hosts).
- Visitors can create at most 25 brands and 20 PSP accounts until the next restart.
- All keys, tokens and secrets are fake demo values. The admin token is intentionally public.

## Alternatives

Any host that runs a Node 20+ web service works with the same two commands:
`npm ci && npm run build` (build, in `services/`) and `node dist/hosted.js` (start; it listens on `$PORT`).
Set `PUBLIC_URL=https://<your-host>` when the platform doesn't provide `RENDER_EXTERNAL_URL`.

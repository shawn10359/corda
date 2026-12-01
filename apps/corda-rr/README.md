# Corda UI

Frontend implementation of the Corda Protocol investor UI. Built with React Router v7 (framework mode), TypeScript, Tailwind CSS, and shadcn/ui. Deployed on Vercel.

## Quick start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Runs the Vite dev server and `tailwindcss --watch` in parallel via `concurrently`. JS hot-reloads; CSS rebuilds on save and the browser picks it up on next refresh. |
| `npm run dev:vite` | Vite dev server only (skip if you don't need CSS rebuilds). |
| `npm run dev:css` | Tailwind CLI watch mode only. |
| `npm run build` | Production build: `build:css` then `react-router build`. Emits `build/client/`, `build/server/`, and `.vercel/output/`. |
| `npm run build:css` | One-shot Tailwind build to `public/styles.css` (minified). |
| `npm run start` | Run production build locally. |
| `npm run lint` | ESLint. |
| `npm run typecheck` | `react-router typegen` then `tsc --noEmit`. |
| `npm run test` | Vitest (includes the IDL contract test). |

## Stack

- **React Router v7** — framework mode (Vite, SSR, loaders/actions, resource routes)
- **`@vercel/react-router`** — Vercel preset, emits `.vercel/output/`
- **TypeScript** — strict mode
- **Tailwind CSS** — built via Tailwind CLI to `/public/styles.css` (linked statically from `app/root.tsx`)
- **shadcn/ui pattern** — CVA + `cn()` + Radix primitives
- **Lucide React** — icons
- **Sentry** — `@sentry/react-router`, no-op when `PUBLIC_SENTRY_DSN` is unset

## Project structure

```
corda-ui/
├── app/                            React Router boundary files
│   ├── root.tsx                    Root layout, fonts, providers, ErrorBoundary
│   ├── routes.ts                   Explicit route table
│   ├── entry.client.tsx            Client hydration + Sentry init
│   ├── entry.server.tsx            SSR pipeable stream + Sentry init
│   ├── styles/globals.css          Tailwind directives + @font-face for Delight
│   ├── lib/cookie-headers.ts       Set-Cookie / Cookie parsers
│   └── routes/
│       ├── _index.tsx              "/" → redirect to /vault
│       ├── vault.tsx, portfolio.tsx, maintenance.tsx
│       ├── api.session.ts, api.auth.*.ts, api.kyc.*.ts   Resource routes
│       └── $.tsx                   404 splat
├── src/
│   ├── components/                 ui/, layout/, vault/, portfolio/, providers/
│   └── lib/                        format, theme, types, mock-data, scenarios,
│                                   session, session-cookies (framework-agnostic)
├── public/
│   ├── fonts/                      Delight font files
│   └── styles.css                  Tailwind build output (gitignored)
├── tailwind.config.ts              Design tokens as Tailwind theme
├── react-router.config.ts          RR config + Vercel preset
├── vite.config.ts                  Vite + RR plugin + envPrefix
├── CONVENTIONS.md                  Project conventions and rules
├── HANDOFF.md                      Integration guide for the dev team
└── INTEGRATION.md                  Mock replacement guide
```

## Design tokens

All design tokens live in `tailwind.config.ts` as theme extensions. To change the brand color, typography, or spacing system, edit this one file.

## Fonts

- **Delight** — primary display font. Variable font loaded from `public/fonts/delight-vf.ttf` via `@font-face` in `app/styles/globals.css`. Drop the file in before running dev.
- **JetBrains Mono** — data and addresses. Loaded from Google Fonts via a `<link>` in `app/root.tsx`.

## Environment variables

Copy `.env.example` to `.env.local` and fill in. Vite reads `.env.local` automatically.

| Variable | Scope | Purpose |
|---|---|---|
| `SESSION_SECRET` | server | HMAC-SHA256 key for signed cookies (≥16 chars). Required. |
| `PUBLIC_SENTRY_DSN` | client + server | Sentry DSN for error reporting. Empty = Sentry no-op. |
| `PUBLIC_COOKIEBOT_CBID` | client + server | Cookiebot domain group ID. Empty = no consent banner, optional cookies declined. |
| `PUBLIC_POSTHOG_KEY` | client + server | PostHog project key for funnel analytics. Empty = analytics no-op. |
| `POSTHOG_HOST` | server | PostHog ingestion host behind `/ingest`. Empty = `https://eu.i.posthog.com`. |

`PUBLIC_*` vars are exposed to the client bundle via Vite's `envPrefix` and read with `import.meta.env.PUBLIC_X`. Server-only secrets stay unprefixed and are read with `process.env.X` inside loaders/actions. Never put a secret behind a `PUBLIC_` prefix — assume it ships to the browser.

Values that vary per environment — RPC endpoint, program IDs, vault id, Sentry DSN — are **not** baked into the bundle. The server injects them into `window.ENV` at request time and the browser reads them through `runtimeEnv()` (`src/lib/runtime-env.ts`), so one image serves every environment. `import.meta.env.PUBLIC_X` remains only as the local `npm run dev` fallback. The image takes no `PUBLIC_*` build args at all.

## Mock data

All blockchain/API interactions are mocked. Find every integration point:

```bash
grep -rn "TODO: Replace" app/ src/
```

See `INTEGRATION.md` for the replacement guide.

## Deployment

Configured for Vercel via `@vercel/react-router`. `npm run build` chains `build:css` → `react-router build` and produces `.vercel/output/` alongside `build/client/` and `build/server/`. Push to GitHub → Import into Vercel → Deploy. Set `SESSION_SECRET` and any `PUBLIC_*` flags in the Vercel project's environment variables.

CI also publishes primary-branch Docker images to:

```text
protocol-deployment-devnet.software.r3.com/corda-rr:<BUILD_VERSION>
```

The image is environment-agnostic — the build takes **no** `PUBLIC_*` args, so one
image serves devnet, mainnet, and any number of deployments. Everything client-visible
is supplied at deploy time: the RPC endpoint, program IDs, vault id and Sentry DSN are
set as Helm `config.*` values and
reach the browser through `window.ENV` (see `src/lib/runtime-env.ts`); the Privy app id
is fetched from investor-backend `/v1/config`. The only baked inputs are build-mode
flags (`DOCKER_BUILD`, `NODE_ENV`), never environment config.

## Browser support

Modern evergreen browsers: Chrome, Firefox, Safari, Edge (last 2 versions).

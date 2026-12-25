# cybernetics-log

An [eve](https://github.com/vercel/eve) app that serves a **multi-topic X-discourse explorer** alongside the deployment-rendered **AI Consciousness** corpus (577 English posts from 490 authors, 24 Sep – 20 Oct 2026; see [Corpus](#corpus)).

- **Public read-only pages** — anyone can read the topic index (`/`), dedicated topic pages (`/topics/ai-consciousness`, `/topics/jepa`, `/topics/:slug`), AI Consciousness round archives (`/rounds/:n`, `/topics/ai-consciousness/rounds/:n`), and methods (`/about`).
- **Sign-in gated updates** — `/auth` authenticates visitors. Shared-store writes (creating topics, exploring, inserting posts, recategorizing) require Owner Mode or an allow-listed editor. `ai-consciousness` is immutable except in Owner Mode.
- **Offline corpus integrity preserved** — the GitHub deployment renderer still never classifies or alters `data/discourse.json`; on-demand X exploration runs only when explicitly triggered by a signed-in user and stores dynamic topic data separately.

## Multi-topic Explorer, Sign-In & Live X Workflow

### Routes

| Route | Access | Purpose |
| --- | --- | --- |
| `GET /` | Public | Multi-topic index & navigation landing page (plus legacy `#roundN` / `#methods` hash redirects) |
| `GET /topics/ai-consciousness` | Public | Existing AI Consciousness corpus (latest round, earlier rounds index) + optional live X updates |
| `GET /topics/jepa` | Public | Seeded **JEPA** topic framed around 360°/physical vision builds, the beyond-vision gap, comparisons to autoregressive & diffusion transformers, and what people on X actually think |
| `GET /topics/:slug` | Public | Dedicated page for any newly added topic |
| `GET /rounds/:n`, `GET /about` | Public | Preserved AI Consciousness per-round archive pages and methods/caveats |
| `GET /auth` (`/signin`, `/auth/advanced`), `GET /api/auth/session` | Public | Sign-in UI (Vercel OAuth on `/auth`, API key & Owner forms on `/auth/advanced`) and redacted session status JSON (never exposes tokens/keys) |
| `POST /topics` (`POST /api/topics`) | Owner or allow-listed editor | Create a new structured topic page |
| `POST /topics/:slug/explore` (`POST /api/topics/:slug/explore`) | Owner or allow-listed editor | Live X exploration via `xai.tools.xSearch()` + LLM categorization (existing or emergent categories). `ai-consciousness` is Owner-only. |
| `POST /topics/:slug/posts` (`POST /api/topics/:slug/posts`) | Owner or allow-listed editor | Insert a specific X post URL or status ID with optional note & category hint. `ai-consciousness` is Owner-only. |
| `POST /topics/:slug/recategorize` (`POST /api/topics/:slug/recategorize`) | Owner or allow-listed editor | Re-run LLM categorization & synthesis across all posts in a topic. `ai-consciousness` is Owner-only. |

### Sign-in & Vercel AI Gateway Credentials

Sessions are stored in an **AES-256-GCM encrypted `HttpOnly; SameSite=Lax` cookie** (`clog_session`, `Secure` on HTTPS), derived via HKDF-SHA256 from `SESSION_SECRET`. Credentials are never placed in `localStorage`, never exposed to client JavaScript, and never logged.

Three sign-in modes are supported out of the box:

1. **Sign in with Vercel (OAuth 2.0 + OIDC + PKCE `S256`)** — implemented at `/auth/vercel/start` → `https://vercel.com/oauth/authorize` → `/auth/vercel/callback` (with token refresh via `offline_access`). To enable it, create a **Vercel App** in Vercel Dashboard → Settings → Apps → Sign in with Vercel, register `<origin>/auth/vercel/callback` as a callback URL, and set its client ID & secret via `VERCEL_OAUTH_CLIENT_ID` / `VERCEL_OAUTH_CLIENT_SECRET` (or Vercel's standard `VERCEL_APP_CLIENT_ID` / `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID` + `VERCEL_APP_CLIENT_SECRET`). Configure `VERCEL_OAUTH_SCOPES` when `AI Gateway | Use` beta access is enabled on your Vercel App.
2. **Bring Your Own `AI_GATEWAY_API_KEY`** — lets a visitor supply their own Vercel AI Gateway key (`POST /auth/api-key`). The key is verified against Vercel AI Gateway (`GET /v1/credits`) before a session is issued, then sealed inside the encrypted `HttpOnly` session cookie. Authentication does not grant shared-store write access.
3. **Owner Mode** — enabled via `OWNER_PASSCODE` (timing-safe verified). Passcode-less local Owner Mode is allowed only in non-production local `eve dev` (`EVE_DEV=1`) and is impossible when `VERCEL=1` or `NODE_ENV=production`. Owner sessions fall back to the deployment's own `VERCEL_OIDC_TOKEN` or `AI_GATEWAY_API_KEY`.

Write authorization is separate from sign-in. `ALLOWED_EDITOR_EMAILS` and `ALLOWED_VERCEL_USER_IDS` grant shared-store edits to selected Vercel OAuth users. Mutating requests must present a matching `Origin` or `Referer` and a CSRF token (`_csrf` form field or `x-csrf-token` header), including JSON APIs.

### Live X Search & Categorization

- Uses AI SDK (`ai` + `@ai-sdk/xai` + `@ai-sdk/gateway`) with `xai.tools.xSearch()` routed through Vercel AI Gateway.
- Default model: `spacexai/grok-4.7`, with selector support for `spacexai/grok-4.20-multi-agent` (deep sweep) and `spacexai/grok-4.3` (fast).
- Handles xAI's provider-executed search response shape cleanly (`providerExecuted: true`, `toolResults: []`, citations extracted from `sources` and reconciled with `text`).
- Categorization uses structured output (`Output.object`) to place posts into existing categories **or** spin out new categories when a distinct theme emerges, focusing explicitly on *what people on X actually think* (stances, concrete builds, skepticism, hype vs. reality).
- Persistence uses committed topic seeds (`data/topics/ai-consciousness.json`, `data/topics/jepa.json`) overlaid with **Vercel Blob** (`${PAGE_BLOB_PREFIX}/topics/*.json`) on Vercel or local JSON files (`.eve/topics/*.json`) in local development.

## How a deployment triggers the AI Consciousness renderer

```
box: scripts/sync-data.sh ──git push main──▶ GitHub ──▶ Vercel Git integration builds + deploys (Production)
                                                         │
                     GitHub deployment "Production" ◀────┘  (Vercel creates it and reports state=success)
                                │
      repo webhook (deployment_status, HMAC-signed) ──POST /github/deployments──▶ eve custom channel
                                │  verify X-Hub-Signature-256, require state=success,
                                │  environment ∈ {Production, page-render}, repo = jessearmand/cybernetics-log
                                ▼
          from("deployment-<id>").send(prompt, auth = github-deployment service principal)   (one session per deployment)
                                ▼
          agent (deepseek/deepseek-v4.1-flash via AI Gateway):
            load_discourse_data → data/discourse.json + data/render-instruction.md at the deployment's commit
            publish_page        → deterministic HTML + agent copy → Vercel Blob (latest + archived per commit)
                                ▼
          GET /              latest round + short index of earlier rounds
          GET /rounds/:n     one log page per analysis round (newest → oldest)
          GET /about         methods, rounds 1–4 overview, caveats
```

Why this shape (eve-native):

- eve's built-in [GitHub channel](https://eve.dev/docs/channels/github) handles comment invocations and `issues` / `pull_request` / `check_*` / `workflow_run` hooks, which are all anchored to an issue or PR thread. It has no `deployment_status` hook. A [custom channel](https://eve.dev/docs/channels/custom) (`defineChannel` + `POST`) is eve's documented way to accept any other signed webhook and start a session, so `agent/channels/github-deployment.ts` does exactly that.
- A plain repository webhook is enough. Vercel already creates a GitHub deployment for every push and marks it `success` when it goes live, so no GitHub Actions workflow or extra token is needed. GitHub signs every delivery with the webhook secret, and the channel rejects unsigned or mis-signed requests.
- [Schedules](https://eve.dev/docs/schedules) would add a non-deployment trigger, so the agent has none.
- The default `/eve/v1` session API (TUI, `useEveAgent`, curl) is disabled in `agent/channels/eve.ts`. Its routes return 404.
- The data is read from `raw.githubusercontent.com/<repo>/<deployment sha>/data/…`, so a render always uses the commit that triggered it, even if the webhook reaches a different build. The repo is public. If that read fails, the agent falls back to the copy bundled in the build and the page footer shows a warning.
- The tools refuse to run unless the session was started by the verified deployment channel (or by `eve dev` locally).

### Instructions

- **Default:** `data/render-instruction.md` at the deployment's commit. Edit it, commit and push, and the next production deploy re-renders with it.
- **One-off, no data change:** `scripts/trigger-render.sh "Lead with the pair test; accent teal."` creates a GitHub deployment in the `page-render` environment with `payload.instruction` and marks it successful. That instruction takes precedence over the file.

Preview deployments (branches and PRs) are ignored.

## Layout

```
agent/
  agent.ts                      model deepseek/deepseek-v4.1-flash, defaultTools: false, cost/time limits
  instructions.md               renderer role and rules (never classify, numbers only from data)
  sandbox.ts                    in-process just-bash sandbox (never used; avoids provisioning a Vercel Sandbox)
  channels/eve.ts               disableRoute(): no chat/session API
  channels/github-deployment.ts POST /github/deployments: signed deployment_status → render session
  channels/home.ts              GET /, /about, /rounds/:n (and HEAD): serve the multi-page log
  tools/load_discourse_data.ts  data + instruction for the triggering commit (read-only)
  tools/publish_page.ts         render every page from data + agent copy, store in Blob; ends the turn
  lib/                          config, webhook, data, multi-page renderer, rounds catalog, anchors, Blob store
data/
  discourse.json                condensed findings (generated by scripts/build_discourse.py)
  jev_labels.csv                per-post Jev labels/probabilities (+ hand labels for the 40-post sample)
  authors.json                  per-author model shares and hand reading
  hand_labels.json              40 hand labels (the ground truth: R 45% / C 25% / S 30%)
  jev_report.md                 full Jev write-up
  posts_r5.jsonl, labels_r5.csv  round 5: 69 posts, d1-ultra, Decider and GPT-6 Luna (oa_*) labels side by side (+ dropped_r5.jsonl, questions_r5.json)
  hand_labels_r5.csv            17 hand labels on the posts where the two models disagreed
  hand_labels_r6.csv            9 hand labels on the new round 6 (four-way) disagreements
  tsao_followup.json            Doris Tsao's 18 Oct follow-up post (source for the quotes in the lead)
  labels_r6.csv                 round 6: four-way stance (with reporting) on the round-5 posts (+ questions_r6.json)
  model_agreement_r5_6.csv      pairwise agreement and Cohen's kappa between the three round 5/6 models, per question
  model_comparison_r5_6.csv     hand-label scores and four-way confusion per model (GPT-6 Luna marked not comparable)
  hand_label_candidates_r5_6.csv  posts where GPT-6 Luna disagreed with both other models (the selection for the next file)
  hand_labels_r5_6_openai.csv   6 hand labels on those posts (biased against GPT-6 Luna, as the first 26 are against the other two)
  round5_6.md                   rounds 5 and 6 write-up, checked against the CSVs by test/round5-6.test.ts
  labels_r7.csv                 round 7: joey-1, elephant-1, mammoth-1 and Decision-1 on the round 5/6 posts (+ run_r7.csv cost and latency)
  model_agreement_r7.csv        their agreement and Cohen's kappa with d1-ultra and Decider, per question and round
  model_comparison_r7.csv       hand-label scores for all seven models (marked not comparable: no labelled subset is random)
  posts_r7.csv                  round 7 X set: 79 on-topic posts (8–30 Oct) with Seeker labels (single-annotator reference, another bot)
  labels_r7_x.csv               all seven models' stance and use answers on those posts (+ questions_r7.json, run_r7_x.csv)
  model_vs_seeker_r7_x.csv      agreement with Seeker labels, kappa and confusion counts on the use question
  model_agreement_r7_x.csv      pairwise agreement between the seven models (+ distribution_r7_x.csv)
  applied_candidates_r7_x.csv   posts any model called applied, for a hand check
  gated_stance_r4b.md           gated stance-rule experiment (not used on the page) + gated_stance_r4b.csv, questions_r4b.json
  render-instruction.md         default render instruction
scripts/
  build_discourse.py            box → data/ (recomputes every derivable number from the label files)
  sync-data.sh                  build + check + commit + push (push to main ⇒ deploy ⇒ re-render)
  round7/                       round 7 runners and scorers (run on the box against AI Gateway)
  trigger-render.sh             manual re-render with an instruction (page-render deployment)
  sync-default-instruction.mjs  keeps the bundled default instruction in sync with the .md
test/                           node:test suites (webhook, renderer, data consistency)
.agents/skills/eve              eve agent skill (`npx skills add vercel/eve`)
```

## Corpus

The page footer links here instead of repeating these notes. They are generated into `data/discourse.json` (`corpus`) by `scripts/build_discourse.py`, and `test/render.test.ts` checks that this section matches them.

- **Totals:** 577 English posts from 490 authors, 24 Sep – 20 Oct 2026.
- **Source:** X API v2 full-archive search, read-only (nothing posted, liked, replied to or DMed).
- Five collection rounds: round 1 (268 posts, 24 Sep – 8 Oct), round 2 (64 posts, 8 – 9 Oct), round 3 (90 posts: the usage-policy debate, the Dawkins spotlight and new general posts to 10 Oct), round 4 (86 posts, 10 – 17 Oct: the Sacks / All-In fight, more policy and Dawkins posts, the Tsao preprint and general posts) and round 5 (69 posts: the Nature commentary of 19 – 20 Oct and posts on Anthropic's July workspace paper). Round 6 re-labelled the round-5 posts and added none. Clusters, the pair test and the confidence curve use round 1 only.
- Round 4 was labelled with a newer Jev version (jev-1.14.0) using the round-3 question wording; earlier rounds were not re-run. Rounds 5 and 6 were labelled with d1-ultra and Decider v1.2, not Jev; OpenAI's GPT-6 Luna Decisions was added later on the same posts and questions.
- One @grok reply slipped through and is excluded from author counts.
- Dropped before analysis: spam ~13, @grok replies ~15, news/news-bot ~40, retweets ~40, off-topic chatter ~100, duplicates 11.
- The Danmar_here thread root (2105059762240979283) has been deleted; replies and quotes remain.

The per-round files are under [`data/`](data/); the round write-ups are `data/jev_report.md`, `data/gated_stance_r4b.md` and `data/round5_6.md`.

## Regenerating the data from the box

The analysis lives on the box at `/workspace/consciousness`: the X collection, embeddinggemma-2 runs, Jev classification and hand labels. After re-running any of it:

```bash
cd /workspace/cybernetics-log
scripts/sync-data.sh                 # build data/, typecheck + tests, commit, push to the current branch
# or step by step:
npm run data:build                   # python3 scripts/build_discourse.py [/workspace/consciousness]
npm run check                        # tsc + node --test
git add data && git commit -m "data: …" && git push
```

`build_discourse.py` copies `jev_labels.csv`, `authors.json`, `hand_labels.json` and `jev_report.md`, and rebuilds `discourse.json`. It recomputes stance counts, accuracy, confusion matrices, confidence curves, per-cluster Jev mix and the key-account Jev labels from the label files. Facts that exist only in the prose reports are curated constants in the script: embedding-variant accuracy, the held-out two-question score, cluster themes and account blurbs. It uses the standard library only and never touches secrets.

Pushing to `main` deploys to production. When that deployment succeeds, the agent re-renders.

## Local development

Requires Node 24.

```bash
npm install
npm run check                     # typecheck + tests
npm run build                     # eve build
AI_GATEWAY_API_KEY=… GITHUB_DEPLOYMENT_WEBHOOK_SECRET=dev npx eve dev --no-ui
# simulate a signed webhook:
body='{"deployment_status":{"id":1,"state":"success","environment":"Production"},"deployment":{"id":1,"sha":"<40-hex sha on GitHub>","ref":"main","payload":{}},"repository":{"full_name":"jessearmand/cybernetics-log"}}'
sig="sha256=$(printf '%s' "$body" | openssl dgst -sha256 -hmac dev | sed 's/^.*= //')"
curl -X POST localhost:2000/github/deployments -H 'x-github-event: deployment_status' -H "x-hub-signature-256: $sig" -d "$body"
open http://localhost:2000/
```

Without Blob credentials, renders go to `.eve/rendered/`.

## Configuration

| Variable | Where | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | Vercel (Production), **secret** | At least 16 chars (recommended: `openssl rand -hex 32`). Derives the AES-256-GCM key for encrypted `HttpOnly` session cookies and CSRF tokens. Required in production for sign-in; local dev generates an ephemeral key if unset. |
| `VERCEL_OAUTH_CLIENT_ID` / `VERCEL_OAUTH_CLIENT_SECRET` | Vercel (Production), optional **secret** | Enables **Sign in with Vercel** (OAuth 2.0 + OIDC + PKCE) on `/auth`. Also accepts `VERCEL_APP_CLIENT_ID` / `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID` + `VERCEL_APP_CLIENT_SECRET` (or `VERCEL_CLIENT_ID` / `VERCEL_CLIENT_SECRET`). Register `<origin>/auth/vercel/callback` in your Vercel App. |
| `VERCEL_OAUTH_SCOPES` | optional | OAuth scopes requested by Sign in with Vercel (default `openid email profile offline_access`; add the `AI Gateway | Use` scope when beta access is granted). |
| `VERCEL_OAUTH_REDIRECT_URI` | optional | Explicit callback URL override (defaults to `<origin>/auth/vercel/callback`). |
| `OWNER_PASSCODE` | Vercel (Production), optional **secret** | Enables Owner Mode sign-in on `/auth`, allowing authenticated owner sessions to fall back to the deployment's `VERCEL_OIDC_TOKEN` / `AI_GATEWAY_API_KEY`. |
| `ALLOWED_EDITOR_EMAILS` | optional | Comma- or space-separated Vercel OAuth emails with `email_verified: true` allowed to create topics and mutate seeded explorer topics such as `jepa`. Does not grant writes to `ai-consciousness`. |
| `ALLOWED_VERCEL_USER_IDS` | optional | Comma- or space-separated Vercel user ids (`usr_…` or `vercel:usr_…`) with the same editor rights as `ALLOWED_EDITOR_EMAILS`. |
| `PUBLIC_ORIGIN` | optional | Canonical public origin used for Origin/Referer checks (for example `https://cybernetics-log-jessearmand.vercel.app`). When unset, the request `Host` header is used; `x-forwarded-host` is ignored. |
| `ALLOW_DEPLOYMENT_GATEWAY_FALLBACK` | optional | Set to `1` only if you want non-owner signed-in sessions (e.g. OAuth users before `AI Gateway | Use` scope is granted) to fall back to the deployment's own AI Gateway auth. |
| `CATEGORIZATION_MODEL` | optional | Override model used for structured categorization (`Output.object`); defaults to the selected X explorer model (`spacexai/grok-4.7`). |
| `TOPIC_STORE_DIR` | optional (local) | Override directory for local JSON topic persistence (default `.eve/topics/`). |
| `GITHUB_DEPLOYMENT_WEBHOOK_SECRET` | Vercel (Production), **secret** | Must equal the GitHub webhook secret. Without it the route returns 503. |
| `BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN` | Added by connecting a Blob store | Stores deployment-rendered pages and dynamic topic JSON (`${PAGE_BLOB_PREFIX}/topics/*.json`). OIDC (`VERCEL_OIDC_TOKEN` + `BLOB_STORE_ID`) is used when available. |
| `PAGE_BLOB_ACCESS` | optional | `private` (default) or `public`; must match the Blob store's access mode. |
| `RENDER_ENVIRONMENTS` | optional | Default `Production,page-render`. |
| `GITHUB_REPOSITORY_ALLOWLIST` | optional | Default `jessearmand/cybernetics-log`. |
| AI Gateway auth | automatic / per-user | Per-user via Sign in with Vercel or BYO `AI_GATEWAY_API_KEY` (in encrypted `HttpOnly` cookie), or deployment Vercel OIDC / `AI_GATEWAY_API_KEY` in Owner Mode. No keys are committed. |

## Going live (one-time)

1. **Blob store:** in the Vercel project, Storage → create or connect a Blob store to `cybernetics-log` (Production). This adds `BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN`. If the store is public, also set `PAGE_BLOB_ACCESS=public`.
2. **Webhook secret:** generate a random secret (`openssl rand -hex 32`) and add it as the sensitive Production env var `GITHUB_DEPLOYMENT_WEBHOOK_SECRET`.
3. **Deployment Protection:** the project has Vercel Authentication on for all `*.vercel.app` URLs, so GitHub's webhook would get a 401. Pick one option:
   - enable *Protection Bypass for Automation* and append `?x-vercel-protection-bypass=<bypass secret>` to the webhook URL; or
   - add a custom domain (it isn't protected under the current mode); or
   - narrow protection to previews only.

   The same choice decides whether the page itself is public.
4. **GitHub webhook:** in Repo → Settings → Webhooks → Add webhook, set:
   - Payload URL: `https://cybernetics-log-jessearmand.vercel.app/github/deployments` (plus the bypass query if used)
   - Content type: `application/json`
   - Secret: the value from step 2
   - Events: *Let me select individual events* → **Deployment statuses** only

   GitHub's initial `ping` should return 200.
5. Merge to `main`. The production deploy's `deployment_status: success` starts the first render. Check it under Vercel → Agent Runs / Logs, then open `/`.

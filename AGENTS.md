# eve Agent App

This project uses the eve framework: an agent is a directory of files under `agent/`, and eve compiles and runs it.

For a content-only change to the root agent's identity, purpose, tone, or response guidelines, edit its existing authored instructions. Fresh projects use `agent/instructions.md`; a project may instead use `agent/instructions.ts` or files under `agent/instructions/`. You do not need to read the framework docs for a content-only instructions change. A fresh project already has its selected model in `agent/agent.ts`; preserve that file unless the user asks to change the model.

## Read the docs before writing code

```sh
ls node_modules/eve/docs
```

Start with `docs/README.md`: it maps each task to the page that covers it. Read that page before authoring tools, connections, channels, skills, subagents, schedules, or deployment. In a workspace or local package install, resolve the installed `eve` package location first. If the package docs are missing, use https://eve.dev/docs.

Use a bounded authoring loop:

1. Read the relevant page and inspect only files you will modify or need to imitate.
2. Stop discovery once the file location, imports, and definition shape are clear. Implement the smallest complete behavior the user requested.
3. Run one narrow verification. Expand investigation only when it fails or the request needs project-specific details.

Follow links or inspect public types only when the routed page leaves the task unanswered. Do not recursively glob `node_modules`, enumerate the entire docs tree, or read unrelated scaffold files when the direct path is known. Package-manager links can hide files from recursive glob tools even though direct reads work.

## Prefer an existing integration

When a task names an external product or service, search the registry before implementing its integration. For a generic capability, author a tool instead.

```sh
eve registry search <query> --json
eve registry view <item>
```

Prefer items whose `implementation` is `native`; use Chat SDK adapters when no native channel fits. `registry view` links the item's documentation.

Install without driving interactive prompts:

```sh
eve add <item> --non-interactive
```

Exit code 0 means setup completed, 1 failed, and 2 needs an answer or a prerequisite. On exit 2, run the `next.command` from the final NDJSON event. For a non-secret question, replace its `<JSON value>` answer placeholder with the answer you collected; string values need JSON quotes. Never pass a secret in `--answer`. See `docs/install-integrations.mdx` for setup prerequisites.

## Use eve for Vercel operations

Use eve to link and deploy Vercel projects:

```sh
eve link --non-interactive --project <name-or-id> [--team <team-id-or-slug>]
eve deploy --non-interactive --yes [--project <name-or-id>]
```

A setup may report `eve link` as a prerequisite; run it, then retry the continuation. When a completed setup event has `deploymentRequired: true`, run the `next` command it reports.

## Validate the change

Run the validation the task requests. When it does not establish the behavior you changed, run the narrowest relevant check.

## This project

This repository now serves two deliberate surfaces. Keep both invariants intact.

### AI Consciousness offline corpus and deployment renderer (unchanged)

- The signed GitHub `deployment_status` renderer (`agent/channels/github-deployment.ts`) still re-renders the original AI Consciousness log. The default eve HTTP channel stays disabled; do not re-enable it or add chat routes.
- The renderer agent never classifies. The original AI Consciousness corpus under `data/` (`data/discourse.json` and the related label/round files) is generated on the analysis box by `scripts/build_discourse.py`. Change those numbers there, not in agent or explorer code.
- Deployment renders must not rewrite `data/discourse.json` or the committed corpus figures.

### Interactive multi-topic X discourse explorer (owner-requested)

The shift to an interactive multi-topic explorer with authenticated on-demand LLM categorization is deliberate and was requested by the owner.

- Public read routes: `/` (topic index), `/topics/:slug` (including `/topics/ai-consciousness` and `/topics/jepa`), plus the preserved AI Consciousness archives (`/rounds/:n`, `/about`).
- Authenticated write routes: `POST /topics` (`POST /api/topics`), `POST /topics/:slug/explore`, `POST /topics/:slug/posts`, and `POST /topics/:slug/recategorize` (and the matching `/api/topics/...` JSON routes). Sign-in lives under `/auth`.
- Seeded explorer topics live in `data/topics/*.json` (`ai-consciousness`, `jepa`). Dynamic topic state is stored separately in Vercel Blob or `.eve/topics/` and must not overwrite the offline corpus files.
- On-demand LLM categorization (`agent/lib/x-explorer.ts`) runs only when an authorized editor explicitly triggers explore, insert, or recategorize. It may create or update dynamic topic categories and posts for explorer topics. It does not classify or mutate the original AI Consciousness offline corpus.
- Shared-store writes require Owner Mode or an allow-listed editor (`ALLOWED_EDITOR_EMAILS` / `ALLOWED_VERCEL_USER_IDS`). `ai-consciousness` is immutable for every non-owner session.
- Run `npm run check` (tsc + node:test) and `npm run build` before pushing.

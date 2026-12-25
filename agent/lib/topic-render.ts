import { createHash } from "node:crypto";

import { anchorRedirectScript } from "./anchors.ts";
import type { PublicSessionView } from "./auth.ts";
import type { Discourse } from "./data.ts";
import { esc } from "./render.ts";
import {
  DEFAULT_X_EXPLORER_MODEL,
  POST_STANCES,
  STANCE_META,
  stanceBreakdown,
  TOPIC_ACCENTS,
  X_EXPLORER_MODELS,
  type PostStance,
  type TopicAccent,
  type TopicCategory,
  type TopicPost,
  type TopicRecord,
} from "./topics.ts";

const ACCENT_HEX: Record<TopicAccent, [string, string]> = {
  indigo: ["#4f46e5", "#eef2ff"],
  teal: ["#0f766e", "#f0fdfa"],
  amber: ["#b45309", "#fffbeb"],
  rose: ["#be123c", "#fff1f2"],
  slate: ["#334155", "#f1f5f9"],
};

const REPO_URL = "https://github.com/jessearmand/cybernetics-log";

function prose(value: string): string {
  return esc(value)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function safeExternalUrl(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "https:") return null;
    if (!/(^|\.)x\.com$|(^|\.)twitter\.com$|(^|\.)github\.com$|\.vercel\.app$|(^|\.)vercel\.com$/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function extLink(url: unknown, label: string): string {
  const href = safeExternalUrl(url);
  return href ? `<a href="${esc(href)}" rel="noopener noreferrer" target="_blank">${label}</a>` : label;
}

/** Tiny progressive-enhancement script for form submission feedback (pinned by CSP hash). */
function formSubmitScriptSource(): string {
  return `(function(){document.addEventListener("submit",function(e){var f=e.target;if(!f||!f.hasAttribute("data-busy-label"))return;var b=f.querySelector('button[type="submit"]');if(!b)return;b.disabled=true;b.textContent=f.getAttribute("data-busy-label")||"Working…";});})();`;
}

export function formSubmitScript(): string {
  return `<script>${formSubmitScriptSource()}</script>`;
}

export function formSubmitScriptHash(): string {
  return `'sha256-${createHash("sha256").update(formSubmitScriptSource(), "utf8").digest("base64")}'`;
}

const TOPBAR_CSS = `
.topbar{border-bottom:1px solid var(--line);background:var(--card)}
.topbar-inner{max-width:960px;margin:0 auto;padding:10px 20px;display:flex;flex-wrap:nowrap;align-items:center;gap:12px;font-size:14px}
.brand{font-weight:700;color:var(--ink);text-decoration:none;letter-spacing:-.01em;flex-shrink:0;white-space:nowrap}
.brand:hover{text-decoration:none}
.topnav{flex:1 1 0;min-width:0;display:flex;flex-wrap:nowrap;align-items:center;gap:12px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:2px 12px;margin:0 -8px;-webkit-mask-image:linear-gradient(to right,transparent 0,#000 10px,#000 calc(100% - 10px),transparent 100%);mask-image:linear-gradient(to right,transparent 0,#000 10px,#000 calc(100% - 10px),transparent 100%)}
.topnav::-webkit-scrollbar{display:none}
.topnav a{color:var(--muted);text-decoration:none;font-weight:500;white-space:nowrap;flex-shrink:0;padding:4px 0 2px;border-bottom:2px solid transparent;line-height:1.25}
.topnav a:hover,.topnav a[aria-current="page"]{color:var(--ink);text-decoration:none}
.topnav a[aria-current="page"]{font-weight:700;border-bottom-color:var(--accent)}
.authbar{display:flex;align-items:center;gap:8px;margin-left:auto;font-size:13px;flex-shrink:0;white-space:nowrap}
.authbar .btn{padding:5px 12px;font-size:13px;line-height:1.2;border-radius:8px}
.authpill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--ink);text-decoration:none;font-weight:500;max-width:150px}
.authpill:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.authpill .dot{width:8px;height:8px;border-radius:50%;background:#16a34a;display:inline-block;flex-shrink:0}
.authpill .authname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (max-width:640px){.topbar-inner{padding:10px 14px;gap:10px}.authpill{max-width:96px}}
`.trim();

export const SHARED_CSS = `
:root{--bg:#fafaf9;--card:#ffffff;--ink:#18181b;--muted:#52525b;--line:#e4e4e7;--accent:#4f46e5;--accent-soft:#eef2ff}
@media (prefers-color-scheme:dark){:root{--bg:#0b0d12;--card:#141821;--ink:#f4f4f5;--muted:#a1a1aa;--line:#27272a;--accent-soft:#1e1b4b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:2px}
.wrap{max-width:960px;margin:0 auto;padding:0 20px;overflow-x:clip}
${TOPBAR_CSS}
.hero{background:linear-gradient(180deg,var(--accent-soft),transparent);padding:48px 0 32px;border-bottom:1px solid var(--line)}
.hero.compact{padding:28px 0 22px}
.kicker{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);font-weight:700;margin-bottom:8px}
h1{font-size:clamp(28px,4.4vw,42px);line-height:1.12;margin:0 0 12px;letter-spacing:-.02em}
.dek{font-size:18px;color:var(--muted);margin:0;max-width:760px}
.desc{font-size:15.5px;color:var(--ink);margin:14px 0 0;max-width:780px}
.stats{display:flex;flex-wrap:wrap;gap:8px 10px;margin-top:20px}
.stats span{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:4px 12px;font-size:13.5px}
section{padding:32px 0;border-bottom:1px solid var(--line)}
h2{font-size:23px;margin:0 0 10px;letter-spacing:-.01em}
h3{font-size:16.5px;margin:0 0 6px}
.fine{color:var(--muted);font-size:13.5px;max-width:820px;margin:6px 0}
.flash{margin:18px 0 0;padding:12px 16px;border-radius:10px;font-size:14.5px;border:1px solid var(--line);background:var(--card)}
.flash.ok{border-left:4px solid #16a34a}
.flash.err{border-left:4px solid #dc2626}
.topic-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:16px;margin-top:16px}
.topic-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--card-accent,var(--accent));border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;gap:10px}
.topic-card h3{font-size:20px;margin:0}
.topic-card h3 a{color:var(--ink);text-decoration:none}
.topic-card h3 a:hover{color:var(--card-accent,var(--accent));text-decoration:underline}
.topic-card .meta{display:flex;flex-wrap:wrap;gap:6px;font-size:12.5px;color:var(--muted)}
.topic-card .meta span{background:var(--bg);border:1px solid var(--line);border-radius:999px;padding:2px 9px}
.topic-card .sub{font-size:14.5px;color:var(--muted);margin:0}
.topic-card .cats{display:flex;flex-wrap:wrap;gap:5px;margin-top:2px}
.topic-card .cats span{font-size:12px;background:var(--accent-soft);color:var(--ink);border-radius:6px;padding:2px 8px}
.topic-card .actions{margin-top:auto;padding-top:8px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:14px;font-weight:600}
.takeaways{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;padding:0;list-style:none;margin:16px 0 0}
.takeaways li{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;padding:12px 14px;font-size:14.5px}
.angles{list-style:none;padding:0;margin:12px 0 0;display:grid;gap:10px}
.angles li{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;font-size:14.5px}
.angles li strong{color:var(--accent);margin-right:6px}
.legend{display:flex;gap:14px;font-size:13.5px;margin:8px 0 12px;flex-wrap:wrap}
.legend i{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:6px;vertical-align:-1px}
.bar{display:flex;height:28px;border-radius:7px;overflow:hidden;background:var(--line)}
.seg{display:flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:600;white-space:nowrap}
.minibar{display:flex;height:7px;border-radius:4px;overflow:hidden;margin:10px 0 14px;background:var(--line)}
.catnav{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.catnav a{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--ink);text-decoration:none;font-size:13px}
.catnav a:hover{border-color:var(--accent);color:var(--accent)}
.badge{display:inline-block;font-size:11.5px;font-weight:600;border-radius:999px;padding:1px 8px;border:1px solid var(--line);background:var(--bg);color:var(--muted)}
.badge.emerged{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
.posts-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-top:14px}
blockquote.post{margin:0;background:var(--card);border:1px solid var(--line);border-top:4px solid var(--post-color,var(--accent));border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}
blockquote.post .who{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:14px}
blockquote.post .role{font-size:12px;color:var(--muted)}
blockquote.post .quote{margin:0;font-size:14.5px;white-space:pre-line}
blockquote.post .reaction{margin:0;font-size:13.5px;color:var(--muted);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px}
blockquote.post .reaction b{color:var(--ink)}
blockquote.post .usernote{margin:0;font-size:13px;color:var(--accent);font-style:italic}
blockquote.post .src{margin-top:auto;font-size:12.5px;color:var(--muted);display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.chip{display:inline-block;font-size:11.5px;font-weight:600;border-radius:999px;padding:1px 8px;border:1px solid var(--line);background:var(--bg)}
.empty-box{background:var(--card);border:1px dashed var(--line);border-radius:12px;padding:16px 18px;font-size:14.5px;color:var(--muted);margin-top:12px}
.workbench{background:var(--accent-soft);border:1px solid var(--line);border-radius:16px;padding:24px;margin:28px 0}
.wb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-top:14px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px}
.panel h3{margin-bottom:6px}
.auth-panel{display:flex;flex-direction:column}
.auth-panel .panel-cta{margin:auto 0 0;padding-top:14px}
form.stack{display:flex;flex-direction:column;gap:10px;margin-top:10px}
label{display:flex;flex-direction:column;gap:4px;font-size:13.5px;font-weight:600;color:var(--ink)}
label span.hint{font-weight:400;font-size:12.5px;color:var(--muted)}
input[type="text"],input[type="password"],input[type="date"],select,textarea{font:14.5px/1.4 system-ui,-apple-system,sans-serif;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;width:100%}
textarea{min-height:76px;resize:vertical}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:600 14px/1.2 system-ui,-apple-system,sans-serif;padding:9px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;text-decoration:none}
button:hover,.btn:hover{opacity:.92}
button:disabled{opacity:.55;cursor:not-allowed}
button.secondary,.btn.secondary{background:var(--card);color:var(--ink);border-color:var(--line)}
button.secondary:hover,.btn.secondary:hover{border-color:var(--accent);color:var(--accent)}
button.inline-link{background:none;border:none;color:var(--muted);padding:0;font-size:13px;font-weight:500;text-decoration:underline}
details.fold{margin:14px 0;border:1px solid var(--line);border-radius:10px;background:var(--card)}
details.fold>summary{list-style:none;display:flex;align-items:center;gap:10px;min-height:46px;padding:10px 14px;font-size:14.5px;font-weight:600;cursor:pointer}
details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary::before{content:"";width:7px;height:7px;border-right:2px solid var(--accent);border-bottom:2px solid var(--accent);transform:rotate(-45deg);transition:transform .15s}
details.fold[open]>summary::before{transform:rotate(45deg)}
details.fold .fbody{padding:0 16px 14px}
table{border-collapse:collapse;width:100%;font-size:13.5px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
footer{padding:26px 0 56px;color:var(--muted);font-size:13px}
footer dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px}
footer dt{font-weight:600}
footer dd{margin:0;word-break:break-word}
code{font:13px ui-monospace,Menlo,monospace;background:var(--accent-soft);padding:0 4px;border-radius:4px}
@media (max-width:640px){footer dl{grid-template-columns:1fr;gap:2px}footer dd{margin-bottom:10px}}
`;

export function renderTopBar(opts: {
  readonly topics: readonly TopicRecord[];
  readonly currentPath: string;
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
}): string {
  const navLinks = [
    `<a href="/"${opts.currentPath === "/" ? ' aria-current="page"' : ""}>Topics</a>`,
    ...opts.topics.slice(0, 6).map((t) => {
      const href = `/topics/${t.slug}`;
      const active = opts.currentPath === href || opts.currentPath.startsWith(`${href}/`);
      return `<a href="${esc(href)}"${active ? ' aria-current="page"' : ""}>${esc(t.title)}</a>`;
    }),
    `<a href="/about"${opts.currentPath === "/about" ? ' aria-current="page"' : ""}>About</a>`,
  ].join("");

  const returnTo = encodeURIComponent(opts.currentPath);
  const authHtml = opts.session.authenticated
    ? `<a class="authpill" href="/auth?returnTo=${returnTo}"><span class="dot" aria-hidden="true"></span><span class="authname">${esc(opts.session.displayName ?? "Signed in")}</span></a>
       <form method="POST" action="/auth/logout" style="margin:0;display:inline">
         <input type="hidden" name="returnTo" value="${esc(opts.currentPath)}">
         ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
         <button type="submit" class="inline-link">Sign out</button>
       </form>`
    : `<a class="btn" href="/auth?returnTo=${returnTo}">Sign in</a>`;

  return `<div class="topbar"><div class="topbar-inner"><a class="brand" href="/">cybernetics-log</a><nav class="topnav" aria-label="Topics">${navLinks}</nav><div class="authbar">${authHtml}</div></div></div>`;
}

function renderFlash(flash?: { notice?: string; error?: string }): string {
  if (!flash) return "";
  const parts: string[] = [];
  if (flash.error) parts.push(`<div class="flash err" role="alert"><strong>Error:</strong> ${esc(flash.error)}</div>`);
  if (flash.notice) parts.push(`<div class="flash ok" role="status">${esc(flash.notice)}</div>`);
  return parts.join("");
}

function shell(opts: {
  readonly title: string;
  readonly description: string;
  readonly accent: TopicAccent;
  readonly topBar: string;
  readonly body: string;
  readonly scripts?: string;
}): string {
  const [accent, soft] = ACCENT_HEX[opts.accent] ?? ACCENT_HEX.indigo;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)} · cybernetics-log</title>
<meta name="description" content="${esc(opts.description)}">
<style>${SHARED_CSS}:root{--accent:${accent}}@media (prefers-color-scheme:light){:root{--accent-soft:${soft}}}</style></head>
<body>${opts.topBar}${opts.body}${opts.scripts ?? ""}</body></html>`;
}

function renderStanceBar(posts: readonly TopicPost[], mini = false): string {
  if (!posts.length) return "";
  const breakdown = stanceBreakdown(posts);
  const segs = POST_STANCES.filter((s) => breakdown[s].n > 0)
    .map((s) => {
      const m = STANCE_META[s];
      const b = breakdown[s];
      return `<span class="seg" style="width:${b.pct}%;background:${m.color}" title="${esc(m.label)}: ${b.n} (${b.pct}%)">${!mini && b.pct >= 11 ? `${b.pct.toFixed(0)}%` : ""}</span>`;
    })
    .join("");
  if (mini) {
    return `<div class="minibar" role="img" aria-label="Category stance distribution">${segs}</div>`;
  }
  const legend = POST_STANCES.filter((s) => breakdown[s].n > 0)
    .map((s) => {
      const m = STANCE_META[s];
      const b = breakdown[s];
      return `<span><i style="background:${m.color}"></i>${esc(m.label)}: <b>${b.n}</b> (${b.pct}%)</span>`;
    })
    .join("");
  return `<div class="legend">${legend}</div><div class="bar" role="img" aria-label="Stance breakdown across ${posts.length} X posts">${segs}</div>`;
}

function renderPostCard(post: TopicPost): string {
  const sm = STANCE_META[post.stance];
  return `<blockquote class="post" style="--post-color:${sm.color}">
  <div class="who">
    ${extLink(`https://x.com/${post.authorHandle}`, `<strong>@${esc(post.authorHandle)}</strong>`)}
    ${post.authorName ? `<span>${esc(post.authorName)}</span>` : ""}
    <span class="chip" style="color:${sm.color}">${esc(sm.label)}</span>
    ${post.authorRole ? `<span class="role">${esc(post.authorRole)}</span>` : ""}
  </div>
  <p class="quote">“${esc(post.excerpt)}”</p>
  <p class="reaction"><b>What they think:</b> ${esc(post.xReactionSummary)}</p>
  ${post.userNote ? `<p class="usernote">Note: ${esc(post.userNote)}</p>` : ""}
  <div class="src">
    ${extLink(post.url, "View on X ↗")}
    ${post.postedAt ? `<span>${esc(post.postedAt)}</span>` : ""}
    ${post.sourceModel ? `<span>via <code>${esc(post.sourceModel)}</code></span>` : ""}
  </div>
</blockquote>`;
}

function renderModelOptions(selected: string = DEFAULT_X_EXPLORER_MODEL): string {
  return X_EXPLORER_MODELS.map(
    (m) => `<option value="${esc(m.id)}"${m.id === selected ? " selected" : ""}>${esc(m.label)}</option>`,
  ).join("");
}

export function renderWorkbenchPanel(opts: {
  readonly topic: TopicRecord;
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
}): string {
  const slug = opts.topic.slug;
  const returnTo = encodeURIComponent(`/topics/${slug}#workbench`);

  if (!opts.session.authenticated) {
    return `<section id="workbench" class="workbench">
  <h2>On-demand X exploration &amp; updates</h2>
  <p class="fine">All topic pages are public to read. Sign in with Vercel or your own Vercel AI Gateway API key. Shared-store writes require Owner Mode or an allow-listed editor; AI Consciousness stays read-only except in Owner Mode.</p>
  <p style="margin-top:12px"><a class="btn" href="/auth?returnTo=${returnTo}">Sign in to update this topic</a></p>
</section>`;
  }

  const canMutate = slug === "ai-consciousness" ? opts.session.isOwner : opts.session.canWriteSharedStore;
  if (!canMutate) {
    const reason =
      slug === "ai-consciousness"
        ? "AI Consciousness is immutable for non-owner sessions. The committed offline corpus and this topic's live overlay stay read-only unless you sign in as Owner."
        : "You are signed in, but shared-store updates require Owner Mode or an allow-listed editor email / Vercel user id.";
    return `<section id="workbench" class="workbench">
  <h2>On-demand X exploration &amp; updates</h2>
  <p class="fine">${reason}</p>
</section>`;
  }

  const credBadge =
    opts.session.credentialSource === "vercel-oauth"
      ? "Sign in with Vercel OAuth"
      : opts.session.credentialSource === "user-api-key"
        ? "Your encrypted AI Gateway key"
        : opts.session.credentialSource === "deployment-fallback"
          ? "Owner · Deployment OIDC / Gateway key"
          : "No AI Gateway credential configured";

  const missingCredWarning = !opts.session.hasGatewayCredential
    ? `<div class="flash err">No AI Gateway credential is active for this session. <a href="/auth/advanced?returnTo=${returnTo}">Add an AI Gateway API key</a> or sign in as Owner with deployment Gateway credentials configured.</div>`
    : "";

  const categoryOptions = [
    `<option value="auto">Auto — LLM picks existing or creates new category</option>`,
    ...opts.topic.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`),
  ].join("");

  return `<section id="workbench" class="workbench">
  <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;justify-content:space-between">
    <h2 style="margin:0">On-demand X exploration &amp; updates</h2>
    <span class="badge">Credential: ${esc(credBadge)}</span>
  </div>
  <p class="fine">Runs live X Search via Vercel AI Gateway (<code>xai.tools.xSearch()</code>) and categorizes what people on X actually think into existing or newly emergent categories.</p>
  ${missingCredWarning}
  <div class="wb-grid">
    <div class="panel">
      <h3>1. Explore live X discourse</h3>
      <p class="fine">Sweeps X for practitioner reactions, real builds, skepticism, and debates, then categorizes and synthesizes findings.</p>
      <form class="stack" method="POST" action="/topics/${esc(slug)}/explore" data-busy-label="Searching X &amp; categorizing…">
        ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
        <label>
          Model / sweep mode
          <select name="model">${renderModelOptions(DEFAULT_X_EXPLORER_MODEL)}</select>
        </label>
        <label>
          Optional focus angle
          <input type="text" name="focusQuery" maxlength="400" placeholder="e.g. 360 scene understanding builds or V-JEPA vs DiT skepticism">
          <span class="hint">Leave blank to sweep across all framing questions for ${esc(opts.topic.title)}.</span>
        </label>
        <label>
          Optional start date (fromDate)
          <input type="date" name="fromDate">
        </label>
        <button type="submit"${!opts.session.hasGatewayCredential ? " disabled" : ""}>Run live X exploration</button>
      </form>
    </div>

    <div class="panel">
      <h3>2. Insert a specific X post</h3>
      <p class="fine">Paste an X post URL or status ID to fetch, analyze its stance, and place it into the right category.</p>
      <form class="stack" method="POST" action="/topics/${esc(slug)}/posts" data-busy-label="Fetching &amp; categorizing post…">
        ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
        <label>
          X post URL or status ID
          <input type="text" name="postUrl" required maxlength="300" placeholder="https://x.com/handle/status/1234567890">
        </label>
        <label>
          Category hint
          <select name="categoryHint">${categoryOptions}</select>
        </label>
        <label>
          Optional note
          <textarea name="userNote" maxlength="500" placeholder="Why this post is notable, or what argument it makes…"></textarea>
        </label>
        <label>
          Model
          <select name="model">${renderModelOptions(DEFAULT_X_EXPLORER_MODEL)}</select>
        </label>
        <button type="submit"${!opts.session.hasGatewayCredential ? " disabled" : ""}>Analyze &amp; insert post</button>
      </form>
    </div>

    ${
      opts.topic.posts.length > 0
        ? `<div class="panel">
      <h3>3. Recategorize &amp; re-synthesize</h3>
      <p class="fine">Re-runs the LLM categorization model across all ${opts.topic.posts.length} posts to tighten categories, spin out emergent themes, and refresh takeaways.</p>
      <form class="stack" method="POST" action="/topics/${esc(slug)}/recategorize" data-busy-label="Recategorizing posts…">
        ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
        <label>
          Model
          <select name="model">${renderModelOptions(DEFAULT_X_EXPLORER_MODEL)}</select>
        </label>
        <button type="submit" class="secondary"${!opts.session.hasGatewayCredential ? " disabled" : ""}>Recategorize ${opts.topic.posts.length} posts</button>
      </form>
    </div>`
        : ""
    }
  </div>
</section>`;
}

export function renderTopicIndexPage(opts: {
  readonly topics: readonly TopicRecord[];
  readonly discourse: Discourse;
  readonly roundsCount: number;
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
  readonly flash?: { notice?: string; error?: string };
}): string {
  const topBar = renderTopBar({
    topics: opts.topics,
    currentPath: "/",
    session: opts.session,
    csrfToken: opts.csrfToken,
  });

  const cards = opts.topics
    .map((topic) => {
      const [hex] = ACCENT_HEX[topic.accent] ?? ACCENT_HEX.indigo;
      const isCorpus = topic.kind === "corpus" && topic.slug === "ai-consciousness";
      const statsBadges = isCorpus
        ? [
            `<span><b>${opts.discourse.corpus.posts}</b> corpus posts</span>`,
            `<span><b>${opts.discourse.corpus.authors}</b> authors</span>`,
            `<span><b>${opts.roundsCount}</b> analysis rounds</span>`,
            topic.posts.length ? `<span>+${topic.posts.length} live X updates</span>` : "",
          ]
            .filter(Boolean)
            .join("")
        : [
            topic.posts.length
              ? `<span><b>${topic.posts.length}</b> X posts</span>`
              : `<span>Seeded · ready to populate on demand</span>`,
            `<span><b>${topic.categories.length}</b> categories</span>`,
            topic.runs.length ? `<span>${topic.runs.length} runs</span>` : "",
          ]
            .filter(Boolean)
            .join("");

      const catChips = topic.categories
        .slice(0, 4)
        .map((c) => `<span>${esc(c.name)}</span>`)
        .join("");

      const extraLinks = isCorpus
        ? `<a href="/rounds/${opts.roundsCount}" style="font-weight:500;color:var(--muted)">Latest round</a><a href="/about" style="font-weight:500;color:var(--muted)">Methods</a>`
        : "";

      return `<article class="topic-card" style="--card-accent:${hex}">
  <div class="meta">${statsBadges}</div>
  <h3><a href="/topics/${esc(topic.slug)}">${esc(topic.title)}</a></h3>
  <p class="sub">${esc(topic.subtitle)}</p>
  ${catChips ? `<div class="cats">${catChips}</div>` : ""}
  <div class="actions">
    <a href="/topics/${esc(topic.slug)}">Open topic →</a>
    ${extraLinks}
  </div>
</article>`;
    })
    .join("");

  const addTopicSection = opts.session.canWriteSharedStore
    ? `<section id="new-topic">
  <h2>Add a new topic</h2>
  <p class="fine">Create a dedicated topic page organized around what practitioners and skeptics on X actually think. You can populate it immediately via live X Search or single-post insertion.</p>
  <details class="fold">
    <summary>Create new topic page</summary>
    <div class="fbody">
      <form class="stack" method="POST" action="/topics" data-busy-label="Creating topic…">
        ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
        <label>
          Topic title
          <input type="text" name="title" required minlength="2" maxlength="100" placeholder="e.g. Diffusion Language Models">
        </label>
        <label>
          URL slug (optional)
          <input type="text" name="slug" maxlength="64" placeholder="e.g. diffusion-llms (auto-derived from title if empty)">
        </label>
        <label>
          Subtitle / one-line standfirst
          <input type="text" name="subtitle" required minlength="4" maxlength="360" placeholder="What practitioners on X actually think about…">
        </label>
        <label>
          Editorial framing &amp; scope
          <textarea name="description" required minlength="8" maxlength="1500" placeholder="Describe the concrete debates, real builds, skepticism, and comparisons this topic tracks on X…"></textarea>
        </label>
        <label>
          Key research angles for X Search (one per line)
          <textarea name="framingPrompts" placeholder="What real apps people are building with it&#10;How it compares to established alternatives&#10;What skeptics on X push back on"></textarea>
        </label>
        <label>
          Optional initial categories (one per line — LLM can also create new categories on demand)
          <textarea name="categories" placeholder="Real Builds &amp; Production Reports&#10;Skepticism &amp; Limitations&#10;Architecture Tradeoffs"></textarea>
        </label>
        <label>
          Accent color
          <select name="accent">
            ${TOPIC_ACCENTS.map((a) => `<option value="${a}"${a === "amber" ? " selected" : ""}>${a}</option>`).join("")}
          </select>
        </label>
        <button type="submit">Create topic page</button>
      </form>
    </div>
  </details>
</section>`
    : opts.session.authenticated
      ? `<section id="new-topic">
  <h2>On-demand updates &amp; new topics</h2>
  <p class="fine">You are signed in. Creating topics and updating shared explorer pages requires Owner Mode or an allow-listed editor.</p>
</section>`
      : `<section id="new-topic">
  <h2>On-demand updates &amp; new topics</h2>
  <p class="fine">Public visitors can read every topic page without signing in. Owner Mode or an allow-listed editor can add new topics, run live X exploration sweeps, or insert specific X posts.</p>
  <p style="margin-top:10px"><a class="btn" href="/auth?returnTo=%2F">Sign in to manage topics</a></p>
</section>`;

  const body = `
<header class="hero">
  <div class="wrap">
    <div class="kicker">cybernetics-log</div>
    <h1>What people actually think</h1>
    <p class="dek">Structured, stance-aware discourse logs — practitioner builds, sharp skepticism, architectural debates, and verifiable links instead of dry paper summaries.</p>
    <div class="stats">
      <span><b>${opts.topics.length}</b> topics</span>
      <span><b>${opts.discourse.corpus.posts}</b> archival AI Consciousness posts</span>
      <span>Live updates via <code>spacexai/grok-4.7</code></span>
    </div>
  </div>
</header>
<div class="wrap">
  ${renderFlash(opts.flash)}
  <section id="topics">
    <h2>Topics</h2>
    <p class="fine">Each topic has its own dedicated page organizing posts into thematic categories, stance breakdowns, and editorial synthesis.</p>
    <div class="topic-grid">${cards}</div>
  </section>
  ${addTopicSection}
  <footer>
    <dl>
      <dt>Public access</dt><dd>All topic pages, round archives, and methods are public read-only. Write actions (live exploration, adding topics, inserting posts, recategorizing) require sign-in.</dd>
      <dt>AI Consciousness corpus</dt><dd><a href="/topics/ai-consciousness">Topic page</a> · <a href="/rounds/${opts.roundsCount}">Round ${opts.roundsCount}</a> · <a href="/about">Methods &amp; caveats</a> · ${extLink(`${REPO_URL}/tree/main/data`, "Committed data on GitHub")}</dd>
      <dt>Source</dt><dd>${extLink(REPO_URL, "github.com/jessearmand/cybernetics-log")}</dd>
    </dl>
  </footer>
</div>`;

  return shell({
    title: "What people actually think",
    description: "Multi-topic discourse explorer tracking what practitioners, researchers, and skeptics actually think.",
    accent: "indigo",
    topBar,
    body,
    scripts: `${anchorRedirectScript()}${formSubmitScript()}`,
  });
}

export function renderTopicPage(opts: {
  readonly topic: TopicRecord;
  readonly allTopics: readonly TopicRecord[];
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
  readonly flash?: { notice?: string; error?: string };
}): string {
  const { topic } = opts;
  const topBar = renderTopBar({
    topics: opts.allTopics,
    currentPath: `/topics/${topic.slug}`,
    session: opts.session,
    csrfToken: opts.csrfToken,
  });

  const postsByCategory = new Map<string, TopicPost[]>();
  for (const cat of topic.categories) postsByCategory.set(cat.id, []);
  for (const post of topic.posts) {
    const bucket = postsByCategory.get(post.categoryId);
    if (bucket) bucket.push(post);
    else {
      const existing = postsByCategory.get("__other__") ?? [];
      existing.push(post);
      postsByCategory.set("__other__", existing);
    }
  }

  const synthesisHtml = topic.editorialSynthesis
    ? `<section id="synthesis">
  <h2>${esc(topic.editorialSynthesis.headline)}</h2>
  ${topic.editorialSynthesis.summary.map((p) => `<p style="font-size:17px;max-width:780px">${prose(p)}</p>`).join("")}
  ${
    topic.editorialSynthesis.takeaways.length
      ? `<ul class="takeaways">${topic.editorialSynthesis.takeaways.map((t) => `<li>${prose(t)}</li>`).join("")}</ul>`
      : ""
  }
  <p class="fine">Synthesized ${esc(topic.editorialSynthesis.updatedAt.slice(0, 16).replace("T", " "))} UTC using <code>${esc(topic.editorialSynthesis.model)}</code>.</p>
</section>`
    : `<section id="framing">
  <h2>What this topic tracks on X</h2>
  <p class="fine">${topic.categories.some((c) => c.origin === "seed") ? "Seeded" : "Configured"} and ready to populate on demand. Run a live X exploration sweep or paste a specific X post below to populate real practitioner reactions, builds, and skepticism into organized categories (automatically creating new categories when distinct themes emerge).</p>
  ${
    topic.framingPrompts.length
      ? `<ol class="angles">${topic.framingPrompts.map((p, i) => `<li><strong>Angle ${i + 1}.</strong>${esc(p)}</li>`).join("")}</ol>`
      : ""
  }
</section>`;

  const stanceSectionHtml =
    topic.posts.length > 0
      ? `<section id="stance">
  <h2>Stance breakdown on X</h2>
  <p class="fine">How the ${topic.posts.length} logged X posts distribute across stances.</p>
  ${renderStanceBar(topic.posts)}
</section>`
      : "";

  const categoryNavHtml = topic.categories.length
    ? `<div class="catnav" aria-label="Topic categories">${topic.categories
        .map((c) => {
          const n = postsByCategory.get(c.id)?.length ?? 0;
          return `<a href="#cat-${esc(c.id)}">${esc(c.name)} <span class="badge">${n}</span>${c.origin === "llm" ? '<span class="badge emerged">emerged</span>' : ""}</a>`;
        })
        .join("")}</div>`
    : "";

  const renderCategorySection = (cat: TopicCategory) => {
    const posts = postsByCategory.get(cat.id) ?? [];
    const questions = cat.keyQuestions?.length
      ? `<p class="fine"><b>Key questions:</b> ${cat.keyQuestions.map(esc).join(" · ")}</p>`
      : "";
    return `<section id="cat-${esc(cat.id)}">
  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:baseline">
    <h2 style="margin:0">${esc(cat.name)}</h2>
    <span class="badge">${posts.length} ${posts.length === 1 ? "post" : "posts"}</span>
    ${cat.origin === "llm" ? '<span class="badge emerged">LLM-emerged category</span>' : ""}
  </div>
  <p class="fine">${esc(cat.description)}</p>
  ${questions}
  ${posts.length ? renderStanceBar(posts, true) : ""}
  ${
    posts.length
      ? `<div class="posts-grid">${posts.map(renderPostCard).join("")}</div>`
      : `<div class="empty-box">No X posts categorized under <b>${esc(cat.name)}</b> yet. ${
          opts.session.authenticated
            ? `Use the <a href="#workbench">workbench below</a> to run an X exploration sweep or insert a post.`
            : `<a href="/auth?returnTo=${encodeURIComponent(`/topics/${topic.slug}#workbench`)}">Sign in</a> to populate from live X discourse.`
        }</div>`
  }
</section>`;
  };

  const runsHtml = topic.runs.length
    ? `<section id="runs">
  <details class="fold">
    <summary>Exploration &amp; update log (${topic.runs.length} ${topic.runs.length === 1 ? "run" : "runs"})</summary>
    <div class="fbody">
      <div style="overflow-x:auto">
        <table>
          <thead><tr><th>When (UTC)</th><th>Action</th><th>Model</th><th>Added</th><th>New cats</th><th>Sources</th><th>Notes</th></tr></thead>
          <tbody>
            ${topic.runs
              .map(
                (r) =>
                  `<tr><td>${esc(r.ranAt.slice(0, 16).replace("T", " "))}</td><td><code>${esc(r.kind)}</code></td><td><code>${esc(r.model)}</code></td><td>+${r.postsAdded}</td><td>+${r.categoriesCreated}</td><td>${r.sourcesCount}</td><td>${esc(r.synthesis || r.query || "—")}</td></tr>`,
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  </details>
</section>`
    : "";

  const body = `
<header class="hero">
  <div class="wrap">
    <div class="kicker"><a href="/" style="color:inherit;text-decoration:none">cybernetics-log</a> · topic</div>
    <h1>${esc(topic.title)}</h1>
    <p class="dek">${esc(topic.subtitle)}</p>
    <p class="desc">${esc(topic.description)}</p>
    <div class="stats">
      <span><b>${topic.posts.length}</b> X posts</span>
      <span><b>${topic.categories.length}</b> categories</span>
      <span><b>${topic.runs.length}</b> exploration runs</span>
      <span>Updated ${esc(topic.updatedAt.slice(0, 10))}</span>
    </div>
    ${categoryNavHtml}
  </div>
</header>
<div class="wrap">
  ${renderFlash(opts.flash)}
  ${synthesisHtml}
  ${stanceSectionHtml}
  ${topic.categories.map(renderCategorySection).join("")}
  ${renderWorkbenchPanel({ topic, session: opts.session, csrfToken: opts.csrfToken })}
  ${runsHtml}
  <footer>
    <dl>
      <dt>Topic</dt><dd><code>/topics/${esc(topic.slug)}</code> · <a href="/">All topics</a> · <a href="/topics/ai-consciousness">AI Consciousness</a> · <a href="/about">About</a></dd>
      <dt>Live X Search</dt><dd>Powered by AI SDK <code>xai.tools.xSearch()</code> routed through Vercel AI Gateway (<code>spacexai/grok-4.7</code> default, <code>spacexai/grok-4.20-multi-agent</code> deep sweep, <code>spacexai/grok-4.3</code> fast).</dd>
      <dt>Source</dt><dd>${extLink(REPO_URL, "github.com/jessearmand/cybernetics-log")}</dd>
    </dl>
  </footer>
</div>`;

  return shell({
    title: topic.title,
    description: topic.subtitle,
    accent: topic.accent,
    topBar,
    body,
    scripts: formSubmitScript(),
  });
}

export interface AuthPageRenderOptions {
  readonly allTopics: readonly TopicRecord[];
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
  readonly returnTo: string;
  readonly vercelOAuthEnabled: boolean;
  readonly vercelOAuthScopes: string;
  readonly ownerMode: { readonly enabled: boolean; readonly requiresPasscode: boolean; readonly hasDeploymentGateway: boolean };
  readonly encryptionConfigured: boolean;
  readonly flash?: { notice?: string; error?: string };
}

function renderAuthCurrentSessionCard(opts: {
  readonly session: PublicSessionView;
  readonly returnTo: string;
  readonly csrfToken?: string;
}): string {
  if (!opts.session.authenticated) return "";
  return `<section id="current-session">
  <h2>Signed in</h2>
  <div class="panel">
    <p style="margin:0 0 12px">Signed in as <strong>${esc(opts.session.displayName ?? "User")}</strong>${opts.session.email ? ` (${esc(opts.session.email)})` : ""}.</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <a class="btn" href="${esc(opts.returnTo)}">Continue</a>
      <form method="POST" action="/auth/logout" style="margin:0">
        <input type="hidden" name="returnTo" value="/auth">
        ${opts.csrfToken ? `<input type="hidden" name="_csrf" value="${esc(opts.csrfToken)}">` : ""}
        <button type="submit" class="secondary">Sign out</button>
      </form>
    </div>
  </div>
</section>`;
}

export function renderAuthPage(opts: AuthPageRenderOptions): string {
  const topBar = renderTopBar({
    topics: opts.allTopics,
    currentPath: "/auth",
    session: opts.session,
    csrfToken: opts.csrfToken,
  });

  const encodedReturnTo = encodeURIComponent(opts.returnTo);
  const currentCard = renderAuthCurrentSessionCard(opts);
  const encryptionWarning = !opts.encryptionConfigured
    ? `<div class="flash err">Sign-in is currently unavailable until this deployment configures its session secret.</div>`
    : "";

  const vercelCard = opts.vercelOAuthEnabled
    ? `<div class="panel auth-panel">
  <h3>Sign in with Vercel</h3>
  <p class="fine">Use your Vercel account.</p>
  <p class="panel-cta"><a class="btn" href="/auth/vercel/start?returnTo=${encodedReturnTo}">Continue with Vercel</a></p>
</div>`
    : `<div class="panel auth-panel">
  <h3>Sign in with Vercel</h3>
  <p class="fine">Use your Vercel account.</p>
  <p class="fine">Not enabled on this deployment yet. See the ${extLink(`${REPO_URL}#sign-in--vercel-ai-gateway-credentials`, "README")} to connect a Vercel App.</p>
  <p class="panel-cta"><button type="button" disabled>Continue with Vercel</button></p>
</div>`;

  const advancedCard = `<div class="panel auth-panel">
  <h3>AI Gateway key or Owner</h3>
  <p class="fine">Sign in directly with your personal Vercel AI Gateway API key, or use the site owner passcode instead of a Vercel account.</p>
  <p class="panel-cta"><a class="btn" href="/auth/advanced?returnTo=${encodedReturnTo}">Sign in to AI gateway / as Owner</a></p>
</div>`;

  const body = `
<header class="hero compact">
  <div class="wrap">
    <div class="kicker"><a href="/" style="color:inherit;text-decoration:none">cybernetics-log</a> · sign in</div>
    <h1>Sign in</h1>
    <p class="dek">Reading is public. Sign in to run updates, add posts, or create topics.</p>
  </div>
</header>
<div class="wrap">
  ${renderFlash(opts.flash)}
  ${encryptionWarning}
  ${currentCard}
  <section id="methods">
    <h2>Choose a sign-in method</h2>
    <div class="wb-grid">
      ${vercelCard}
      ${advancedCard}
    </div>
  </section>
  <footer>
    <dl>
      <dt>Documentation</dt><dd>${extLink(`${REPO_URL}#sign-in--vercel-ai-gateway-credentials`, "Sign-in setup & security details (README)")}</dd>
      <dt>Back to site</dt><dd><a href="/">All topics</a> · <a href="/topics/ai-consciousness">AI Consciousness</a> · <a href="/topics/jepa">JEPA</a></dd>
    </dl>
  </footer>
</div>`;

  return shell({
    title: "Sign in",
    description: "Sign in to update topics on cybernetics-log.",
    accent: "indigo",
    topBar,
    body,
    scripts: formSubmitScript(),
  });
}

export function renderAdvancedAuthPage(opts: AuthPageRenderOptions): string {
  const topBar = renderTopBar({
    topics: opts.allTopics,
    currentPath: "/auth/advanced",
    session: opts.session,
    csrfToken: opts.csrfToken,
  });

  const encodedReturnTo = encodeURIComponent(opts.returnTo);
  const backHref = `/auth?returnTo=${encodedReturnTo}`;
  const currentCard = renderAuthCurrentSessionCard(opts);
  const encryptionWarning = !opts.encryptionConfigured
    ? `<div class="flash err">Sign-in is currently unavailable until this deployment configures its session secret.</div>`
    : "";

  const byoKeyCard = `<div class="panel">
  <h3>Vercel AI Gateway API key</h3>
  <p class="fine">Enter your personal Vercel AI Gateway API key.</p>
  <form class="stack" method="POST" action="/auth/api-key" data-busy-label="Signing in…">
    <input type="hidden" name="returnTo" value="${esc(opts.returnTo)}">
    <label>
      API key
      <input type="password" name="apiKey" required autocomplete="off" spellcheck="false" placeholder="vck_…">
    </label>
    <label>
      Display name (optional)
      <input type="text" name="displayName" maxlength="64" placeholder="e.g. Jesse">
    </label>
    <label>
      Vercel team slug or ID (optional)
      <input type="text" name="teamIdOrSlug" maxlength="64" placeholder="optional">
    </label>
    <button type="submit"${!opts.encryptionConfigured ? " disabled" : ""}>Sign in with API key</button>
  </form>
</div>`;

  const ownerCard = opts.ownerMode.enabled
    ? `<div class="panel">
  <h3>Owner</h3>
  <p class="fine">${opts.ownerMode.requiresPasscode ? "Enter the site owner passcode." : "No passcode required in local development."}</p>
  <form class="stack" method="POST" action="/auth/owner" data-busy-label="Signing in…">
    <input type="hidden" name="returnTo" value="${esc(opts.returnTo)}">
    ${
      opts.ownerMode.requiresPasscode
        ? `<label>
      Owner passcode
      <input type="password" name="passcode" required autocomplete="current-password" placeholder="Passcode">
    </label>`
        : ""
    }
    <button type="submit"${!opts.encryptionConfigured ? " disabled" : ""}>Sign in as Owner</button>
  </form>
</div>`
    : "";

  const body = `
<header class="hero compact">
  <div class="wrap">
    <div class="kicker"><a href="/" style="color:inherit;text-decoration:none">cybernetics-log</a> · <a href="${esc(backHref)}" style="color:inherit;text-decoration:none">sign in</a></div>
    <h1>Sign in to AI gateway / as Owner</h1>
    <p class="dek">Use a personal Vercel AI Gateway API key or enter the site owner passcode.</p>
    <p class="fine" style="margin-top:12px"><a href="${esc(backHref)}">← Back to sign in</a></p>
  </div>
</header>
<div class="wrap">
  ${renderFlash(opts.flash)}
  ${encryptionWarning}
  ${currentCard}
  <section id="methods">
    <h2>Enter credentials</h2>
    <div class="wb-grid">
      ${byoKeyCard}
      ${ownerCard}
    </div>
  </section>
  <footer>
    <dl>
      <dt>Other sign-in</dt><dd><a href="${esc(backHref)}">← Back to Sign in with Vercel</a></dd>
      <dt>Documentation</dt><dd>${extLink(`${REPO_URL}#sign-in--vercel-ai-gateway-credentials`, "Sign-in setup & security details (README)")}</dd>
      <dt>Back to site</dt><dd><a href="/">All topics</a> · <a href="/topics/ai-consciousness">AI Consciousness</a> · <a href="/topics/jepa">JEPA</a></dd>
    </dl>
  </footer>
</div>`;

  return shell({
    title: "Sign in to AI gateway / as Owner",
    description: "Sign in with a Vercel AI Gateway API key or as site owner on cybernetics-log.",
    accent: "indigo",
    topBar,
    body,
    scripts: formSubmitScript(),
  });
}

const AI_CONSCIOUSNESS_TOPIC_INTRO = `<header class="hero" id="topic-intro">
  <div class="wrap">
    <div class="kicker"><a href="/" style="color:inherit;text-decoration:none">cybernetics-log</a> · topic</div>
    <h1>AI Consciousness</h1>
    <p class="dek">This page is a read of the public discourse on machine consciousness: what people actually think and argue, from outright rejection to curiosity to taking the question seriously.</p>
    <p class="fine" id="topic-method">Decision models are the methodology used to filter and classify each post. Later rounds label stance with <code>d1-ultra</code>, <code>Decider</code>, <code>Decision-1</code>, <code>elephant-1</code>, and <code>mammoth-1</code>; earlier rounds used Jev and hand labels. The counts, clusters, and model comparisons below come from that labelling. They describe the discourse, and they are not a model leaderboard.</p>
  </div>
</header>`;

const AI_CONSCIOUSNESS_HERO_RE =
  /<header class="hero"><div class="wrap"><div class="kicker">[\s\S]*?<\/div>\s*<h1>([\s\S]*?)<\/h1><p class="dek">([\s\S]*?)<\/p>\s*(<div class="stats">[\s\S]*?<\/div>)<\/div><\/header>/;

/**
 * On `/topics/ai-consciousness`, lead with what the page is about and how posts
 * were labelled, then keep the stored editorial headline as the latest finding.
 * Corpus numbers and round sections stay unchanged.
 */
function reframeAiConsciousnessTopicPage(html: string): string {
  const hero = html.match(AI_CONSCIOUSNESS_HERO_RE);
  let next = html
    .replace(/<title>[\s\S]*?<\/title>/, "<title>AI Consciousness · cybernetics-log</title>")
    .replace(
      /<meta name="description" content="[^"]*">/,
      '<meta name="description" content="What people actually think and argue about machine consciousness, with each post filtered and classified by decision models.">',
    );

  if (!hero) {
    return next.replace('<header class="hero">', `${AI_CONSCIOUSNESS_TOPIC_INTRO}<header class="hero">`);
  }

  const findings = `<section class="summary" id="latest-findings">
  <h2>${hero[1]}</h2>
  <p>${hero[2]}</p>
  ${hero[3]}
</section>`;
  next = next.replace(AI_CONSCIOUSNESS_HERO_RE, AI_CONSCIOUSNESS_TOPIC_INTRO);
  return next.replace("</header>\n<div class=\"wrap\">", `</header>\n<div class="wrap">\n${findings}`);
}

/**
 * Decorates a rendered AI Consciousness page (from `renderSite` or Blob store)
 * with the unified multi-topic navigation bar and (on `/topics/ai-consciousness`)
 * optional on-demand X discourse additions + signed-in workbench, without altering
 * any committed offline corpus numbers.
 */
export function decorateAiConsciousnessHtml(opts: {
  readonly baseHtml: string;
  readonly allTopics: readonly TopicRecord[];
  readonly topicRecord?: TopicRecord | null;
  readonly currentPath: string;
  readonly session: PublicSessionView;
  readonly csrfToken?: string;
  readonly flash?: { notice?: string; error?: string };
  readonly includeWorkbench?: boolean;
}): string {
  const topBar = renderTopBar({
    topics: opts.allTopics,
    currentPath: opts.currentPath,
    session: opts.session,
    csrfToken: opts.csrfToken,
  });

  // Minimal supplemental CSS for the injected topbar and workbench so the existing page CSS stays intact
  const extraCss = `<style>
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:600 14px/1.2 system-ui,-apple-system,sans-serif;padding:9px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;text-decoration:none}
.btn:hover{opacity:.92;text-decoration:none}
${TOPBAR_CSS}
button.inline-link{background:none;border:none;color:var(--muted);padding:0;font-size:13px;font-weight:500;text-decoration:underline;cursor:pointer}
.flash{margin:16px auto 0;max-width:920px;padding:12px 16px;border-radius:10px;font-size:14.5px;border:1px solid var(--line);background:var(--card)}
.flash.ok{border-left:4px solid #16a34a}.flash.err{border-left:4px solid #dc2626}
.workbench{background:var(--accent-soft);border:1px solid var(--line);border-radius:16px;padding:24px;margin:28px 0}
.wb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:14px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px}
form.stack{display:flex;flex-direction:column;gap:10px;margin-top:10px}
form.stack label{display:flex;flex-direction:column;gap:4px;font-size:13.5px;font-weight:600}
form.stack label span.hint{font-weight:400;font-size:12.5px;color:var(--muted)}
form.stack input,form.stack select,form.stack textarea{font:14px/1.4 system-ui,-apple-system,sans-serif;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;width:100%}
form.stack textarea{min-height:70px;resize:vertical}
.workbench button,.workbench .btn{display:inline-flex;align-items:center;justify-content:center;font:600 14px/1.2 system-ui,-apple-system,sans-serif;padding:9px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;text-decoration:none}
.workbench button.secondary,.workbench .btn.secondary{background:var(--card);color:var(--ink);border-color:var(--line)}
.badge{display:inline-block;font-size:11.5px;font-weight:600;border-radius:999px;padding:1px 8px;border:1px solid var(--line);background:var(--bg);color:var(--muted)}
.posts-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-top:14px}
blockquote.post .quote{margin:0;font-size:14.5px;white-space:pre-line}
blockquote.post .reaction{margin:0;font-size:13.5px;color:var(--muted);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px}
blockquote.post .usernote{margin:0;font-size:13px;color:var(--accent);font-style:italic}
#topic-intro .fine{margin:14px 0 0}
#latest-findings h2{font-size:clamp(22px,3vw,30px);line-height:1.2;margin:0 0 10px}
#latest-findings .stats{margin-top:16px}
</style>`;

  let html = opts.baseHtml.replace("</head>", `${extraCss}</head>`);
  if (opts.includeWorkbench) html = reframeAiConsciousnessTopicPage(html);
  // Point AI Consciousness sub-nav "Latest" and "round page" links at /topics/ai-consciousness so `/` remains the multi-topic index.
  html = html.replace(/<a href="\/"([^>]*)>Latest<\/a>/, '<a href="/topics/ai-consciousness"$1>Latest</a>');
  html = html.replace(/<a href="\/">round page<\/a>/, '<a href="/topics/ai-consciousness">round page</a>');
  const flashHtml = renderFlash(opts.flash);
  html = html.replace("<body>", `<body>${topBar}${flashHtml}`);

  if (opts.includeWorkbench && opts.topicRecord) {
    const livePostsHtml = opts.topicRecord.posts.length
      ? `<section id="live-x-updates">
  <h2>On-demand X updates (${opts.topicRecord.posts.length})</h2>
  <p class="fine">Live X posts explored or inserted on demand after the committed 577-post offline corpus. Offline round counts above are unchanged.</p>
  ${renderStanceBar(opts.topicRecord.posts)}
  <div class="posts-grid">${opts.topicRecord.posts.map(renderPostCard).join("")}</div>
</section>`
      : "";

    const wb = renderWorkbenchPanel({
      topic: opts.topicRecord,
      session: opts.session,
      csrfToken: opts.csrfToken,
    });

    html = html.replace("<footer>", `${livePostsHtml}${wb}<footer>`);
    html = html.replace("</body>", `${formSubmitScript()}</body>`);
  }

  return html;
}

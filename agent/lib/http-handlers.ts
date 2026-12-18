import {
  clearOAuthTxCookie,
  clearSessionCookie,
  completeVercelOAuthCallback,
  createApiKeySession,
  createCsrfToken,
  createOwnerSession,
  encodeSessionCookie,
  getVercelOAuthConfig,
  isSameOriginRequest,
  isSessionEncryptionConfigured,
  ownerModeStatus,
  readSessionFromRequest,
  resolveGatewayCredential,
  safeReturnTo,
  startVercelOAuth,
  toPublicSessionView,
  validateGatewayApiKeyFormat,
  verifyCsrfToken,
  verifyOwnerPasscode,
  type AuthSession,
  type ExchangeOAuthDeps,
} from "./auth.ts";
import { DEFAULT_MODEL } from "./config.ts";
import { loadData } from "./data.ts";
import { apiJsonHeaders, interactivePageHeaders } from "./headers.ts";
import { PLACEHOLDER_EDITORIAL, pageAt, renderSite } from "./render.ts";
import { listRounds, matchSitePath } from "./rounds.ts";
import { loadPage } from "./store.ts";
import { decorateAiConsciousnessHtml, renderAuthPage, renderTopicIndexPage, renderTopicPage } from "./topic-render.ts";
import { getTopicStore, type TopicStore } from "./topic-store.ts";
import { normalizeSlug, TOPIC_ACCENTS, type TopicAccent } from "./topics.ts";
import { exploreTopicOnX, insertXPostIntoTopic, recategorizeTopic, type GatewayRunner } from "./x-explorer.ts";

export interface HandlerDeps {
  readonly store?: TopicStore;
  readonly runner?: GatewayRunner;
  readonly oauthDeps?: ExchangeOAuthDeps;
}

function wantsJson(request: Request): boolean {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) return true;
  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) return true;
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

function flashFromUrl(request: Request): { notice?: string; error?: string } | undefined {
  const u = new URL(request.url);
  const notice = u.searchParams.get("notice")?.trim().slice(0, 400);
  const error = u.searchParams.get("error")?.trim().slice(0, 400);
  if (!notice && !error) return undefined;
  return { notice: notice || undefined, error: error || undefined };
}

function redirectWithFlash(path: string, flash?: { notice?: string; error?: string }, extraHeaders?: HeadersInit): Response {
  const safe = safeReturnTo(path);
  const [withoutHash, hash] = safe.split("#", 2);
  const u = new URL(withoutHash!, "http://local.invalid");
  if (flash?.notice) u.searchParams.set("notice", flash.notice.slice(0, 300));
  if (flash?.error) u.searchParams.set("error", flash.error.slice(0, 300));
  const location = `${u.pathname}${u.search}${hash ? `#${hash}` : ""}`;
  const headers = new Headers(extraHeaders);
  headers.set("location", location);
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 303, headers });
}

async function parseBody(request: Request): Promise<Record<string, string>> {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    const raw = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
      else if (Array.isArray(v)) out[k] = v.map(String).join("\n");
    }
    return out;
  }
  const text = await request.text();
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function requireAuthenticatedMutation(
  request: Request,
  body: Record<string, string>,
  fallbackRedirect: string,
): { ok: true; session: AuthSession } | { ok: false; response: Response } {
  if (!isSameOriginRequest(request)) {
    const msg = "Cross-origin mutation rejected.";
    return {
      ok: false,
      response: wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(fallbackRedirect, { error: msg }),
    };
  }

  const session = readSessionFromRequest(request);
  if (!session) {
    const msg = "Sign in is required to perform this action.";
    return {
      ok: false,
      response: wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 401, headers: apiJsonHeaders() })
        : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(fallbackRedirect)}`, { error: msg }),
    };
  }

  const isJson = (request.headers.get("content-type") ?? "").toLowerCase().includes("application/json");
  const csrfCandidate = body._csrf || request.headers.get("x-csrf-token");
  if (!isJson && !verifyCsrfToken(session, csrfCandidate)) {
    const msg = "Invalid or expired form token. Please reload the page and try again.";
    return {
      ok: false,
      response: wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(fallbackRedirect, { error: msg }),
    };
  }

  return { ok: true, session };
}

async function renderAiConsciousnessBase(sitePath: string): Promise<{ html: string; rendered: boolean } | null> {
  const data = await loadData(null);
  const available = listRounds(data.discourse).map((r) => r.n);
  const matched = matchSitePath(sitePath, available);
  if (!matched) return null;

  const stored = await loadPage(matched);
  if (stored) return { html: stored, rendered: true };

  const site = renderSite(data.discourse, PLACEHOLDER_EDITORIAL, {
    renderedAt: new Date().toISOString(),
    model: `${DEFAULT_MODEL} (not yet run)`,
    dataSource: data.source,
    banner: "Awaiting the first deployment-triggered render: showing committed data without the agent's editorial copy.",
  });
  const html = pageAt(site, matched);
  if (!html) return null;
  return { html, rendered: false };
}

// ---------------------------------------------------------------------------
// Public read routes (Pages)
// ---------------------------------------------------------------------------

export async function handleHomePage(request: Request, method: "GET" | "HEAD", deps: HandlerDeps = {}): Promise<Response> {
  const store = deps.store ?? getTopicStore();
  const [topics, data] = await Promise.all([store.listTopics(), loadData(null)]);
  const rounds = listRounds(data.discourse);
  const session = readSessionFromRequest(request);
  const publicSession = toPublicSessionView(session);
  const csrfToken = session ? createCsrfToken(session) : undefined;
  const flash = flashFromUrl(request);

  const html = renderTopicIndexPage({
    topics,
    discourse: data.discourse,
    roundsCount: rounds.length,
    session: publicSession,
    csrfToken,
    flash,
  });

  const headers = interactivePageHeaders({
    includeAnchorRedirect: true,
    includeFormScript: true,
    authenticated: publicSession.authenticated,
    noStore: Boolean(flash),
  });
  return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
}

export async function handleTopicPage(
  request: Request,
  rawSlug: string,
  method: "GET" | "HEAD",
  deps: HandlerDeps = {},
): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const store = deps.store ?? getTopicStore();
  const [allTopics, topic] = await Promise.all([store.listTopics(), store.getTopic(slug)]);
  if (!topic) {
    return new Response("Topic not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  const session = readSessionFromRequest(request);
  const publicSession = toPublicSessionView(session);
  const csrfToken = session ? createCsrfToken(session) : undefined;
  const flash = flashFromUrl(request);

  if (slug === "ai-consciousness") {
    const base = await renderAiConsciousnessBase("/");
    if (!base) return new Response("Not found", { status: 404 });
    const html = decorateAiConsciousnessHtml({
      baseHtml: base.html,
      allTopics,
      topicRecord: topic,
      currentPath: "/topics/ai-consciousness",
      session: publicSession,
      csrfToken,
      flash,
      includeWorkbench: true,
    });
    const headers = interactivePageHeaders({
      includeAnchorRedirect: true,
      includeFormScript: true,
      authenticated: publicSession.authenticated,
      noStore: Boolean(flash) || !base.rendered,
    });
    return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
  }

  const html = renderTopicPage({
    topic,
    allTopics,
    session: publicSession,
    csrfToken,
    flash,
  });
  const headers = interactivePageHeaders({
    includeAnchorRedirect: false,
    includeFormScript: true,
    authenticated: publicSession.authenticated,
    noStore: Boolean(flash),
  });
  return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
}

export async function handleCorpusSubPage(
  request: Request,
  sitePath: string,
  method: "GET" | "HEAD",
  deps: HandlerDeps = {},
): Promise<Response> {
  const base = await renderAiConsciousnessBase(sitePath);
  if (!base) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const store = deps.store ?? getTopicStore();
  const allTopics = await store.listTopics();
  const session = readSessionFromRequest(request);
  const publicSession = toPublicSessionView(session);
  const csrfToken = session ? createCsrfToken(session) : undefined;

  const html = decorateAiConsciousnessHtml({
    baseHtml: base.html,
    allTopics,
    currentPath: sitePath,
    session: publicSession,
    csrfToken,
    includeWorkbench: false,
  });
  const headers = interactivePageHeaders({
    includeAnchorRedirect: false,
    includeFormScript: false,
    authenticated: publicSession.authenticated,
    noStore: !base.rendered,
  });
  return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
}

// ---------------------------------------------------------------------------
// Auth routes
// ---------------------------------------------------------------------------

export async function handleAuthPage(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  const store = deps.store ?? getTopicStore();
  const allTopics = await store.listTopics();
  const session = readSessionFromRequest(request);
  const publicSession = toPublicSessionView(session);
  const csrfToken = session ? createCsrfToken(session) : undefined;
  const u = new URL(request.url);
  const returnTo = safeReturnTo(u.searchParams.get("returnTo"));
  const oauth = getVercelOAuthConfig();

  const html = renderAuthPage({
    allTopics,
    session: publicSession,
    csrfToken,
    returnTo,
    vercelOAuthEnabled: oauth.enabled,
    vercelOAuthScopes: oauth.scopes,
    ownerMode: ownerModeStatus(),
    encryptionConfigured: isSessionEncryptionConfigured(),
    flash: flashFromUrl(request),
  });
  const headers = interactivePageHeaders({
    includeFormScript: true,
    authenticated: publicSession.authenticated,
    noStore: true,
  });
  return new Response(html, { headers });
}

export function handleSessionJson(request: Request): Response {
  const session = readSessionFromRequest(request);
  const pub = toPublicSessionView(session);
  const oauth = getVercelOAuthConfig();
  return Response.json(
    {
      ...pub,
      providers: {
        vercelOAuth: oauth.enabled,
        byoApiKey: true,
        ownerMode: ownerModeStatus().enabled,
      },
    },
    { headers: apiJsonHeaders() },
  );
}

export async function handleApiKeySignIn(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-in rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo);
  if (!isSessionEncryptionConfigured()) {
    const msg = "SESSION_SECRET must be configured in production before signing in.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 503, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: msg });
  }

  const check = validateGatewayApiKeyFormat(body.apiKey ?? "");
  if (!check.ok) {
    return wantsJson(request)
      ? Response.json({ ok: false, error: check.error }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: check.error });
  }

  const session = createApiKeySession({
    apiKey: check.key,
    displayName: body.displayName,
    teamIdOrSlug: body.teamIdOrSlug,
  });
  const cookie = encodeSessionCookie(session, request);

  if (wantsJson(request)) {
    return Response.json(
      { ok: true, session: toPublicSessionView(session) },
      { headers: { ...apiJsonHeaders(), "set-cookie": cookie } },
    );
  }
  return redirectWithFlash(returnTo, { notice: "Signed in with your encrypted Vercel AI Gateway key." }, { "set-cookie": cookie });
}

export async function handleOwnerSignIn(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-in rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo);
  const status = ownerModeStatus();

  if (!status.enabled) {
    const msg = "Owner mode is not enabled on this deployment.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: msg });
  }

  if (!isSessionEncryptionConfigured()) {
    const msg = "SESSION_SECRET must be configured in production before signing in.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 503, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: msg });
  }

  if (!verifyOwnerPasscode(body.passcode ?? "")) {
    const msg = "Invalid owner passcode.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 401, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: msg });
  }

  const session = createOwnerSession("Owner");
  const cookie = encodeSessionCookie(session, request);

  if (wantsJson(request)) {
    return Response.json(
      { ok: true, session: toPublicSessionView(session) },
      { headers: { ...apiJsonHeaders(), "set-cookie": cookie } },
    );
  }
  return redirectWithFlash(returnTo, { notice: "Signed in as Owner (using deployment AI Gateway auth)." }, { "set-cookie": cookie });
}

export function handleVercelOAuthStart(request: Request): Response {
  const u = new URL(request.url);
  const returnTo = safeReturnTo(u.searchParams.get("returnTo"));
  try {
    const { authorizeUrl, txCookie } = startVercelOAuth(request, returnTo);
    const headers = new Headers();
    headers.set("location", authorizeUrl);
    headers.set("set-cookie", txCookie);
    headers.set("cache-control", "no-store");
    return new Response(null, { status: 302, headers });
  } catch (error) {
    return redirectWithFlash(`/auth?returnTo=${encodeURIComponent(returnTo)}`, { error: (error as Error).message });
  }
}

export async function handleVercelOAuthCallback(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  try {
    const { session, returnTo } = await completeVercelOAuthCallback(request, deps.oauthDeps);
    const headers = new Headers();
    headers.append("set-cookie", encodeSessionCookie(session, request));
    headers.append("set-cookie", clearOAuthTxCookie(request));
    return redirectWithFlash(returnTo, { notice: `Signed in with Vercel as ${session.displayName}.` }, headers);
  } catch (error) {
    const headers = new Headers();
    headers.append("set-cookie", clearOAuthTxCookie(request));
    return redirectWithFlash("/auth", { error: (error as Error).message }, headers);
  }
}

export async function handleLogout(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-out rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo);
  const cookie = clearSessionCookie(request);
  if (wantsJson(request)) {
    return Response.json({ ok: true, authenticated: false }, { headers: { ...apiJsonHeaders(), "set-cookie": cookie } });
  }
  return redirectWithFlash(returnTo, { notice: "Signed out." }, { "set-cookie": cookie });
}

// ---------------------------------------------------------------------------
// Topic API & Write actions (public reads, auth-gated writes)
// ---------------------------------------------------------------------------

export async function handleListTopicsJson(deps: HandlerDeps = {}): Promise<Response> {
  const store = deps.store ?? getTopicStore();
  const topics = await store.listTopics();
  return Response.json({ ok: true, store: store.kind, topics }, { headers: apiJsonHeaders() });
}

export async function handleGetTopicJson(slug: string, deps: HandlerDeps = {}): Promise<Response> {
  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) return Response.json({ ok: false, error: "Topic not found." }, { status: 404, headers: apiJsonHeaders() });
  return Response.json({ ok: true, topic }, { headers: apiJsonHeaders() });
}

export async function handleCreateTopic(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  const body = await parseBody(request);
  const auth = requireAuthenticatedMutation(request, body, "/");
  if (!auth.ok) return auth.response;

  const title = (body.title ?? "").trim();
  const subtitle = (body.subtitle ?? "").trim();
  const description = (body.description ?? "").trim();
  if (title.length < 2 || subtitle.length < 4 || description.length < 8) {
    const msg = "Title, subtitle, and description are required.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash("/#new-topic", { error: msg });
  }

  const accentRaw = (body.accent ?? "amber").trim() as TopicAccent;
  const accent: TopicAccent = TOPIC_ACCENTS.includes(accentRaw) ? accentRaw : "amber";
  const framingPrompts = (body.framingPrompts ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const categories = (body.categories ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => ({ name, description: `X discourse and practitioner takes focused on ${name}.` }));

  const store = deps.store ?? getTopicStore();
  try {
    const created = await store.createTopic({
      slug: body.slug,
      title,
      subtitle,
      description,
      accent,
      framingPrompts,
      categories,
    });
    if (wantsJson(request)) {
      return Response.json({ ok: true, topic: created }, { status: 201, headers: apiJsonHeaders() });
    }
    return redirectWithFlash(`/topics/${created.slug}`, {
      notice: `Created topic “${created.title}”. Run live X exploration or insert an X post to populate it.`,
    });
  } catch (error) {
    const msg = (error as Error).message;
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash("/#new-topic", { error: msg });
  }
}

export async function handleExploreTopic(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const fallback = `/topics/${slug}#workbench`;
  const body = await parseBody(request);
  const auth = requireAuthenticatedMutation(request, body, fallback);
  if (!auth.ok) return auth.response;

  const credential = resolveGatewayCredential(auth.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session. Sign in with an AI Gateway key or Vercel OAuth.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(fallback)}`, { error: msg });
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
      : redirectWithFlash("/", { error: msg });
  }

  try {
    const result = await exploreTopicOnX({
      topic,
      model: body.model,
      focusQuery: body.focusQuery,
      fromDate: body.fromDate || undefined,
      toDate: body.toDate || undefined,
      credential,
      triggeredBy: auth.session.displayName,
      runner: deps.runner,
    });
    const saved = await store.saveTopic(result.topic);
    if (wantsJson(request)) {
      return Response.json(
        {
          ok: true,
          topic: saved,
          run: result.run,
          postsAdded: result.postsAdded,
          categoriesCreated: result.categoriesCreated,
          sourcesCount: result.sourcesCount,
          model: result.model,
        },
        { headers: apiJsonHeaders() },
      );
    }
    return redirectWithFlash(`/topics/${saved.slug}`, {
      notice: `X exploration complete (${result.model}): added ${result.postsAdded} post${result.postsAdded === 1 ? "" : "s"}, created ${result.categoriesCreated} new categor${result.categoriesCreated === 1 ? "y" : "ies"} (${result.sourcesCount} X citations).`,
    });
  } catch (error) {
    const msg = `Exploration failed: ${(error as Error).message}`;
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 502, headers: apiJsonHeaders() })
      : redirectWithFlash(fallback, { error: msg });
  }
}

export async function handleInsertPost(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const fallback = `/topics/${slug}#workbench`;
  const body = await parseBody(request);
  const auth = requireAuthenticatedMutation(request, body, fallback);
  if (!auth.ok) return auth.response;

  const credential = resolveGatewayCredential(auth.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(fallback)}`, { error: msg });
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
      : redirectWithFlash("/", { error: msg });
  }

  try {
    const result = await insertXPostIntoTopic({
      topic,
      postUrlOrId: body.postUrl ?? body.postUrlOrId ?? "",
      userNote: body.userNote,
      categoryHint: body.categoryHint,
      model: body.model,
      credential,
      triggeredBy: auth.session.displayName,
      runner: deps.runner,
    });
    const saved = await store.saveTopic(result.topic);
    if (wantsJson(request)) {
      return Response.json(
        {
          ok: true,
          topic: saved,
          post: result.post,
          run: result.run,
          postsAdded: result.postsAdded,
          categoriesCreated: result.categoriesCreated,
        },
        { status: 201, headers: apiJsonHeaders() },
      );
    }
    return redirectWithFlash(`/topics/${saved.slug}#cat-${result.post.categoryId}`, {
      notice: `Categorized @${result.post.authorHandle} into “${result.post.categoryId}”${result.categoriesCreated ? " (new category created)" : ""}.`,
    });
  } catch (error) {
    const msg = (error as Error).message;
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash(fallback, { error: msg });
  }
}

export async function handleRecategorizeTopic(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const fallback = `/topics/${slug}#workbench`;
  const body = await parseBody(request);
  const auth = requireAuthenticatedMutation(request, body, fallback);
  if (!auth.ok) return auth.response;

  const credential = resolveGatewayCredential(auth.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(fallback)}`, { error: msg });
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
      : redirectWithFlash("/", { error: msg });
  }

  try {
    const result = await recategorizeTopic({
      topic,
      model: body.model,
      credential,
      triggeredBy: auth.session.displayName,
      runner: deps.runner,
    });
    const saved = await store.saveTopic(result.topic);
    if (wantsJson(request)) {
      return Response.json(
        {
          ok: true,
          topic: saved,
          run: result.run,
          categoriesCreated: result.categoriesCreated,
          model: result.model,
        },
        { headers: apiJsonHeaders() },
      );
    }
    return redirectWithFlash(`/topics/${saved.slug}`, {
      notice: `Recategorized ${saved.posts.length} posts with ${result.model}${result.categoriesCreated ? ` (+${result.categoriesCreated} new categories)` : ""}.`,
    });
  } catch (error) {
    const msg = (error as Error).message;
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash(fallback, { error: msg });
  }
}

import {
  canMutateTopic,
  canWriteSharedStore,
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
  loadFreshSession,
  ownerModeStatus,
  resolveGatewayCredential,
  safeReturnTo,
  startVercelOAuth,
  toPublicSessionView,
  validateGatewayApiKeyFormat,
  verifyCsrfToken,
  verifyGatewayApiKeyAgainstGateway,
  verifyOwnerPasscode,
  type AuthSession,
  type ExchangeOAuthDeps,
  type VerifyGatewayApiKeyDeps,
} from "./auth.ts";
import { DEFAULT_MODEL } from "./config.ts";
import { loadData } from "./data.ts";
import { apiJsonHeaders, interactivePageHeaders } from "./headers.ts";
import { PLACEHOLDER_EDITORIAL, pageAt, renderSite } from "./render.ts";
import { listRounds, matchSitePath } from "./rounds.ts";
import { loadPage } from "./store.ts";
import {
  decorateAiConsciousnessHtml,
  renderAdvancedAuthPage,
  renderAuthPage,
  renderTopicIndexPage,
  renderTopicPage,
} from "./topic-render.ts";
import { getTopicStore, persistTopicDelta, type TopicStore } from "./topic-store.ts";
import { normalizeSlug, TOPIC_ACCENTS, type TopicAccent } from "./topics.ts";
import { exploreTopicOnX, insertXPostIntoTopic, recategorizeTopic, type GatewayRunner } from "./x-explorer.ts";

export interface HandlerDeps {
  readonly store?: TopicStore;
  readonly runner?: GatewayRunner;
  readonly oauthDeps?: ExchangeOAuthDeps;
  readonly verifyApiKey?: VerifyGatewayApiKeyDeps["verifyApiKey"];
  readonly gatewayFetchFn?: typeof fetch;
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

function withOptionalCookie(response: Response, cookie?: string): Response {
  if (!cookie) return response;
  const headers = new Headers(response.headers);
  headers.append("set-cookie", cookie);
  return new Response(response.body, { status: response.status, headers });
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

function mutationOriginRejected(request: Request): boolean {
  return !isSameOriginRequest(request, { requireOriginOrReferer: true });
}

async function loadHandlerSession(
  request: Request,
  deps: HandlerDeps,
): Promise<{ session: AuthSession | null; setCookie?: string; expired: boolean }> {
  const fresh = await loadFreshSession(request, deps.oauthDeps);
  if (fresh.status === "expired") {
    return { session: null, setCookie: clearSessionCookie(request), expired: true };
  }
  return {
    session: fresh.session,
    setCookie: fresh.refreshed && fresh.session ? encodeSessionCookie(fresh.session, request) : undefined,
    expired: false,
  };
}

async function requireAuthenticatedMutation(
  request: Request,
  body: Record<string, string>,
  fallbackRedirect: string,
  deps: HandlerDeps,
): Promise<{ ok: true; session: AuthSession; setCookie?: string } | { ok: false; response: Response }> {
  if (mutationOriginRejected(request)) {
    const msg = "Cross-origin mutation rejected.";
    return {
      ok: false,
      response: wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(fallbackRedirect, { error: msg }),
    };
  }

  const loaded = await loadHandlerSession(request, deps);
  if (loaded.expired || !loaded.session) {
    const msg = loaded.expired
      ? "Your Vercel sign-in expired. Please sign in again."
      : "Sign in is required to perform this action.";
    const response = wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 401, headers: apiJsonHeaders() })
      : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(fallbackRedirect)}`, { error: msg });
    return { ok: false, response: withOptionalCookie(response, loaded.setCookie) };
  }

  const csrfCandidate = body._csrf || request.headers.get("x-csrf-token");
  if (!verifyCsrfToken(loaded.session, csrfCandidate)) {
    const msg = "Invalid or missing CSRF token. Please reload the page and try again.";
    return {
      ok: false,
      response: withOptionalCookie(
        wantsJson(request)
          ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
          : redirectWithFlash(fallbackRedirect, { error: msg }),
        loaded.setCookie,
      ),
    };
  }

  return { ok: true, session: loaded.session, setCookie: loaded.setCookie };
}

function forbidWrite(request: Request, fallbackRedirect: string, msg: string, setCookie?: string): Response {
  const response = wantsJson(request)
    ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
    : redirectWithFlash(fallbackRedirect, { error: msg });
  return withOptionalCookie(response, setCookie);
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
  const [topics, data, loaded] = await Promise.all([store.listTopics(), loadData(null), loadHandlerSession(request, deps)]);
  const rounds = listRounds(data.discourse);
  const publicSession = toPublicSessionView(loaded.session);
  const csrfToken = loaded.session ? createCsrfToken(loaded.session) : undefined;
  const flash = flashFromUrl(request);

  const html = renderTopicIndexPage({
    topics,
    discourse: data.discourse,
    roundsCount: rounds.length,
    session: publicSession,
    csrfToken,
    flash,
  });

  const headers = new Headers(
    interactivePageHeaders({
      includeAnchorRedirect: true,
      includeFormScript: true,
      authenticated: publicSession.authenticated,
      noStore: Boolean(flash) || Boolean(loaded.setCookie),
    }),
  );
  if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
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
  const [allTopics, topic, loaded] = await Promise.all([store.listTopics(), store.getTopic(slug), loadHandlerSession(request, deps)]);
  if (!topic) {
    return new Response("Topic not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  const publicSession = toPublicSessionView(loaded.session);
  const csrfToken = loaded.session ? createCsrfToken(loaded.session) : undefined;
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
    const headers = new Headers(
      interactivePageHeaders({
        includeAnchorRedirect: true,
        includeFormScript: true,
        authenticated: publicSession.authenticated,
        noStore: Boolean(flash) || !base.rendered || Boolean(loaded.setCookie),
      }),
    );
    if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
    return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
  }

  const html = renderTopicPage({
    topic,
    allTopics,
    session: publicSession,
    csrfToken,
    flash,
  });
  const headers = new Headers(
    interactivePageHeaders({
      includeAnchorRedirect: false,
      includeFormScript: true,
      authenticated: publicSession.authenticated,
      noStore: Boolean(flash) || Boolean(loaded.setCookie),
    }),
  );
  if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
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
  const [allTopics, loaded] = await Promise.all([store.listTopics(), loadHandlerSession(request, deps)]);
  const publicSession = toPublicSessionView(loaded.session);
  const csrfToken = loaded.session ? createCsrfToken(loaded.session) : undefined;

  const html = decorateAiConsciousnessHtml({
    baseHtml: base.html,
    allTopics,
    currentPath: sitePath,
    session: publicSession,
    csrfToken,
    includeWorkbench: false,
  });
  const headers = new Headers(
    interactivePageHeaders({
      includeAnchorRedirect: false,
      includeFormScript: false,
      authenticated: publicSession.authenticated,
      noStore: !base.rendered || Boolean(loaded.setCookie),
    }),
  );
  if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
  return method === "HEAD" ? new Response(null, { headers }) : new Response(html, { headers });
}

// ---------------------------------------------------------------------------
// Auth routes
// ---------------------------------------------------------------------------

function readReturnTo(url: URL): string {
  return safeReturnTo(url.searchParams.get("returnTo") ?? url.searchParams.get("next"));
}

async function renderAuthRoute(
  request: Request,
  renderer: typeof renderAuthPage,
  deps: HandlerDeps = {},
): Promise<Response> {
  const store = deps.store ?? getTopicStore();
  const [allTopics, loaded] = await Promise.all([store.listTopics(), loadHandlerSession(request, deps)]);
  const publicSession = toPublicSessionView(loaded.session);
  const csrfToken = loaded.session ? createCsrfToken(loaded.session) : undefined;
  const u = new URL(request.url);
  const returnTo = readReturnTo(u);
  const oauth = getVercelOAuthConfig();

  const html = renderer({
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
  const headers = new Headers(
    interactivePageHeaders({
      includeFormScript: true,
      authenticated: publicSession.authenticated,
      noStore: true,
    }),
  );
  if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
  return new Response(html, { headers });
}

export async function handleAuthPage(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  return renderAuthRoute(request, renderAuthPage, deps);
}

export async function handleAdvancedAuthPage(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  return renderAuthRoute(request, renderAdvancedAuthPage, deps);
}

export async function handleSessionJson(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  const loaded = await loadHandlerSession(request, deps);
  const pub = toPublicSessionView(loaded.session);
  const oauth = getVercelOAuthConfig();
  const headers = new Headers(apiJsonHeaders());
  if (loaded.setCookie) headers.append("set-cookie", loaded.setCookie);
  return Response.json(
    {
      ...pub,
      expired: loaded.expired || undefined,
      providers: {
        vercelOAuth: oauth.enabled,
        byoApiKey: true,
        ownerMode: ownerModeStatus().enabled,
      },
    },
    { headers },
  );
}

export async function handleApiKeySignIn(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  if (mutationOriginRejected(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-in rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo || body.next);
  const advancedAuthRedirect = `/auth/advanced?returnTo=${encodeURIComponent(returnTo)}`;
  if (!isSessionEncryptionConfigured()) {
    const msg = "SESSION_SECRET must be configured in production before signing in.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 503, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error: msg });
  }

  const check = validateGatewayApiKeyFormat(body.apiKey ?? "");
  if (!check.ok) {
    return wantsJson(request)
      ? Response.json({ ok: false, error: check.error }, { status: 400, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error: check.error });
  }

  const verified = await verifyGatewayApiKeyAgainstGateway(check.key, body.teamIdOrSlug, {
    fetchFn: deps.gatewayFetchFn,
    verifyApiKey: deps.verifyApiKey,
  });
  if (!verified.ok) {
    const status = verified.status ?? 401;
    const error = verified.error ?? "Vercel AI Gateway rejected this API key.";
    return wantsJson(request)
      ? Response.json({ ok: false, error }, { status, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error });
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
  if (mutationOriginRejected(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-in rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo || body.next);
  const advancedAuthRedirect = `/auth/advanced?returnTo=${encodeURIComponent(returnTo)}`;
  const status = ownerModeStatus();

  if (!status.enabled) {
    const msg = "Owner mode is not enabled on this deployment.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error: msg });
  }

  if (!isSessionEncryptionConfigured()) {
    const msg = "SESSION_SECRET must be configured in production before signing in.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 503, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error: msg });
  }

  if (!verifyOwnerPasscode(body.passcode ?? "")) {
    const msg = "Invalid owner passcode.";
    return wantsJson(request)
      ? Response.json({ ok: false, error: msg }, { status: 401, headers: apiJsonHeaders() })
      : redirectWithFlash(advancedAuthRedirect, { error: msg });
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
  const returnTo = readReturnTo(u);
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

export async function handleLogout(request: Request, deps: HandlerDeps = {}): Promise<Response> {
  if (mutationOriginRejected(request)) {
    return Response.json({ ok: false, error: "Cross-origin sign-out rejected." }, { status: 403, headers: apiJsonHeaders() });
  }
  const body = await parseBody(request);
  const returnTo = safeReturnTo(body.returnTo || body.next);
  const loaded = await loadHandlerSession(request, deps);
  if (loaded.session) {
    const csrfCandidate = body._csrf || request.headers.get("x-csrf-token");
    if (!verifyCsrfToken(loaded.session, csrfCandidate)) {
      const msg = "Invalid or missing CSRF token. Please reload the page and try again.";
      return wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(returnTo, { error: msg });
    }
  }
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
  const auth = await requireAuthenticatedMutation(request, body, "/", deps);
  if (!auth.ok) return auth.response;
  if (!canWriteSharedStore(auth.session)) {
    return forbidWrite(request, "/", "Only Owner Mode or an allow-listed editor can create topics.", auth.setCookie);
  }

  const title = (body.title ?? "").trim();
  const subtitle = (body.subtitle ?? "").trim();
  const description = (body.description ?? "").trim();
  if (title.length < 2 || subtitle.length < 4 || description.length < 8) {
    const msg = "Title, subtitle, and description are required.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
        : redirectWithFlash("/#new-topic", { error: msg }),
      auth.setCookie,
    );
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
      return withOptionalCookie(Response.json({ ok: true, topic: created }, { status: 201, headers: apiJsonHeaders() }), auth.setCookie);
    }
    return redirectWithFlash(
      `/topics/${created.slug}`,
      { notice: `Created topic “${created.title}”. Run live X exploration or insert an X post to populate it.` },
      auth.setCookie ? { "set-cookie": auth.setCookie } : undefined,
    );
  } catch (error) {
    const msg = (error as Error).message;
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
        : redirectWithFlash("/#new-topic", { error: msg }),
      auth.setCookie,
    );
  }
}

async function requireTopicMutation(
  request: Request,
  slug: string,
  deps: HandlerDeps,
): Promise<
  | { ok: true; session: AuthSession; setCookie?: string; body: Record<string, string>; fallback: string }
  | { ok: false; response: Response }
> {
  const fallback = `/topics/${slug}#workbench`;
  const body = await parseBody(request);
  const auth = await requireAuthenticatedMutation(request, body, fallback, deps);
  if (!auth.ok) return auth;
  if (!canMutateTopic(auth.session, slug)) {
    const msg =
      slug === "ai-consciousness"
        ? "The AI Consciousness topic is read-only except in Owner Mode."
        : "Only Owner Mode or an allow-listed editor can update shared topics.";
    return { ok: false, response: forbidWrite(request, fallback, msg, auth.setCookie) };
  }
  return { ok: true, session: auth.session, setCookie: auth.setCookie, body, fallback };
}

export async function handleExploreTopic(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const gate = await requireTopicMutation(request, slug, deps);
  if (!gate.ok) return gate.response;

  const credential = resolveGatewayCredential(gate.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session. Sign in with an AI Gateway key or Vercel OAuth.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(gate.fallback)}`, { error: msg }),
      gate.setCookie,
    );
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
        : redirectWithFlash("/", { error: msg }),
      gate.setCookie,
    );
  }

  try {
    const result = await exploreTopicOnX({
      topic,
      model: gate.body.model,
      focusQuery: gate.body.focusQuery,
      fromDate: gate.body.fromDate || undefined,
      toDate: gate.body.toDate || undefined,
      credential,
      triggeredBy: gate.session.displayName,
      runner: deps.runner,
    });
    const saved = await persistTopicDelta(store, slug, {
      newCategories: result.newCategories,
      newPosts: result.newPosts,
      editorialSynthesis: result.editorialSynthesis,
      run: result.run,
    });
    if (wantsJson(request)) {
      return withOptionalCookie(
        Response.json(
          {
            ok: true,
            topic: saved.topic,
            run: result.run,
            postsAdded: saved.postsAdded,
            categoriesCreated: saved.categoriesCreated,
            sourcesCount: result.sourcesCount,
            model: result.model,
          },
          { headers: apiJsonHeaders() },
        ),
        gate.setCookie,
      );
    }
    return redirectWithFlash(
      `/topics/${saved.topic.slug}`,
      {
        notice: `X exploration complete (${result.model}): added ${saved.postsAdded} post${saved.postsAdded === 1 ? "" : "s"}, created ${saved.categoriesCreated} new categor${saved.categoriesCreated === 1 ? "y" : "ies"} (${result.sourcesCount} X citations).`,
      },
      gate.setCookie ? { "set-cookie": gate.setCookie } : undefined,
    );
  } catch (error) {
    const msg = `Exploration failed: ${(error as Error).message}`;
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 502, headers: apiJsonHeaders() })
        : redirectWithFlash(gate.fallback, { error: msg }),
      gate.setCookie,
    );
  }
}

export async function handleInsertPost(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const gate = await requireTopicMutation(request, slug, deps);
  if (!gate.ok) return gate.response;

  const credential = resolveGatewayCredential(gate.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(gate.fallback)}`, { error: msg }),
      gate.setCookie,
    );
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
        : redirectWithFlash("/", { error: msg }),
      gate.setCookie,
    );
  }

  try {
    const result = await insertXPostIntoTopic({
      topic,
      postUrlOrId: gate.body.postUrl ?? gate.body.postUrlOrId ?? "",
      userNote: gate.body.userNote,
      categoryHint: gate.body.categoryHint,
      model: gate.body.model,
      credential,
      triggeredBy: gate.session.displayName,
      runner: deps.runner,
    });
    const saved = await persistTopicDelta(store, slug, {
      newCategories: result.newCategories,
      newPosts: result.newPosts,
      run: result.run,
    });
    const inserted = saved.topic.posts.find((p) => p.id === result.post.id) ?? result.post;
    if (wantsJson(request)) {
      return withOptionalCookie(
        Response.json(
          {
            ok: true,
            topic: saved.topic,
            post: inserted,
            run: result.run,
            postsAdded: saved.postsAdded,
            categoriesCreated: saved.categoriesCreated,
          },
          { status: 201, headers: apiJsonHeaders() },
        ),
        gate.setCookie,
      );
    }
    return redirectWithFlash(
      `/topics/${saved.topic.slug}#cat-${inserted.categoryId}`,
      {
        notice: `Categorized @${inserted.authorHandle} into “${inserted.categoryId}”${saved.categoriesCreated ? " (new category created)" : ""}.`,
      },
      gate.setCookie ? { "set-cookie": gate.setCookie } : undefined,
    );
  } catch (error) {
    const msg = (error as Error).message;
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
        : redirectWithFlash(gate.fallback, { error: msg }),
      gate.setCookie,
    );
  }
}

export async function handleRecategorizeTopic(request: Request, rawSlug: string, deps: HandlerDeps = {}): Promise<Response> {
  const slug = normalizeSlug(rawSlug);
  const gate = await requireTopicMutation(request, slug, deps);
  if (!gate.ok) return gate.response;

  const credential = resolveGatewayCredential(gate.session);
  if (!credential) {
    const msg = "No Vercel AI Gateway credential is active for your session.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 403, headers: apiJsonHeaders() })
        : redirectWithFlash(`/auth?returnTo=${encodeURIComponent(gate.fallback)}`, { error: msg }),
      gate.setCookie,
    );
  }

  const store = deps.store ?? getTopicStore();
  const topic = await store.getTopic(slug);
  if (!topic) {
    const msg = "Topic not found.";
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 404, headers: apiJsonHeaders() })
        : redirectWithFlash("/", { error: msg }),
      gate.setCookie,
    );
  }

  try {
    const result = await recategorizeTopic({
      topic,
      model: gate.body.model,
      credential,
      triggeredBy: gate.session.displayName,
      runner: deps.runner,
    });
    const saved = await persistTopicDelta(store, slug, {
      newCategories: result.newCategories,
      postPatches: result.postPatches,
      editorialSynthesis: result.editorialSynthesis,
      run: result.run,
    });
    if (wantsJson(request)) {
      return withOptionalCookie(
        Response.json(
          {
            ok: true,
            topic: saved.topic,
            run: result.run,
            categoriesCreated: saved.categoriesCreated,
            postsRecategorized: result.postPatches?.length ?? 0,
            model: result.model,
          },
          { headers: apiJsonHeaders() },
        ),
        gate.setCookie,
      );
    }
    return redirectWithFlash(
      `/topics/${saved.topic.slug}`,
      {
        notice: `Recategorized ${result.postPatches?.length ?? 0} of ${saved.topic.posts.length} posts with ${result.model}${saved.categoriesCreated ? ` (+${saved.categoriesCreated} new categories)` : ""}.`,
      },
      gate.setCookie ? { "set-cookie": gate.setCookie } : undefined,
    );
  } catch (error) {
    const msg = (error as Error).message;
    return withOptionalCookie(
      wantsJson(request)
        ? Response.json({ ok: false, error: msg }, { status: 400, headers: apiJsonHeaders() })
        : redirectWithFlash(gate.fallback, { error: msg }),
      gate.setCookie,
    );
  }
}

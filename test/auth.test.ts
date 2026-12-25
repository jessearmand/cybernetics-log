import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  canMutateTopic,
  createApiKeySession,
  createCsrfToken,
  createOwnerSession,
  encodeSessionCookie,
  getVercelOAuthConfig,
  loadFreshSession,
  readSessionFromRequest,
  resolveGatewayCredential,
  toPublicSessionView,
  validateGatewayApiKeyFormat,
  verifyCsrfToken,
} from "../agent/lib/auth.ts";
import {
  handleAdvancedAuthPage,
  handleApiKeySignIn,
  handleAuthPage,
  handleCreateTopic,
  handleExploreTopic,
  handleLogout,
  handleOwnerSignIn,
  handleSessionJson,
  handleVercelOAuthCallback,
  handleVercelOAuthStart,
} from "../agent/lib/http-handlers.ts";
import { formSubmitScriptHash } from "../agent/lib/topic-render.ts";
import { createMemoryTopicStore } from "../agent/lib/topic-store.ts";

const savedEnv = { ...process.env };
const acceptGatewayKey = { verifyApiKey: async () => true };

beforeEach(() => {
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-chars-long";
  delete process.env.VERCEL;
  delete process.env.VERCEL_OAUTH_CLIENT_ID;
  delete process.env.VERCEL_OAUTH_CLIENT_SECRET;
  delete process.env.VERCEL_APP_CLIENT_ID;
  delete process.env.NEXT_PUBLIC_VERCEL_APP_CLIENT_ID;
  delete process.env.VERCEL_APP_CLIENT_SECRET;
  delete process.env.VERCEL_CLIENT_ID;
  delete process.env.VERCEL_CLIENT_SECRET;
  delete process.env.VERCEL_OAUTH_SCOPES;
  delete process.env.OWNER_PASSCODE;
  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.VERCEL_OIDC_TOKEN;
  delete process.env.EVE_DEV;
  delete process.env.ALLOWED_EDITOR_EMAILS;
  delete process.env.ALLOWED_VERCEL_USER_IDS;
  delete process.env.PUBLIC_ORIGIN;
  delete process.env.OWNER_MODE_DEV_ENABLED;
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

function extractCookieValue(setCookie: string): string {
  return setCookie.split(";")[0]!;
}

function ownerCookieAndCsrf() {
  const session = createOwnerSession("Owner");
  return {
    session,
    cookie: encodeSessionCookie(session).split(";")[0]!,
    csrf: createCsrfToken(session),
  };
}

test("auth: BYO AI Gateway key encrypts in httpOnly cookie and never leaks in response or public view", async () => {
  const secretKey = "vck_live_super_secret_gateway_key_99999";
  const req = new Request("http://localhost:2000/auth/api-key", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:2000",
    },
    body: JSON.stringify({ apiKey: secretKey, displayName: "Jesse" }),
  });

  const res = await handleApiKeySignIn(req, acceptGatewayKey);
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /clog_session=v1\./);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.ok(!setCookie.includes(secretKey), "raw key must never appear in cookie");

  const bodyText = await res.text();
  assert.ok(!bodyText.includes(secretKey), "raw key must never appear in JSON body");
  const json = JSON.parse(bodyText);
  assert.equal(json.ok, true);
  assert.equal(json.session.authenticated, true);
  assert.equal(json.session.mode, "user-api-key");
  assert.equal(json.session.credentialSource, "user-api-key");
  assert.equal(json.session.hasGatewayCredential, true);
  assert.equal(json.session.canWriteSharedStore, false);

  // Reading the cookie back recovers the encrypted gateway token server-side
  const authedReq = new Request("http://localhost:2000/api/auth/session", {
    headers: { cookie: extractCookieValue(setCookie) },
  });
  const session = readSessionFromRequest(authedReq);
  assert.ok(session);
  const cred = resolveGatewayCredential(session);
  assert.equal(cred?.apiKey, secretKey);
  assert.equal(cred?.source, "user-api-key");

  // Tampered cookie is rejected
  const tamperedCookie = extractCookieValue(setCookie).replace(/\.[^.]+$/, ".tamperedciphertext");
  const tamperedSession = readSessionFromRequest(new Request("http://localhost:2000/", { headers: { cookie: tamperedCookie } }));
  assert.equal(tamperedSession, null);

  // Public session endpoint never exposes secret
  const sessRes = await handleSessionJson(authedReq);
  const sessText = await sessRes.text();
  assert.ok(!sessText.includes(secretKey));
  assert.equal(JSON.parse(sessText).displayName, "Jesse");
});

test("auth: API key validation rejects empty, short, or whitespace keys", () => {
  assert.equal(validateGatewayApiKeyFormat("").ok, false);
  assert.equal(validateGatewayApiKeyFormat("short").ok, false);
  assert.equal(validateGatewayApiKeyFormat("vck_has space_12345").ok, false);
  assert.equal(validateGatewayApiKeyFormat("vck_valid_key_123456").ok, true);
});

test("auth: unverified BYO AI Gateway key is rejected before a session is issued", async () => {
  const res = await handleApiKeySignIn(
    new Request("http://localhost:2000/auth/api-key", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000" },
      body: JSON.stringify({ apiKey: "vck_invalid_but_long_enough" }),
    }),
    { verifyApiKey: async () => false },
  );
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);
  const json = await res.json();
  assert.equal(json.ok, false);
  assert.match(json.error, /rejected this API key/i);
});

test("auth: Owner mode requires timing-safe OWNER_PASSCODE and uses deployment fallback", async () => {
  process.env.OWNER_PASSCODE = "owner-secret-pass-42";
  process.env.AI_GATEWAY_API_KEY = "vck_deployment_owner_key_123456";

  const badReq = new Request("http://localhost:2000/auth/owner", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:2000" },
    body: JSON.stringify({ passcode: "wrong-pass" }),
  });
  const badRes = await handleOwnerSignIn(badReq);
  assert.equal(badRes.status, 401);

  const goodReq = new Request("http://localhost:2000/auth/owner", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:2000" },
    body: JSON.stringify({ passcode: "owner-secret-pass-42" }),
  });
  const goodRes = await handleOwnerSignIn(goodReq);
  assert.equal(goodRes.status, 200);
  const setCookie = goodRes.headers.get("set-cookie") ?? "";
  const session = readSessionFromRequest(new Request("http://localhost:2000/", { headers: { cookie: extractCookieValue(setCookie) } }));
  assert.ok(session);
  assert.equal(session.mode, "owner");
  assert.equal(session.gatewayToken, undefined);

  const cred = resolveGatewayCredential(session);
  assert.ok(cred);
  assert.equal(cred.source, "deployment-fallback");
  assert.equal(cred.apiKey, undefined);
});

test("auth: passcode-less Owner Mode is impossible on Vercel or production even if EVE_DEV=1", async () => {
  process.env.EVE_DEV = "1";
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-chars-long";

  process.env.VERCEL = "1";
  const vercelRes = await handleOwnerSignIn(
    new Request("https://log.example.com/auth/owner", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://log.example.com" },
      body: JSON.stringify({ passcode: "" }),
    }),
  );
  assert.equal(vercelRes.status, 403);

  delete process.env.VERCEL;
  process.env.NODE_ENV = "production";
  const prodRes = await handleOwnerSignIn(
    new Request("https://log.example.com/auth/owner", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://log.example.com" },
      body: JSON.stringify({ passcode: "" }),
    }),
  );
  assert.equal(prodRes.status, 403);
});

test("auth: Sign in with Vercel OAuth 2.0 + PKCE start and callback flow", async () => {
  process.env.VERCEL_OAUTH_CLIENT_ID = "cl_vercel_test";
  process.env.VERCEL_OAUTH_CLIENT_SECRET = "sec_vercel_test";
  process.env.VERCEL_OAUTH_SCOPES = "openid profile email ai-gateway:use";

  const cfg = getVercelOAuthConfig();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.scopes, "openid profile email ai-gateway:use");

  const startRes = handleVercelOAuthStart(new Request("https://log.example.com/auth/vercel/start?returnTo=%2Ftopics%2Fjepa"));
  assert.equal(startRes.status, 302);
  const loc = new URL(startRes.headers.get("location")!);
  assert.equal(loc.origin + loc.pathname, "https://vercel.com/oauth/authorize");
  assert.equal(loc.searchParams.get("client_id"), "cl_vercel_test");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.equal(loc.searchParams.get("scope"), "openid profile email ai-gateway:use");
  const state = loc.searchParams.get("state")!;
  const nonce = loc.searchParams.get("nonce")!;
  assert.ok(state && nonce);

  const txCookie = extractCookieValue(startRes.headers.get("set-cookie")!);
  assert.match(txCookie, /^clog_oauth_tx=v1\./);

  // Mock Vercel token + userinfo endpoints
  let capturedVerifier = "";
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/login/oauth/token")) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      capturedVerifier = form.get("code_verifier") ?? "";
      const idPayload = Buffer.from(JSON.stringify({ sub: "usr_123", nonce, name: "Jesse Armand", email: "jesse@example.com" })).toString("base64url");
      return Response.json({
        access_token: "vercel_oauth_access_tok_abc",
        refresh_token: "vercel_oauth_refresh_tok_xyz",
        expires_in: 3600,
        id_token: `hdr.${idPayload}.sig`,
      });
    }
    if (url.includes("/login/oauth/userinfo")) {
      return Response.json({ sub: "usr_123", name: "Jesse Armand", email: "jesse@example.com" });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const cbReq = new Request(`https://log.example.com/auth/vercel/callback?code=auth_code_99&state=${encodeURIComponent(state)}`, {
    headers: { cookie: txCookie },
  });
  const cbRes = await handleVercelOAuthCallback(cbReq, { oauthDeps: { fetchFn: mockFetch } });
  assert.equal(cbRes.status, 303);
  assert.match(cbRes.headers.get("location") ?? "", /^\/topics\/jepa\?notice=/);
  assert.ok(capturedVerifier && capturedVerifier.length >= 32, "PKCE code_verifier was sent to token endpoint");

  const cookies = cbRes.headers.getSetCookie();
  const sessionCookie = cookies.find((c) => c.startsWith("clog_session="))!;
  assert.ok(sessionCookie);
  assert.match(sessionCookie, /Secure/);

  const session = readSessionFromRequest(new Request("https://log.example.com/", { headers: { cookie: extractCookieValue(sessionCookie) } }));
  assert.ok(session);
  assert.equal(session.mode, "vercel-oauth");
  assert.equal(session.displayName, "Jesse Armand");
  assert.equal(session.email, "jesse@example.com");
  const cred = resolveGatewayCredential(session);
  assert.equal(cred?.apiKey, "vercel_oauth_access_tok_abc");
  assert.equal(cred?.source, "vercel-oauth");

  // State mismatch must be rejected
  const badStateReq = new Request(`https://log.example.com/auth/vercel/callback?code=auth_code_99&state=wrong-state`, {
    headers: { cookie: txCookie },
  });
  const badStateRes = await handleVercelOAuthCallback(badStateReq, { oauthDeps: { fetchFn: mockFetch } });
  assert.equal(badStateRes.status, 303);
  assert.match(badStateRes.headers.get("location") ?? "", /error=OAuth\+state\+mismatch/);
});

test("auth: editor email requires verification for that address and OAuth subject", async () => {
  process.env.VERCEL_OAUTH_CLIENT_ID = "cl_test";
  process.env.VERCEL_OAUTH_CLIENT_SECRET = "sec_test";
  const email = "editor@example.com";
  process.env.ALLOWED_EDITOR_EMAILS = email;
  const sub = "usr_editor";
  const origin = "https://log.example.com";
  const cases = [
    [{ email }, {}, false],
    [{ email, email_verified: false }, {}, false],
    [{ email, email_verified: "true" }, {}, false],
    [{ email, email_verified: true }, { email }, true],
    [{ email, email_verified: true }, { email, email_verified: false }, false],
    [{ email: "other@example.com", email_verified: true }, { email }, false],
    [{}, { email, email_verified: true }, true],
    [{}, { sub: "unrelated", email, email_verified: true }, false],
  ] as const;
  for (const [claims, profile, allowed] of cases) {
    const start = handleVercelOAuthStart(new Request(`${origin}/auth/vercel/start`));
    const params = new URL(start.headers.get("location")!).searchParams;
    const cookie = extractCookieValue(start.headers.get("set-cookie")!);
    const payload = Buffer.from(JSON.stringify({ sub, nonce: params.get("nonce"), ...claims })).toString("base64url");
    const request = new Request(`${origin}/auth/vercel/callback?code=test&state=${params.get("state")}`, { headers: { cookie } });
    const response = await handleVercelOAuthCallback(request, {
      oauthDeps: {
        fetchFn: async (url) => String(url).endsWith("/token")
          ? Response.json({ access_token: "test", id_token: `hdr.${payload}.sig` })
          : Response.json({ sub, ...profile }),
      },
    });
    const issued = response.headers.getSetCookie().find((value) => value.startsWith("clog_session="));
    assert.ok(issued);
    const session = readSessionFromRequest(new Request(origin, { headers: { cookie: extractCookieValue(issued) } }));
    assert.ok(session);
    assert.equal(canMutateTopic(session, "jepa"), allowed, JSON.stringify({ claims, profile }));
    assert.equal(canMutateTopic(session, "ai-consciousness"), false);
    process.env.ALLOWED_VERCEL_USER_IDS = sub;
    assert.equal(canMutateTopic(session, "jepa"), true);
    delete process.env.ALLOWED_VERCEL_USER_IDS;
  }
});

test("auth: OAuth callback rejects an id_token that is missing nonce", async () => {
  process.env.VERCEL_OAUTH_CLIENT_ID = "cl_vercel_test";
  process.env.VERCEL_OAUTH_CLIENT_SECRET = "sec_vercel_test";

  const startRes = handleVercelOAuthStart(new Request("https://log.example.com/auth/vercel/start"));
  const loc = new URL(startRes.headers.get("location")!);
  const state = loc.searchParams.get("state")!;
  const txCookie = extractCookieValue(startRes.headers.get("set-cookie")!);

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/login/oauth/token")) {
      const idPayload = Buffer.from(JSON.stringify({ sub: "usr_123", name: "No Nonce" })).toString("base64url");
      return Response.json({
        access_token: "vercel_oauth_access_tok_abc",
        refresh_token: "vercel_oauth_refresh_tok_xyz",
        expires_in: 3600,
        id_token: `hdr.${idPayload}.sig`,
      });
    }
    return Response.json({ sub: "usr_123" });
  }) as typeof fetch;

  const cbRes = await handleVercelOAuthCallback(
    new Request(`https://log.example.com/auth/vercel/callback?code=auth_code_99&state=${encodeURIComponent(state)}`, {
      headers: { cookie: txCookie },
    }),
    { oauthDeps: { fetchFn: mockFetch } },
  );
  assert.equal(cbRes.status, 303);
  assert.match(cbRes.headers.get("location") ?? "", /error=OAuth\+nonce\+missing/);
  assert.equal(
    cbRes.headers.getSetCookie().some((c) => c.startsWith("clog_session=")),
    false,
  );
});

test("auth: CSRF tokens bind to session, cross-origin sign-in is rejected, and logout clears cookie", async () => {
  const s1 = createApiKeySession({ apiKey: "vck_one_1234567890", displayName: "One" });
  const s2 = createApiKeySession({ apiKey: "vck_two_1234567890", displayName: "Two" });
  const t1 = createCsrfToken(s1);
  assert.equal(verifyCsrfToken(s1, t1), true);
  assert.equal(verifyCsrfToken(s2, t1), false);
  assert.equal(verifyCsrfToken(s1, "wrong"), false);

  const xOrigin = await handleApiKeySignIn(
    new Request("http://localhost:2000/auth/api-key", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ apiKey: "vck_valid_key_123456" }),
    }),
    acceptGatewayKey,
  );
  assert.equal(xOrigin.status, 403);

  const logoutRes = await handleLogout(
    new Request("http://localhost:2000/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000" },
      body: "{}",
    }),
  );
  assert.equal(logoutRes.status, 200);
  assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
});

test("auth: forged x-forwarded-host cannot satisfy Origin checks", async () => {
  const { cookie, csrf } = ownerCookieAndCsrf();
  const store = createMemoryTopicStore();
  const res = await handleCreateTopic(
    new Request("http://localhost:2000/api/topics", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
        host: "localhost:2000",
        "x-forwarded-host": "evil.example",
        cookie,
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({
        title: "Forged Host",
        subtitle: "Should not be created",
        description: "Origin must match Host, not a spoofed forwarded host.",
      }),
    }),
    { store },
  );
  assert.equal(res.status, 403);
  assert.equal(await store.getTopic("forged-host"), null);
});

test("auth: JSON mutations without a CSRF token are rejected", async () => {
  const { cookie } = ownerCookieAndCsrf();
  const store = createMemoryTopicStore();
  const res = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "jepa",
    { store },
  );
  assert.equal(res.status, 403);
  const json = await res.json();
  assert.match(json.error, /CSRF/i);
});

test("auth: mutation requests missing both Origin and Referer are rejected", async () => {
  const { cookie, csrf } = ownerCookieAndCsrf();
  const store = createMemoryTopicStore();
  const res = await handleCreateTopic(
    new Request("http://localhost:2000/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({
        title: "No Origin",
        subtitle: "Missing origin header",
        description: "Mutations must include Origin or Referer.",
      }),
    }),
    { store },
  );
  assert.equal(res.status, 403);
});

test("auth: expired OAuth access tokens refresh when a refresh token is present", async () => {
  process.env.VERCEL_OAUTH_CLIENT_ID = "cl_vercel_test";
  process.env.VERCEL_OAUTH_CLIENT_SECRET = "sec_vercel_test";
  process.env.ALLOWED_EDITOR_EMAILS = "editor@example.com";

  const now = Date.now();
  const expiredSession = {
    mode: "vercel-oauth" as const,
    userId: "vercel:usr_editor",
    displayName: "Editor",
    email: "editor@example.com",
    emailVerified: true,
    gatewayToken: "expired_access_token",
    refreshToken: "refresh_token_abc",
    tokenExpiresAt: now - 5_000,
    issuedAt: now - 10_000,
    expiresAt: now + 60_000,
  };
  const cookie = encodeSessionCookie(expiredSession).split(";")[0]!;
  const csrf = createCsrfToken(expiredSession);

  let refreshCalls = 0;
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/login/oauth/token")) {
      refreshCalls += 1;
      const form = new URLSearchParams(String(init?.body ?? ""));
      assert.equal(form.get("grant_type"), "refresh_token");
      assert.equal(form.get("refresh_token"), "refresh_token_abc");
      return Response.json({
        access_token: "fresh_access_token",
        refresh_token: "refresh_token_rotated",
        expires_in: 3600,
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const store = createMemoryTopicStore();
  const res = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:2000",
        cookie,
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "jepa",
    {
      store,
      oauthDeps: { fetchFn: mockFetch },
      runner: {
        async runXSearch(params) {
          assert.equal(params.credential.apiKey, "fresh_access_token");
          return { model: params.model, toolResultsCount: 0, sources: [], text: "no posts" };
        },
        async runCategorization() {
          return { newCategories: [], posts: [] };
        },
      },
    },
  );
  assert.equal(res.status, 200);
  assert.equal(refreshCalls, 1);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /clog_session=v1\./);
  const refreshed = readSessionFromRequest(new Request("http://localhost:2000/", { headers: { cookie: extractCookieValue(setCookie) } }));
  assert.equal(refreshed?.gatewayToken, "fresh_access_token");
  assert.equal(refreshed?.refreshToken, "refresh_token_rotated");
});

test("auth: expired OAuth tokens without a usable refresh are rejected", async () => {
  process.env.VERCEL_OAUTH_CLIENT_ID = "cl_vercel_test";
  process.env.VERCEL_OAUTH_CLIENT_SECRET = "sec_vercel_test";

  const now = Date.now();
  const expiredNoRefresh = {
    mode: "vercel-oauth" as const,
    userId: "vercel:usr_editor",
    displayName: "Editor",
    email: "editor@example.com",
    gatewayToken: "expired_access_token",
    tokenExpiresAt: now - 5_000,
    issuedAt: now - 10_000,
    expiresAt: now + 60_000,
  };
  const cookie = encodeSessionCookie(expiredNoRefresh).split(";")[0]!;
  const csrf = createCsrfToken(expiredNoRefresh);
  const store = createMemoryTopicStore();

  const res = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:2000",
        cookie,
        "x-csrf-token": csrf,
      },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "jepa",
    { store },
  );
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /expired/i);
  assert.match(res.headers.get("set-cookie") ?? "", /Max-Age=0/);

  const failedRefresh = await loadFreshSession(
    new Request("http://localhost:2000/", {
      headers: {
        cookie: encodeSessionCookie({ ...expiredNoRefresh, refreshToken: "refresh_token_abc" }).split(";")[0]!,
      },
    }),
    {
      fetchFn: (async () => new Response("nope", { status: 401 })) as typeof fetch,
    },
  );
  assert.equal(failedRefresh.status, "expired");
});

test("auth: /auth page shows Vercel OAuth and a single button with intro to /auth/advanced (without inline forms)", async () => {
  process.env.OWNER_PASSCODE = "owner-secret-pass-42";
  const store = createMemoryTopicStore();
  const res = await handleAuthPage(new Request("http://localhost:2000/auth?returnTo=%2Ftopics%2Fjepa"), { store });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Sign in with Vercel/);
  assert.match(html, /Continue with Vercel/);
  assert.match(html, /<button type="button" disabled>Continue with Vercel<\/button>/);
  assert.doesNotMatch(html, /class="secondary"[^>]*>Continue with Vercel/);
  assert.match(html, /<a class="btn" href="\/auth\?returnTo=%2Fauth">Sign in<\/a>/);
  assert.match(html, /personal Vercel AI Gateway API key/);
  assert.match(html, /site owner passcode/);
  assert.match(
    html,
    /<a class="btn" href="\/auth\/advanced\?returnTo=%2Ftopics%2Fjepa">Sign in to AI gateway \/ as Owner<\/a>/,
  );
  assert.doesNotMatch(html, /class="btn secondary"[^>]*>Sign in to AI gateway \/ as Owner/);
  assert.doesNotMatch(html, /action="\/auth\/api-key"/);
  assert.doesNotMatch(html, /action="\/auth\/owner"/);
  assert.doesNotMatch(html, /Sign in with API key/);
  assert.doesNotMatch(html, /Sign in as Owner/);
  assert.doesNotMatch(html, /OAuth 2\.0|PKCE|AES-256-GCM|HKDF|VERCEL_OAUTH_CLIENT_ID/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(toPublicSessionView(null).authenticated, false);

  // Also preserves ?next=... as an alias for returnTo
  const nextRes = await handleAuthPage(new Request("http://localhost:2000/auth?next=%2Ftopics%2Fai-consciousness"), { store });
  const nextHtml = await nextRes.text();
  assert.match(
    nextHtml,
    /<a class="btn" href="\/auth\/advanced\?returnTo=%2Ftopics%2Fai-consciousness">Sign in to AI gateway \/ as Owner<\/a>/,
  );

  // Supports Vercel's official Sign in with Vercel env var names and defaults to offline_access
  process.env.NEXT_PUBLIC_VERCEL_APP_CLIENT_ID = "cl_app_official";
  process.env.VERCEL_APP_CLIENT_SECRET = "sec_app_official";
  const cfg = getVercelOAuthConfig();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.clientId, "cl_app_official");
  assert.match(cfg.scopes, /\boffline_access\b/);

  const enabledRes = await handleAuthPage(new Request("http://localhost:2000/auth?returnTo=%2Ftopics%2Fjepa"), { store });
  const enabledHtml = await enabledRes.text();
  assert.match(enabledHtml, /href="\/auth\/vercel\/start\?returnTo=%2Ftopics%2Fjepa"/);
  assert.match(enabledHtml, /<a class="btn" href="\/auth\/vercel\/start\?returnTo=%2Ftopics%2Fjepa">Continue with Vercel<\/a>/);
  assert.doesNotMatch(enabledHtml, /Not enabled on this deployment yet/);
});

test("auth: /auth/advanced renders API key and Owner forms, respects gating, preserves returnTo/next, and keeps error redirects on /auth/advanced", async () => {
  process.env.OWNER_PASSCODE = "owner-secret-pass-42";
  const store = createMemoryTopicStore();

  const res = await handleAdvancedAuthPage(new Request("http://localhost:2000/auth/advanced?returnTo=%2Ftopics%2Fjepa"), { store });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.match(res.headers.get("content-security-policy") ?? "", /form-action 'self'/);
  assert.ok((res.headers.get("content-security-policy") ?? "").includes(formSubmitScriptHash()));

  const html = await res.text();
  assert.match(html, /Vercel AI Gateway API key/);
  assert.match(html, /<form class="stack" method="POST" action="\/auth\/api-key"/);
  assert.match(html, /<input type="hidden" name="returnTo" value="\/topics\/jepa">/);
  assert.match(html, /<button type="submit">Sign in with API key<\/button>/);
  assert.match(html, /<form class="stack" method="POST" action="\/auth\/owner"/);
  assert.match(html, /<button type="submit">Sign in as Owner<\/button>/);
  assert.doesNotMatch(html, /class="secondary"[^>]*>Sign in as Owner/);
  assert.doesNotMatch(html, /class="secondary"[^>]*>Sign in with API key/);
  assert.match(html, /href="\/auth\?returnTo=%2Ftopics%2Fjepa"/);

  // Supports ?next=... alias as well
  const nextRes = await handleAdvancedAuthPage(new Request("http://localhost:2000/auth/advanced?next=%2Ftopics%2Fai-consciousness"), { store });
  const nextHtml = await nextRes.text();
  assert.match(nextHtml, /<input type="hidden" name="returnTo" value="\/topics\/ai-consciousness">/);
  assert.match(nextHtml, /href="\/auth\?returnTo=%2Ftopics%2Fai-consciousness"/);

  // Omits Owner card when owner mode is disabled
  delete process.env.OWNER_PASSCODE;
  const noOwnerRes = await handleAdvancedAuthPage(new Request("http://localhost:2000/auth/advanced?returnTo=%2Ftopics%2Fjepa"), { store });
  const noOwnerHtml = await noOwnerRes.text();
  assert.match(noOwnerHtml, /action="\/auth\/api-key"/);
  assert.doesNotMatch(noOwnerHtml, /action="\/auth\/owner"/);

  // Failed HTML form submissions redirect back to /auth/advanced preserving returnTo and error flash
  const badFormatRes = await handleApiKeySignIn(
    new Request("http://localhost:2000/auth/api-key", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: "http://localhost:2000",
      },
      body: new URLSearchParams({ apiKey: "short", returnTo: "/topics/jepa" }),
    }),
    acceptGatewayKey,
  );
  assert.equal(badFormatRes.status, 303);
  const badFormatLoc = new URL(badFormatRes.headers.get("location")!, "http://localhost:2000");
  assert.equal(badFormatLoc.pathname, "/auth/advanced");
  assert.equal(badFormatLoc.searchParams.get("returnTo"), "/topics/jepa");
  assert.match(badFormatLoc.searchParams.get("error") ?? "", /length/i);

  const rejectedKeyRes = await handleApiKeySignIn(
    new Request("http://localhost:2000/auth/api-key", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: "http://localhost:2000",
      },
      body: new URLSearchParams({ apiKey: "vck_rejected_key_123456", returnTo: "/topics/jepa" }),
    }),
    { verifyApiKey: async () => false },
  );
  assert.equal(rejectedKeyRes.status, 303);
  const rejectedKeyLoc = new URL(rejectedKeyRes.headers.get("location")!, "http://localhost:2000");
  assert.equal(rejectedKeyLoc.pathname, "/auth/advanced");
  assert.equal(rejectedKeyLoc.searchParams.get("returnTo"), "/topics/jepa");
  assert.match(rejectedKeyLoc.searchParams.get("error") ?? "", /rejected this API key/i);

  const disabledOwnerRes = await handleOwnerSignIn(
    new Request("http://localhost:2000/auth/owner", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: "http://localhost:2000",
      },
      body: new URLSearchParams({ passcode: "anything", returnTo: "/topics/jepa" }),
    }),
  );
  assert.equal(disabledOwnerRes.status, 303);
  const disabledOwnerLoc = new URL(disabledOwnerRes.headers.get("location")!, "http://localhost:2000");
  assert.equal(disabledOwnerLoc.pathname, "/auth/advanced");
  assert.equal(disabledOwnerLoc.searchParams.get("returnTo"), "/topics/jepa");
  assert.match(disabledOwnerLoc.searchParams.get("error") ?? "", /not enabled/i);

  process.env.OWNER_PASSCODE = "owner-secret-pass-42";
  const wrongOwnerRes = await handleOwnerSignIn(
    new Request("http://localhost:2000/auth/owner", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: "http://localhost:2000",
      },
      body: new URLSearchParams({ passcode: "wrong-pass", returnTo: "/topics/jepa" }),
    }),
  );
  assert.equal(wrongOwnerRes.status, 303);
  const wrongOwnerLoc = new URL(wrongOwnerRes.headers.get("location")!, "http://localhost:2000");
  assert.equal(wrongOwnerLoc.pathname, "/auth/advanced");
  assert.equal(wrongOwnerLoc.searchParams.get("returnTo"), "/topics/jepa");
  assert.match(wrongOwnerLoc.searchParams.get("error") ?? "", /Invalid owner passcode/i);

  // Successful HTML form submission redirects to returnTo and sets session cookie
  const okOwnerRes = await handleOwnerSignIn(
    new Request("http://localhost:2000/auth/owner", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: "http://localhost:2000",
      },
      body: new URLSearchParams({ passcode: "owner-secret-pass-42", returnTo: "/topics/jepa" }),
    }),
  );
  assert.equal(okOwnerRes.status, 303);
  const okOwnerLoc = new URL(okOwnerRes.headers.get("location")!, "http://localhost:2000");
  assert.equal(okOwnerLoc.pathname, "/topics/jepa");
  assert.match(okOwnerRes.headers.get("set-cookie") ?? "", /clog_session=v1\./);
});

test("auth: production fails closed when SESSION_SECRET is unset", async () => {
  delete process.env.SESSION_SECRET;
  process.env.VERCEL = "1";
  const res = await handleApiKeySignIn(
    new Request("https://log.example.com/auth/api-key", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://log.example.com" },
      body: JSON.stringify({ apiKey: "vck_valid_key_123456" }),
    }),
    acceptGatewayKey,
  );
  assert.equal(res.status, 503);
  assert.throws(() => encodeSessionCookie(createApiKeySession({ apiKey: "vck_valid_key_123456" })));
});

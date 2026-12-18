import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import {
  createApiKeySession,
  createCsrfToken,
  encodeSessionCookie,
  getVercelOAuthConfig,
  readSessionFromRequest,
  resolveGatewayCredential,
  toPublicSessionView,
  validateGatewayApiKeyFormat,
  verifyCsrfToken,
} from "../agent/lib/auth.ts";
import {
  handleApiKeySignIn,
  handleAuthPage,
  handleLogout,
  handleOwnerSignIn,
  handleSessionJson,
  handleVercelOAuthCallback,
  handleVercelOAuthStart,
} from "../agent/lib/http-handlers.ts";
import { createMemoryTopicStore } from "../agent/lib/topic-store.ts";

const savedEnv = { ...process.env };

beforeEach(() => {
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-chars-long";
  delete process.env.VERCEL;
  delete process.env.VERCEL_OAUTH_CLIENT_ID;
  delete process.env.VERCEL_OAUTH_CLIENT_SECRET;
  delete process.env.VERCEL_OAUTH_SCOPES;
  delete process.env.OWNER_PASSCODE;
  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.VERCEL_OIDC_TOKEN;
  delete process.env.EVE_DEV;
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

  const res = await handleApiKeySignIn(req);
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
  const sessRes = handleSessionJson(authedReq);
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

test("auth: /auth page renders cleanly and shows Vercel OAuth ready-via-env note when unconfigured", async () => {
  const store = createMemoryTopicStore();
  const res = await handleAuthPage(new Request("http://localhost:2000/auth?returnTo=%2Ftopics%2Fjepa"), { store });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Sign in with Vercel/);
  assert.match(html, /Bring your own Vercel AI Gateway key/);
  assert.match(html, /AES-256-GCM encrypted/);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(toPublicSessionView(null).authenticated, false);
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
  );
  assert.equal(res.status, 503);
  assert.throws(() => encodeSessionCookie(createApiKeySession({ apiKey: "vck_valid_key_123456" })));
});

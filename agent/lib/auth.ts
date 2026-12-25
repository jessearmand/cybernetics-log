import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE_NAME = "clog_session";
export const OAUTH_TX_COOKIE_NAME = "clog_oauth_tx";
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const OAUTH_TX_TTL_SECONDS = 60 * 10; // 10 minutes
export const OAUTH_TOKEN_REFRESH_SKEW_MS = 60_000;
export const OWNER_ONLY_TOPIC_SLUGS = new Set(["ai-consciousness"]);
export const SEEDED_TOPIC_SLUGS = new Set(["ai-consciousness", "jepa"]);

export type AuthMode = "vercel-oauth" | "user-api-key" | "owner";

export interface AuthSession {
  readonly mode: AuthMode;
  readonly userId: string;
  readonly displayName: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  /** Stored ONLY inside the AES-256-GCM encrypted httpOnly cookie; never exposed to client JS or logs. */
  readonly gatewayToken?: string;
  readonly gatewayTeamIdOrSlug?: string;
  readonly refreshToken?: string;
  readonly tokenExpiresAt?: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface PublicSessionView {
  readonly authenticated: boolean;
  readonly mode?: AuthMode;
  readonly displayName?: string;
  readonly email?: string;
  readonly credentialSource?: "vercel-oauth" | "user-api-key" | "deployment-fallback" | "none";
  readonly hasGatewayCredential: boolean;
  readonly canWriteSharedStore: boolean;
  readonly isOwner: boolean;
  readonly expiresAt?: string;
}

export interface GatewayCredential {
  /** Undefined means use default Vercel AI Gateway environment auth (VERCEL_OIDC_TOKEN / process.env.AI_GATEWAY_API_KEY). */
  readonly apiKey?: string;
  readonly teamIdOrSlug?: string;
  readonly source: "vercel-oauth" | "user-api-key" | "deployment-fallback";
  readonly label: string;
}

export interface VercelOAuthConfig {
  readonly enabled: boolean;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scopes: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly userinfoUrl: string;
  readonly redirectUri?: string;
}

export interface OAuthTransaction {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly createdAt: number;
}

export interface GatewayKeyVerification {
  readonly ok: boolean;
  readonly status?: 400 | 401;
  readonly error?: string;
}

let ephemeralDevSecret: Buffer | null = null;
let warnedEphemeralSecret = false;

function isProductionRuntime(): boolean {
  return (process.env.VERCEL === "1" || process.env.NODE_ENV === "production") && process.env.EVE_DEV !== "1";
}

/** True on Vercel or NODE_ENV=production, even if EVE_DEV is mis-set. */
export function isDeployedRuntime(): boolean {
  return process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
}

function getEncryptionKey(purpose: "session-v1" | "oauth-tx-v1" | "csrf-v1"): Buffer {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured) {
    if (configured.length < 16) {
      throw new Error("SESSION_SECRET must be at least 16 characters.");
    }
    return Buffer.from(hkdfSync("sha256", Buffer.from(configured, "utf8"), Buffer.from("cybernetics-log-auth-v1"), Buffer.from(purpose), 32));
  }
  if (isProductionRuntime()) {
    throw new Error("SESSION_SECRET is required in production to encrypt session cookies.");
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomBytes(32);
    if (!warnedEphemeralSecret && process.env.NODE_ENV !== "test") {
      warnedEphemeralSecret = true;
      console.warn("[auth] SESSION_SECRET not set; using an ephemeral local-dev key (sessions reset on restart).");
    }
  }
  return Buffer.from(hkdfSync("sha256", ephemeralDevSecret, Buffer.from("cybernetics-log-auth-dev-v1"), Buffer.from(purpose), 32));
}

export function isSessionEncryptionConfigured(): boolean {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) return true;
  return !isProductionRuntime();
}

function sealJson(payload: unknown, purpose: "session-v1" | "oauth-tx-v1"): string {
  const key = getEncryptionKey(purpose);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function unsealJson<T>(token: string, purpose: "session-v1" | "oauth-tx-v1"): T | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const iv = Buffer.from(parts[1]!, "base64url");
    const tag = Buffer.from(parts[2]!, "base64url");
    const ciphertext = Buffer.from(parts[3]!, "base64url");
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
    const key = getEncryptionKey(purpose);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name) out.set(name, val);
  }
  return out;
}

export function isSecureRequest(request?: Request): boolean {
  if (process.env.VERCEL === "1") return true;
  if (!request) return false;
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

function formatSetCookie(name: string, value: string, opts: { maxAge: number; secure: boolean }): string {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

export function encodeSessionCookie(session: AuthSession, request?: Request): string {
  const sealed = sealJson(session, "session-v1");
  const ttl = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
  return formatSetCookie(SESSION_COOKIE_NAME, sealed, { maxAge: ttl, secure: isSecureRequest(request) });
}

export function clearSessionCookie(request?: Request): string {
  return formatSetCookie(SESSION_COOKIE_NAME, "", { maxAge: 0, secure: isSecureRequest(request) });
}

export function readSessionFromRequest(request: Request): AuthSession | null {
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const raw = cookies.get(SESSION_COOKIE_NAME);
  if (!raw) return null;
  const parsed = unsealJson<AuthSession>(raw, "session-v1");
  if (!parsed || typeof parsed.expiresAt !== "number" || typeof parsed.mode !== "string") return null;
  if (parsed.expiresAt <= Date.now()) return null;
  return parsed;
}

export function createCsrfToken(session: AuthSession): string {
  const key = getEncryptionKey("csrf-v1");
  return createHmac("sha256", key)
    .update(`${session.mode}:${session.userId}:${session.issuedAt}`)
    .digest("base64url");
}

export function verifyCsrfToken(session: AuthSession, candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  const expected = createCsrfToken(session);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function configuredPublicOrigin(): string | null {
  const raw = process.env.PUBLIC_ORIGIN?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return null;
  }
}

function requestHost(request: Request): string {
  const hostHeader = request.headers.get("host")?.split(",")[0]?.trim();
  if (hostHeader) return hostHeader.toLowerCase();
  return new URL(request.url).host.toLowerCase();
}

function requestProtocol(request: Request): string {
  if (process.env.VERCEL === "1") return "https:";
  try {
    return new URL(request.url).protocol;
  } catch {
    return "http:";
  }
}

/**
 * Canonical origin for this request. Prefers PUBLIC_ORIGIN when set, otherwise
 * the Host header / request URL. Client-supplied `x-forwarded-host` is ignored.
 */
export function resolveRequestOrigin(request: Request): string {
  const configured = configuredPublicOrigin();
  if (configured) return configured;
  return `${requestProtocol(request)}//${requestHost(request)}`;
}

/**
 * Verifies same-origin for mutating requests. Mutations must include Origin or
 * Referer matching the canonical request origin. `x-forwarded-host` is never
 * trusted over Host.
 */
export function isSameOriginRequest(request: Request, opts: { requireOriginOrReferer?: boolean } = {}): boolean {
  let expectedOrigin: string;
  try {
    expectedOrigin = resolveRequestOrigin(request).toLowerCase();
  } catch {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== "null") {
    return origin.toLowerCase() === expectedOrigin;
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin.toLowerCase() === expectedOrigin;
    } catch {
      return false;
    }
  }
  return opts.requireOriginOrReferer ? false : true;
}

export function deploymentHasGatewayFallback(): boolean {
  return Boolean(process.env.AI_GATEWAY_API_KEY?.trim() || process.env.VERCEL_OIDC_TOKEN?.trim() || process.env.VERCEL === "1");
}

export function oauthAccessTokenNeedsRefresh(session: AuthSession, now: number = Date.now()): boolean {
  if (session.mode !== "vercel-oauth") return false;
  if (typeof session.tokenExpiresAt !== "number") return false;
  return session.tokenExpiresAt - OAUTH_TOKEN_REFRESH_SKEW_MS <= now;
}

export function resolveGatewayCredential(session: AuthSession | null): GatewayCredential | null {
  if (!session) return null;

  if (session.mode === "vercel-oauth" && session.gatewayToken) {
    if (oauthAccessTokenNeedsRefresh(session)) return null;
    return {
      apiKey: session.gatewayToken,
      teamIdOrSlug: session.gatewayTeamIdOrSlug,
      source: "vercel-oauth",
      label: `${session.displayName} (Sign in with Vercel)`,
    };
  }

  if (session.mode === "user-api-key" && session.gatewayToken) {
    return {
      apiKey: session.gatewayToken,
      teamIdOrSlug: session.gatewayTeamIdOrSlug,
      source: "user-api-key",
      label: `${session.displayName} (BYO AI Gateway key)`,
    };
  }

  const allowFallbackForSession = session.mode === "owner" || process.env.ALLOW_DEPLOYMENT_GATEWAY_FALLBACK === "1";
  if (allowFallbackForSession && deploymentHasGatewayFallback()) {
    return {
      apiKey: undefined, // default AI Gateway provider uses VERCEL_OIDC_TOKEN or process.env.AI_GATEWAY_API_KEY
      source: "deployment-fallback",
      label: `${session.displayName} (Deployment OIDC / Gateway key)`,
    };
  }

  return null;
}

function parseAllowList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isOwnerSession(session: AuthSession | null): boolean {
  return session?.mode === "owner";
}

export function isAllowListedEditor(session: AuthSession | null): boolean {
  if (session?.mode !== "vercel-oauth") return false;
  const emails = parseAllowList(process.env.ALLOWED_EDITOR_EMAILS);
  const ids = parseAllowList(process.env.ALLOWED_VERCEL_USER_IDS);
  if (session.emailVerified === true && session.email && emails.has(session.email.toLowerCase())) return true;
  const userId = session.userId.toLowerCase();
  if (ids.has(userId)) return true;
  if (userId.startsWith("vercel:") && ids.has(userId.slice("vercel:".length))) return true;
  return false;
}

export function canWriteSharedStore(session: AuthSession | null): boolean {
  return isOwnerSession(session) || isAllowListedEditor(session);
}

export function canMutateTopic(session: AuthSession | null, slug: string): boolean {
  if (!session) return false;
  if (OWNER_ONLY_TOPIC_SLUGS.has(slug)) return isOwnerSession(session);
  return canWriteSharedStore(session);
}

export function toPublicSessionView(session: AuthSession | null): PublicSessionView {
  if (!session) {
    return { authenticated: false, hasGatewayCredential: false, credentialSource: "none", canWriteSharedStore: false, isOwner: false };
  }
  const cred = resolveGatewayCredential(session);
  return {
    authenticated: true,
    mode: session.mode,
    displayName: session.displayName,
    email: session.email,
    credentialSource: cred?.source ?? "none",
    hasGatewayCredential: Boolean(cred),
    canWriteSharedStore: canWriteSharedStore(session),
    isOwner: isOwnerSession(session),
    expiresAt: new Date(session.expiresAt).toISOString(),
  };
}

/** Validates a user-supplied Vercel AI Gateway API key format without logging it. */
export function validateGatewayApiKeyFormat(raw: string): { ok: true; key: string } | { ok: false; error: string } {
  const key = raw.trim();
  if (!key) return { ok: false, error: "AI Gateway API key is required." };
  if (key.length < 12 || key.length > 512) return { ok: false, error: "AI Gateway API key length looks invalid." };
  if (/[\s\r\n\0]/.test(key)) return { ok: false, error: "AI Gateway API key must not contain whitespace." };
  return { ok: true, key };
}

export interface VerifyGatewayApiKeyDeps {
  readonly fetchFn?: typeof fetch;
  readonly verifyApiKey?: (apiKey: string, teamIdOrSlug?: string) => Promise<boolean>;
}

/**
 * Verifies a BYO AI Gateway key with a lightweight authenticated credits request.
 * Format checks alone are not enough to issue a session.
 */
export async function verifyGatewayApiKeyAgainstGateway(
  apiKey: string,
  teamIdOrSlug?: string,
  deps: VerifyGatewayApiKeyDeps = {},
): Promise<GatewayKeyVerification> {
  if (deps.verifyApiKey) {
    const ok = await deps.verifyApiKey(apiKey, teamIdOrSlug);
    return ok ? { ok: true } : { ok: false, status: 401, error: "Vercel AI Gateway rejected this API key." };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  try {
    const url = new URL("https://ai-gateway.vercel.sh/v1/credits");
    if (teamIdOrSlug) {
      url.searchParams.set(teamIdOrSlug.startsWith("team_") ? "teamId" : "slug", teamIdOrSlug);
    }
    const res = await fetchFn(url, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 401, error: "Vercel AI Gateway rejected this API key." };
    }
    return { ok: false, status: 400, error: "Could not verify this AI Gateway API key." };
  } catch {
    return { ok: false, status: 401, error: "Could not verify this AI Gateway API key." };
  }
}

export function createApiKeySession(opts: { apiKey: string; displayName?: string; teamIdOrSlug?: string; ttlSeconds?: number }): AuthSession {
  const now = Date.now();
  const ttl = opts.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  // Deterministic non-reversible fingerprint for userId (never stores raw key in userId)
  const fingerprint = createHash("sha256").update(opts.apiKey).digest("hex").slice(0, 12);
  return {
    mode: "user-api-key",
    userId: `byok:${fingerprint}`,
    displayName: opts.displayName?.trim().slice(0, 64) || "BYO Gateway User",
    gatewayToken: opts.apiKey,
    gatewayTeamIdOrSlug: opts.teamIdOrSlug?.trim().slice(0, 64) || undefined,
    issuedAt: now,
    expiresAt: now + ttl * 1000,
  };
}

export function passcodeLessOwnerLoginAllowed(): boolean {
  if (isDeployedRuntime()) return false;
  return process.env.EVE_DEV === "1" && process.env.OWNER_MODE_DEV_ENABLED !== "0";
}

export function ownerModeStatus(): { enabled: boolean; requiresPasscode: boolean; hasDeploymentGateway: boolean } {
  const passcode = process.env.OWNER_PASSCODE?.trim();
  return {
    enabled: Boolean(passcode) || passcodeLessOwnerLoginAllowed(),
    requiresPasscode: Boolean(passcode),
    hasDeploymentGateway: deploymentHasGatewayFallback(),
  };
}

export function verifyOwnerPasscode(candidate: string): boolean {
  const expected = process.env.OWNER_PASSCODE?.trim();
  if (!expected) {
    return passcodeLessOwnerLoginAllowed();
  }
  const digestA = createHash("sha256").update(candidate, "utf8").digest();
  const digestB = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

export function createOwnerSession(displayName?: string, ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS): AuthSession {
  const now = Date.now();
  return {
    mode: "owner",
    userId: "owner:deployment",
    displayName: displayName?.trim().slice(0, 64) || "Owner",
    issuedAt: now,
    expiresAt: now + ttlSeconds * 1000,
  };
}

// ---------------------------------------------------------------------------
// Sign in with Vercel (OAuth 2.0 + OIDC + PKCE S256)
// ---------------------------------------------------------------------------

export function getVercelOAuthConfig(): VercelOAuthConfig {
  const clientId =
    process.env.VERCEL_OAUTH_CLIENT_ID?.trim() ||
    process.env.VERCEL_APP_CLIENT_ID?.trim() ||
    process.env.NEXT_PUBLIC_VERCEL_APP_CLIENT_ID?.trim() ||
    process.env.VERCEL_CLIENT_ID?.trim() ||
    undefined;
  const clientSecret =
    process.env.VERCEL_OAUTH_CLIENT_SECRET?.trim() ||
    process.env.VERCEL_APP_CLIENT_SECRET?.trim() ||
    process.env.VERCEL_CLIENT_SECRET?.trim() ||
    undefined;
  return {
    enabled: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    // Includes offline_access so Vercel returns a refresh_token. Add `AI Gateway | Use` scope via VERCEL_OAUTH_SCOPES when enabled.
    scopes: process.env.VERCEL_OAUTH_SCOPES?.trim() || "openid email profile offline_access",
    authorizeUrl: process.env.VERCEL_OAUTH_AUTHORIZE_URL?.trim() || "https://vercel.com/oauth/authorize",
    tokenUrl: process.env.VERCEL_OAUTH_TOKEN_URL?.trim() || "https://api.vercel.com/login/oauth/token",
    userinfoUrl: process.env.VERCEL_OAUTH_USERINFO_URL?.trim() || "https://api.vercel.com/login/oauth/userinfo",
    redirectUri: process.env.VERCEL_OAUTH_REDIRECT_URI?.trim() || undefined,
  };
}

export function safeReturnTo(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return "/";
  return trimmed;
}

export function startVercelOAuth(request: Request, returnTo?: string): { authorizeUrl: string; txCookie: string } {
  const cfg = getVercelOAuthConfig();
  if (!cfg.enabled || !cfg.clientId) {
    throw new Error("Sign in with Vercel is not configured (set VERCEL_OAUTH_CLIENT_ID and VERCEL_OAUTH_CLIENT_SECRET).");
  }
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  const redirectUri = cfg.redirectUri || `${resolveRequestOrigin(request)}/auth/vercel/callback`;

  const tx: OAuthTransaction = {
    state,
    nonce,
    codeVerifier,
    returnTo: safeReturnTo(returnTo),
    createdAt: Date.now(),
  };

  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: cfg.scopes,
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  const txCookie = formatSetCookie(OAUTH_TX_COOKIE_NAME, sealJson(tx, "oauth-tx-v1"), {
    maxAge: OAUTH_TX_TTL_SECONDS,
    secure: isSecureRequest(request),
  });

  return {
    authorizeUrl: `${cfg.authorizeUrl}?${params.toString()}`,
    txCookie,
  };
}

export function readOAuthTransaction(request: Request): OAuthTransaction | null {
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const raw = cookies.get(OAUTH_TX_COOKIE_NAME);
  if (!raw) return null;
  const tx = unsealJson<OAuthTransaction>(raw, "oauth-tx-v1");
  if (!tx || typeof tx.createdAt !== "number") return null;
  if (Date.now() - tx.createdAt > OAUTH_TX_TTL_SECONDS * 1000) return null;
  return tx;
}

export function clearOAuthTxCookie(request?: Request): string {
  return formatSetCookie(OAUTH_TX_COOKIE_NAME, "", { maxAge: 0, secure: isSecureRequest(request) });
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface ExchangeOAuthDeps {
  readonly fetchFn?: typeof fetch;
}

export async function completeVercelOAuthCallback(
  request: Request,
  deps: ExchangeOAuthDeps = {},
): Promise<{ session: AuthSession; returnTo: string }> {
  const cfg = getVercelOAuthConfig();
  if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
    throw new Error("Sign in with Vercel is not configured.");
  }

  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    const desc = url.searchParams.get("error_description") || errorParam;
    throw new Error(`Vercel OAuth error: ${desc}`);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) throw new Error("Missing OAuth code or state.");

  const tx = readOAuthTransaction(request);
  if (!tx) throw new Error("OAuth sign-in session expired or missing. Please try again.");

  const stateA = Buffer.from(state, "utf8");
  const stateB = Buffer.from(tx.state, "utf8");
  if (stateA.length !== stateB.length || !timingSafeEqual(stateA, stateB)) {
    throw new Error("OAuth state mismatch.");
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const redirectUri = cfg.redirectUri || `${resolveRequestOrigin(request)}/auth/vercel/callback`;

  const tokenRes = await fetchFn(cfg.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      code_verifier: tx.codeVerifier,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Vercel token exchange failed (${tokenRes.status}).`);
  }

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    id_token?: string;
  };
  if (!tokenJson.access_token) throw new Error("Vercel token response missing access_token.");
  if (!tokenJson.id_token) throw new Error("OAuth id_token missing.");

  const claims = decodeJwtPayload(tokenJson.id_token);
  if (!claims || typeof claims.nonce !== "string" || claims.nonce !== tx.nonce) {
    throw new Error(typeof claims?.nonce === "string" ? "OAuth nonce mismatch." : "OAuth nonce missing.");
  }

  const sub = claims.sub;
  if (typeof sub !== "string" || !sub) throw new Error("OAuth subject missing.");
  let displayName = "Vercel User";
  let email: string | undefined;
  let emailVerified = claims.email_verified === true;
  if (typeof claims.name === "string" && claims.name.trim()) displayName = claims.name.trim();
  else if (typeof claims.preferred_username === "string") displayName = claims.preferred_username;
  if (typeof claims.email === "string") email = claims.email;

  // Enrich profile from userinfo endpoint when available
  try {
    const uiRes = await fetchFn(cfg.userinfoUrl, {
      headers: { authorization: `Bearer ${tokenJson.access_token}`, accept: "application/json" },
    });
    if (uiRes.ok) {
      const ui = (await uiRes.json()) as { sub?: string; name?: string; preferred_username?: string; email?: string; email_verified?: boolean };
      if (ui.sub !== sub) throw new Error("Ignoring unrelated UserInfo profile.");
      if (ui.name?.trim()) displayName = ui.name.trim();
      else if (ui.preferred_username?.trim()) displayName = ui.preferred_username.trim();
      if (typeof ui.email === "string" && ui.email) {
        // Verification belongs to the address it accompanied.
        if (ui.email !== email || ui.email_verified !== undefined) emailVerified = ui.email_verified === true;
        email = ui.email;
      }
    }
  } catch {
    // Non-fatal: ID token claims already populate basic profile
  }

  const now = Date.now();
  const expiresInSec = typeof tokenJson.expires_in === "number" && tokenJson.expires_in > 0 ? tokenJson.expires_in : 3600;
  const session: AuthSession = {
    mode: "vercel-oauth",
    userId: `vercel:${sub}`,
    displayName: displayName.slice(0, 64),
    email,
    emailVerified,
    gatewayToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    tokenExpiresAt: now + expiresInSec * 1000,
    issuedAt: now,
    expiresAt: now + DEFAULT_SESSION_TTL_SECONDS * 1000,
  };

  return { session, returnTo: tx.returnTo };
}

export type FreshSessionResult =
  | { readonly status: "ok"; readonly session: AuthSession | null; readonly refreshed: boolean }
  | { readonly status: "expired"; readonly session: null; readonly refreshed: false };

/**
 * Loads the request session and refreshes an expired Vercel OAuth access token
 * when a refresh token is present. Callers must re-seal the cookie when
 * `refreshed` is true, and prompt re-authentication when status is `expired`.
 */
export async function loadFreshSession(request: Request, deps: ExchangeOAuthDeps = {}): Promise<FreshSessionResult> {
  const session = readSessionFromRequest(request);
  if (!session) return { status: "ok", session: null, refreshed: false };
  if (!oauthAccessTokenNeedsRefresh(session)) return { status: "ok", session, refreshed: false };

  if (!session.refreshToken) return { status: "expired", session: null, refreshed: false };

  const cfg = getVercelOAuthConfig();
  if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
    return { status: "expired", session: null, refreshed: false };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  try {
    const tokenRes = await fetchFn(cfg.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: session.refreshToken,
      }),
    });
    if (!tokenRes.ok) return { status: "expired", session: null, refreshed: false };
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!tokenJson.access_token) return { status: "expired", session: null, refreshed: false };
    const now = Date.now();
    const expiresInSec = typeof tokenJson.expires_in === "number" && tokenJson.expires_in > 0 ? tokenJson.expires_in : 3600;
    const refreshed: AuthSession = {
      ...session,
      gatewayToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || session.refreshToken,
      tokenExpiresAt: now + expiresInSec * 1000,
    };
    return { status: "ok", session: refreshed, refreshed: true };
  } catch {
    return { status: "expired", session: null, refreshed: false };
  }
}

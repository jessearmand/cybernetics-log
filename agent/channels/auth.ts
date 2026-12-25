import { defineChannel, GET, POST } from "eve/channels";

import {
  handleAdvancedAuthPage,
  handleApiKeySignIn,
  handleAuthPage,
  handleLogout,
  handleOwnerSignIn,
  handleSessionJson,
  handleVercelOAuthCallback,
  handleVercelOAuthStart,
} from "../lib/http-handlers.ts";

/**
 * Modular sign-in & session channel gating write/update actions:
 * - Sign in with Vercel (OAuth 2.0 + OIDC + PKCE) via env vars
 * - Bring Your Own Vercel AI Gateway API key (encrypted HttpOnly cookie)
 * - Owner mode (deployment OIDC / AI_GATEWAY_API_KEY fallback)
 */
export default defineChannel({
  routes: [
    GET("/auth", async (req) => handleAuthPage(req)),
    GET("/signin", async (req) => handleAuthPage(req)),
    GET("/auth/advanced", async (req) => handleAdvancedAuthPage(req)),
    GET("/signin/advanced", async (req) => handleAdvancedAuthPage(req)),
    GET("/api/auth/session", async (req) => handleSessionJson(req)),

    POST("/auth/api-key", async (req) => handleApiKeySignIn(req)),
    POST("/auth/owner", async (req) => handleOwnerSignIn(req)),
    GET("/auth/vercel/start", async (req) => handleVercelOAuthStart(req)),
    GET("/auth/vercel/callback", async (req) => handleVercelOAuthCallback(req)),
    POST("/auth/logout", async (req) => handleLogout(req)),
  ],
});

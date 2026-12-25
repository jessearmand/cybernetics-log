import { anchorRedirectScriptHash } from "./anchors.ts";
import { formSubmitScriptHash } from "./topic-render.ts";

/**
 * CSP for a static site page (used by `renderSite` / round pages / about).
 * Only `/` carries the legacy-hash redirect, and only that exact script (pinned
 * by hash) may run there; every other static page allows no script.
 */
export function contentSecurityPolicy(pagePath: string): string {
  const script = pagePath === "/" ? `script-src ${anchorRedirectScriptHash()}; ` : "";
  return `default-src 'none'; style-src 'unsafe-inline'; ${script}img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

export function pageHeaders(pagePath: string, rendered: boolean): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": rendered ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300" : "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": contentSecurityPolicy(pagePath),
  };
}

/**
 * CSP and response headers for multi-topic explorer & auth pages.
 * Allows same-origin form POSTs (`form-action 'self'`) and ONLY explicitly
 * SHA-256-hashed inline scripts (never `unsafe-inline` scripts).
 * Sets `cache-control: private, no-store` whenever a session cookie is active
 * or on interactive/auth routes, and `vary: Cookie` so signed-in views are never
 * cached and served to anonymous visitors.
 */
export function interactivePageHeaders(opts: {
  readonly includeAnchorRedirect?: boolean;
  readonly includeFormScript?: boolean;
  readonly authenticated?: boolean;
  readonly noStore?: boolean;
}): Record<string, string> {
  const hashes: string[] = [];
  if (opts.includeAnchorRedirect) hashes.push(anchorRedirectScriptHash());
  if (opts.includeFormScript) hashes.push(formSubmitScriptHash());
  const scriptDirective = hashes.length ? `script-src ${hashes.join(" ")}; ` : "";

  const cacheControl =
    opts.authenticated || opts.noStore
      ? "private, no-store"
      : "public, max-age=0, s-maxage=30, stale-while-revalidate=120";

  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": cacheControl,
    vary: "Cookie",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; ${scriptDirective}img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  };
}

export function apiJsonHeaders(): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
    vary: "Cookie",
    "x-content-type-options": "nosniff",
  };
}

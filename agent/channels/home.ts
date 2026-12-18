import { defineChannel, GET, HEAD } from "eve/channels";

import { handleCorpusSubPage, handleHomePage, handleTopicPage } from "../lib/http-handlers.ts";

/**
 * Serves the public multi-topic X discourse explorer:
 * - `/`                                   Topic index & navigation landing page
 * - `/topics`                             Redirects to `/`
 * - `/topics/:slug`                       Dedicated topic page (`/topics/ai-consciousness`, `/topics/jepa`, etc.)
 * - `/topics/ai-consciousness/rounds/:n`  AI Consciousness round archive pages
 * - `/rounds/:n`                          Preserved AI Consciousness round archive URLs
 * - `/about`                              Methods, rounds 1–4 overview, caveats
 */
export default defineChannel({
  routes: [
    GET("/", async (req) => handleHomePage(req, "GET")),
    HEAD("/", async (req) => handleHomePage(req, "HEAD")),

    GET("/topics", async () => new Response(null, { status: 302, headers: { location: "/" } })),
    HEAD("/topics", async () => new Response(null, { status: 302, headers: { location: "/" } })),

    GET("/topics/ai-consciousness/rounds/:round", async (req, { params }) =>
      handleCorpusSubPage(req, `/rounds/${params.round}`, "GET"),
    ),
    HEAD("/topics/ai-consciousness/rounds/:round", async (req, { params }) =>
      handleCorpusSubPage(req, `/rounds/${params.round}`, "HEAD"),
    ),

    GET("/topics/:slug", async (req, { params }) => handleTopicPage(req, params.slug ?? "", "GET")),
    HEAD("/topics/:slug", async (req, { params }) => handleTopicPage(req, params.slug ?? "", "HEAD")),

    GET("/about", async (req) => handleCorpusSubPage(req, "/about", "GET")),
    HEAD("/about", async (req) => handleCorpusSubPage(req, "/about", "HEAD")),

    GET("/rounds/:round", async (req, { params }) => handleCorpusSubPage(req, `/rounds/${params.round}`, "GET")),
    HEAD("/rounds/:round", async (req, { params }) => handleCorpusSubPage(req, `/rounds/${params.round}`, "HEAD")),
  ],
});

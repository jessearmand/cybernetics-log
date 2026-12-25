import { defineChannel, GET, POST } from "eve/channels";

import {
  handleCreateTopic,
  handleExploreTopic,
  handleGetTopicJson,
  handleInsertPost,
  handleListTopicsJson,
  handleRecategorizeTopic,
} from "../lib/http-handlers.ts";

/**
 * Topic JSON reads (public) and auth-gated on-demand write actions
 * (creating topics, live X exploration via AI Gateway, inserting X posts, recategorizing).
 */
export default defineChannel({
  routes: [
    GET("/api/topics", async () => handleListTopicsJson()),
    GET("/api/topics/:slug", async (_req, { params }) => handleGetTopicJson(params.slug ?? "")),

    POST("/topics", async (req) => handleCreateTopic(req)),
    POST("/api/topics", async (req) => handleCreateTopic(req)),

    POST("/topics/:slug/explore", async (req, { params }) => handleExploreTopic(req, params.slug ?? "")),
    POST("/api/topics/:slug/explore", async (req, { params }) => handleExploreTopic(req, params.slug ?? "")),

    POST("/topics/:slug/posts", async (req, { params }) => handleInsertPost(req, params.slug ?? "")),
    POST("/api/topics/:slug/posts", async (req, { params }) => handleInsertPost(req, params.slug ?? "")),

    POST("/topics/:slug/recategorize", async (req, { params }) => handleRecategorizeTopic(req, params.slug ?? "")),
    POST("/api/topics/:slug/recategorize", async (req, { params }) => handleRecategorizeTopic(req, params.slug ?? "")),
  ],
});

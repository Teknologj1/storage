import type { IncomingMessage, ServerResponse } from "node:http";
import { app } from "../apps/api/src/server.js";

const ready = app.ready();

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await ready;
  // Keep one Fastify app while exposing the local API under Vercel's /api prefix.
  request.url = (request.url ?? "/").replace(/^\/api(?=\/|$)/, "") || "/";
  app.server.emit("request", request, response);
}

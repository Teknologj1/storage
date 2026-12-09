// Vercel entrypoint (services.api.entrypoint in vercel.json).
// The Vercel Node.js runtime calls the default export with each request. Calling app.listen()
// here would not work: the runtime intercepts listen() and the returned promise never settles.
import type { IncomingMessage, ServerResponse } from "node:http";
import { app } from "./server.js";

let ready: Promise<unknown> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= Promise.resolve(app.ready()).catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  await ready;
  app.server.emit("request", req, res);
}

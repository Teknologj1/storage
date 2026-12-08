import "dotenv/config";
import { app } from "./server.js";

const port = Number(process.env.PORT ?? 4100);
await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });

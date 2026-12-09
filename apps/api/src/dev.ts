// Local development server: pnpm dev (from the repository root).
import "dotenv/config";
import { app, closeServices, getServices, pruneExpiredPhotos } from "./server.js";

const port = Number(process.env.PORT ?? 4100);
await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });

async function cleanup(): Promise<void> {
  try {
    const result = await pruneExpiredPhotos(await getServices());
    if (result.deleted || result.failed) app.log.info(result, "expired photo cleanup");
  } catch (error) {
    app.log.error({ err: error }, "photo cleanup failed");
  }
}
void cleanup();
const timer = setInterval(() => void cleanup(), 60 * 60 * 1000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    void app.close().then(closeServices).finally(() => process.exit(0));
  });
}

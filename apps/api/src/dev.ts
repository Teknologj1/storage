// Local development server: pnpm dev (from the repository root).
import "dotenv/config";
import { app, closeServices, getServices, runCleanup } from "./server.js";

const port = Number(process.env.PORT ?? 4100);
await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });

async function cleanup(): Promise<void> {
  try {
    const result = await runCleanup(await getServices());
    if (Object.values(result).some(Boolean)) app.log.info(result, "cleanup");
  } catch (error) {
    app.log.error({ err: error }, "cleanup failed");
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

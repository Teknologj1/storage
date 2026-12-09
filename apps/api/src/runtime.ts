import { app } from "./server.js";

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });

export default app;

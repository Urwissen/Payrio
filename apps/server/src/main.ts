import { buildApp } from "./app.js";
import { createContext, loadConfig } from "./context.js";
import { seedIfEmpty } from "./seed.js";
import { startJobs } from "./jobs.js";

const config = loadConfig();
if (config.jwtSecret === "dev-secret-change-me" && process.env.NODE_ENV === "production") {
  console.error("PAYRIO_JWT_SECRET must be set in production");
  process.exit(1);
}
const ctx = createContext(config);
if (process.env.PAYRIO_SEED !== "0") seedIfEmpty(ctx);
const app = await buildApp(ctx, { logger: true });
await app.listen({ port: config.port, host: config.host });
if (process.env.PAYRIO_JOBS !== "0") startJobs(ctx);

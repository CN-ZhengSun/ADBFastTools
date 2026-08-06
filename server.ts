import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { AdbShellManager } from "./src/server/adbShellManager.js";
import { registerAdbRoutes } from "./src/server/routes/adbRoutes.js";
import { registerFsRoutes } from "./src/server/routes/fsRoutes.js";
import { registerSecurityMiddleware } from "./src/server/security.js";

function isDirectRun() {
  const argvPath = process.argv[1];
  if (!argvPath) return false;
  const entryPath = fileURLToPath(import.meta.url);
  return path.resolve(argvPath) === path.resolve(entryPath);
}

export async function startServer(
  options?: { port?: number; host?: string; forceProduction?: boolean }
): Promise<{ app: express.Express; server: Server; port: number }> {
  const app = express();
  const parsedPort = Number.parseInt(
    String(options?.port ?? process.env.PORT ?? "3000"),
    10
  );
  const PORT = Number.isFinite(parsedPort) ? parsedPort : 3000;
  const HOST = options?.host ?? process.env.HOST ?? "127.0.0.1";
  const isProduction =
    options?.forceProduction ?? process.env.NODE_ENV === "production";

  app.use(express.json({ limit: "50mb" }));
  registerSecurityMiddleware(app);

  const adbManager = new AdbShellManager();
  registerAdbRoutes(app, adbManager);
  registerFsRoutes(app);

  // Vite middleware for development
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = await new Promise<Server>((resolve, reject) => {
    const started = app.listen(PORT, HOST, () => resolve(started));
    started.on("error", reject);
  });

  const address = server.address();
  const actualPort =
    address && typeof address !== "string"
      ? (address as AddressInfo).port
      : PORT;
  console.log(`Server running on http://localhost:${actualPort}`);

  return { app, server, port: actualPort };
}

if (isDirectRun()) {
  startServer().catch((err) => {
    console.error("Server startup failed:", err);
    process.exit(1);
  });
}

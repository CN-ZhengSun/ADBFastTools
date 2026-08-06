import type { Express, Request, RequestHandler } from "express";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function normalizeHost(value: string | undefined): string {
  if (!value) return "";
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end >= 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(":")[0];
}

function isLoopbackHost(value: string | undefined): boolean {
  const host = normalizeHost(value);
  return LOOPBACK_HOSTS.has(host) || host.startsWith("127.");
}

function isLoopbackAddress(value: string | undefined): boolean {
  if (!value) return false;
  const addr = value.toLowerCase();
  return (
    addr === "::1" ||
    addr === "127.0.0.1" ||
    addr.startsWith("127.") ||
    addr.startsWith("::ffff:127.")
  );
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function requireLocalApiAccess(): RequestHandler {
  return (req, res, next) => {
    if (!req.path.startsWith("/api/")) {
      next();
      return;
    }

    const remoteAddress = req.socket.remoteAddress;
    const host = req.headers.host;
    const origin = req.headers.origin;

    if (
      !isLoopbackAddress(remoteAddress) ||
      !isLoopbackHost(host) ||
      !isAllowedOrigin(origin)
    ) {
      res.status(403).json({ success: false, error: "API 仅允许本机访问" });
      return;
    }

    res.setHeader("Cache-Control", "no-store");
    next();
  };
}

export function registerSecurityMiddleware(app: Express) {
  app.disable("x-powered-by");
  app.use(requireLocalApiAccess());
}

export function isValidDeviceId(device: unknown): device is string | undefined {
  if (device === undefined || device === null || device === "" || device === "all") {
    return true;
  }
  return typeof device === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(device);
}

export function isValidPackageName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value)
  );
}

export function isValidAdbConnectAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 255) return false;
  return /^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\]):([1-9]\d{0,4})$/.test(value.trim());
}

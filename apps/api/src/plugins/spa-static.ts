import { existsSync } from "node:fs";
import path from "node:path";
import fastifyHelmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import type { FastifyPluginAsync } from "fastify";
import { NotFoundError } from "@pra/shared";

const DEFAULT_DASHBOARD_DIST = path.resolve(import.meta.dirname, "../../../dashboard/dist");

const API_OR_SYSTEM_PREFIXES = ["/api/", "/auth/", "/webhooks/", "/metrics", "/healthz", "/readyz"];

/** Returns true if a built SPA `index.html` exists in the target directory. */
export function hasSpaBuild(dashboardDistDir: string = DEFAULT_DASHBOARD_DIST): boolean {
  return existsSync(path.join(dashboardDistDir, "index.html"));
}

export interface SpaStaticPluginOptions {
  dashboardDistDir?: string | undefined;
}

/**
 * Fastify plugin registering strict security headers (CSP without inline scripts/styles,
 * no CORS) and serving the built dashboard SPA with client-side route fallback.
 */
export const spaStaticPlugin: FastifyPluginAsync<SpaStaticPluginOptions> = async (app, options) => {
  const dashboardDistDir = options.dashboardDistDir ?? DEFAULT_DASHBOARD_DIST;

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    frameguard: { action: "deny" },
    referrerPolicy: { policy: "no-referrer" },
    crossOriginEmbedderPolicy: false,
  });

  if (!hasSpaBuild(dashboardDistDir)) {
    return;
  }

  await app.register(fastifyStatic, {
    root: dashboardDistDir,
    prefix: "/",
    wildcard: false,
  });

  app.setNotFoundHandler((request, reply) => {
    const isApiOrSystem = API_OR_SYSTEM_PREFIXES.some(
      (prefix) => request.url === prefix || request.url.startsWith(prefix),
    );
    if (isApiOrSystem || (request.method !== "GET" && request.method !== "HEAD")) {
      throw new NotFoundError("Route not found", { title: "Route not found" });
    }

    return reply.sendFile("index.html");
  });
};

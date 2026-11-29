import { createLogger, createMetricsRegistry } from "@pra/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startHealthServer, type HealthServerHandle } from "./health-server.js";

describe("worker health server", () => {
  const handles: HealthServerHandle[] = [];

  afterEach(async () => {
    await Promise.all(handles.splice(0).map((handle) => handle.close()));
  });

  it("serves /healthz 200 and /readyz 200 when postgres and redis are healthy", async () => {
    const handle = await startHealthServer({
      port: 0,
      host: "127.0.0.1",
      readinessChecks: {
        postgres: () => Promise.resolve(),
        redis: () => Promise.resolve(),
      },
      logger: createLogger({ level: "silent" }),
    });
    handles.push(handle);

    const healthRes = await fetch(`http://127.0.0.1:${String(handle.port)}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: "ok" });

    const readyRes = await fetch(`http://127.0.0.1:${String(handle.port)}/readyz`);
    expect(readyRes.status).toBe(200);
    expect(await readyRes.json()).toEqual({
      status: "ready",
      checks: { postgres: "ok", redis: "ok" },
    });

    const missingRes = await fetch(`http://127.0.0.1:${String(handle.port)}/unknown`);
    expect(missingRes.status).toBe(404);
  });

  it("returns 503 on /readyz when a dependency check fails", async () => {
    const handle = await startHealthServer({
      port: 0,
      host: "127.0.0.1",
      readinessChecks: {
        postgres: () => Promise.resolve(),
        redis: () => Promise.reject(new Error("redis down")),
      },
      logger: createLogger({ level: "silent" }),
    });
    handles.push(handle);

    const readyRes = await fetch(`http://127.0.0.1:${String(handle.port)}/readyz`);
    expect(readyRes.status).toBe(503);
    expect(await readyRes.json()).toEqual({
      status: "not_ready",
      checks: { postgres: "ok", redis: "error" },
    });
  });

  it("enforces bearer token on /metrics (401 without/invalid, 200 with valid)", async () => {
    const metrics = createMetricsRegistry({ collectDefaultMetrics: false });
    metrics.dlqDepth.set(2);

    const handle = await startHealthServer({
      port: 0,
      host: "127.0.0.1",
      readinessChecks: {
        postgres: () => Promise.resolve(),
        redis: () => Promise.resolve(),
      },
      metrics,
      metricsToken: "worker-metrics-secret",
      logger: createLogger({ level: "silent" }),
    });
    handles.push(handle);

    const baseUrl = `http://127.0.0.1:${String(handle.port)}`;

    const noAuthRes = await fetch(`${baseUrl}/metrics`);
    expect(noAuthRes.status).toBe(401);

    const badAuthRes = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(badAuthRes.status).toBe(401);

    const okRes = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: "Bearer worker-metrics-secret" },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toContain("text/plain");
    const body = await okRes.text();
    expect(body).toContain("dlq_depth 2");
  });
});

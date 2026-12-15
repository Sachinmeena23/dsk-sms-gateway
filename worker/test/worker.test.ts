import { describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";

function testEnv(first: (sql: string) => unknown = () => null): Env {
  const statement = {
    bind() { return this; },
    async first() { return first(""); },
    async all() { return { results: [] }; },
    async run() { return { meta: { changes: 0 } }; },
  };
  return {
    DB: { prepare: (sql: string) => ({ ...statement, first: async () => first(sql) }) } as unknown as D1Database,
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    ACCESS_TEAM_DOMAIN: "https://team.example.cloudflareaccess.com",
    ACCESS_AUD: "test-audience",
    OWNER_EMAIL: "owner@example.com",
    MAX_MESSAGE_LENGTH: "480",
    PER_APP_DAILY_LIMIT: "20",
    GLOBAL_DAILY_LIMIT: "50",
    RATE_LIMIT_PER_MINUTE: "5",
    ALLOWED_ORIGINS: "",
  };
}

describe("Worker security and health routes", () => {
  it("reports healthy only when D1 responds", async () => {
    const response = await worker.fetch(new Request("https://gateway.test/health"), testEnv((sql) =>
      sql.includes("SELECT 1") ? { ok: 1 } : null,
    ));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", database: "ok" });
  });

  it("rejects requests without an application key", async () => {
    const response = await worker.fetch(new Request("https://gateway.test/v1/messages"), testEnv());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "unauthorized" });
  });

  it("rejects an unknown or revoked application key", async () => {
    const response = await worker.fetch(new Request("https://gateway.test/v1/messages", {
      headers: { authorization: "Bearer dsk_not-a-real-key" },
    }), testEnv());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "invalid_api_key" });
  });

  it("rejects owner actions without a Cloudflare Access assertion", async () => {
    const response = await worker.fetch(new Request("https://gateway.test/admin/keys"), testEnv());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "owner_login_required" });
  });

  it("does not allow insecure HTTP in production requests", async () => {
    const response = await worker.fetch(new Request("http://gateway.test/health"), testEnv());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "https_required" });
  });
});

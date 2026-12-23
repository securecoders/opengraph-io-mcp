import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer } from "@/mcp";
import { envAppId, resetEnvAppId } from "@/utils/envAppId";
import { scrapeSite } from "@/utils/og";
import { withAppId } from "@/utils/og-image-api";

// ARAD-OGMCP-005 (og-mcp#11): over HTTP the server's own OpenGraph key must never
// be spent on a caller's behalf. resolveTool() refuses such calls; this is the
// second lock, in the API clients themselves.
describe("server env app id is local-only", () => {
  const guard = globalThis.fetch;
  let urls: string[] = [];

  beforeEach(() => {
    resetEnvAppId();
    urls = [];
    process.env.OPENGRAPH_APP_ID = "operator-key";
    globalThis.fetch = (async (input: unknown) => {
      urls.push(String(input));
      return new Response("<html></html>", { headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = guard;
    delete process.env.OPENGRAPH_APP_ID;
    delete process.env.APP_ID;
    resetEnvAppId();
  });

  it("is off until a local server turns it on", () => {
    expect(envAppId()).toBe("");
  });

  it("stays off when only an HTTP server exists", async () => {
    const { cleanup } = createServer();
    await cleanup().catch(() => {});
    expect(envAppId()).toBe("");
    expect(withAppId("https://agent.test/x")).toBe("https://agent.test/x");
  });

  it("an OG call with no session key refuses instead of using the operator key", async () => {
    createServer();
    await expect(scrapeSite("https://example.test", "")).rejects.toThrow(/app_id is required/);
    expect(urls).toEqual([]);
  });

  it("a local server may use the env key", async () => {
    const { cleanup } = createServer({ local: true });
    await cleanup().catch(() => {});
    expect(envAppId()).toBe("operator-key");
    expect(withAppId("https://agent.test/x")).toContain("app_id=operator-key");
    process.env.APP_ID = "app-key";
    expect(envAppId()).toBe("app-key");
  });

  it("an explicit session key always wins", () => {
    expect(withAppId("https://agent.test/x", "session-key")).toContain("app_id=session-key");
  });
});

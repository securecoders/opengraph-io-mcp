import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { httpUrl, isUnderDomain, siteDomain, MAX_AUDIT_PAGES } from "@/utils/urlInput";
import StartSiteAuditTool from "@/tools/start-site-audit";
import GetOgDataTool from "@/tools/get-og-data";
import DiscoverSiteUrlsTool from "@/tools/discover-site-urls";
import GetOgQueryTool from "@/tools/get-og-query";
import GenerateImageTool from "@/tools/generate-image";
import IterateImageTool from "@/tools/iterate-image";
import { MAX_IMAGE_COORD, MAX_QUERY_CHARS, MAX_RESPONSE_STRUCTURE_CHARS } from "@/utils/limits";

// Scheme, page bound and URLs under the audited domain.
// The Open Graph Audit API enforces all three; checking here first refuses a
// non-http URL on every tool and names off-domain URLs instead of a bare 400.

const guard = globalThis.fetch;
let bodies: any[] = [];

beforeEach(() => {
  bodies = [];
  globalThis.fetch = (async (_input: unknown, init: any) => {
    bodies.push(init?.body ? JSON.parse(init.body) : undefined);
    return {
      ok: true, status: 202, statusText: "Accepted",
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ audit: { id: "a1", domain: "example.test", status: "QUEUED", pagesRequested: 1, createdAt: "" } }),
    };
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = guard; });

describe("httpUrl", () => {
  it.each(["javascript:alert(1)", "file:///etc/passwd", "ftp://x.test/", "data:text/html,hi"])(
    "refuses %s",
    (value) => { expect(httpUrl().safeParse(value).success).toBe(false); },
  );

  it.each(["https://x.test/", "http://x.test/a?b=1"])("accepts %s", (value) => {
    expect(httpUrl().safeParse(value).success).toBe(true);
  });

  it("refuses a non-http URL on a data tool", () => {
    expect(() => new GetOgDataTool().inputSchema.parse({ url: "file:///etc/passwd" })).toThrow();
  });
});

describe("siteDomain", () => {
  it.each(["example.test", "https://example.test", "www.example.test/path"])(
    "accepts %s",
    (value) => { expect(siteDomain().safeParse(value).success).toBe(true); },
  );

  it.each(["javascript:alert(1)", "file:///etc", "", "ftp://example.test", "localhost:3000", "http://10.0.0.5/"])("refuses %s", (value) => {
    expect(siteDomain().safeParse(value).success).toBe(false);
  });

  it("is applied to discoverSiteUrls", () => {
    expect(() => new DiscoverSiteUrlsTool().inputSchema.parse({ domain: "file:///etc" })).toThrow();
  });
});

describe("isUnderDomain", () => {
  it.each([
    ["https://example.test/a", "example.test"],
    ["https://www.example.test/a", "https://example.test"],
    ["http://example.test/", "www.example.test"],
  ])("%s is on %s", (url, domain) => { expect(isUnderDomain(url, domain)).toBe(true); });

  it.each([
    ["https://other.test/", "example.test"],
    ["https://example.test.evil.test/", "example.test"],
    ["https://blog.example.test/", "example.test"],
  ])("%s is not on %s", (url, domain) => { expect(isUnderDomain(url, domain)).toBe(false); });
});

describe("startSiteAudit", () => {
  const tool = () => new StartSiteAuditTool("tok", "org-1");

  it("still takes a bare domain", async () => {
    const t = tool();
    const res: any = await t.execute(t.inputSchema.parse({ domain: "example.test" }));
    expect(res.isError).toBeFalsy();
    expect(bodies[0].domain).toBe("example.test");
  });

  it("refuses off-domain URLs before calling the gateway, and names them", async () => {
    const t = tool();
    const res: any = await t.execute(t.inputSchema.parse({
      domain: "example.test",
      urls: ["https://example.test/a", "https://other.test/b"],
    }));
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toContain("https://other.test/b");
    expect(bodies).toHaveLength(0);
  });

  it("refuses a non-http URL in the list", () => {
    expect(() => tool().inputSchema.parse({ domain: "example.test", urls: ["file:///etc/passwd"] })).toThrow();
  });

  const pages = (n: number) => Array.from({ length: n }, (_, i) => `https://example.test/p${i}`);

  // ARAD #27: the API audits every URL it is sent, so a 5000-entry list
  // spent far past the 500-page ceiling the page count promised.
  it("refuses a list longer than the audit ceiling", () => {
    expect(() => tool().inputSchema.parse({ domain: "example.test", urls: pages(MAX_AUDIT_PAGES + 1) })).toThrow();
  });

  it("sends a full-ceiling list with a matching page count", async () => {
    const t = tool();
    await t.execute(t.inputSchema.parse({ domain: "example.test", urls: pages(MAX_AUDIT_PAGES) }));
    expect(bodies[0].pagesRequested).toBe(MAX_AUDIT_PAGES);
    expect(bodies[0].urls).toHaveLength(MAX_AUDIT_PAGES);
  });

  it("refuses more URLs than pagesRequested without calling the API", async () => {
    const t = tool();
    const res: any = await t.execute(t.inputSchema.parse({ domain: "example.test", urls: pages(20), pagesRequested: 5 }));
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).toMatch(/pagesRequested is 5/);
    expect(bodies).toHaveLength(0);
  });

  it("accepts a list no longer than pagesRequested", async () => {
    const t = tool();
    await t.execute(t.inputSchema.parse({ domain: "example.test", urls: pages(5), pagesRequested: 10 }));
    expect(bodies[0].pagesRequested).toBe(10);
    expect(bodies[0].urls).toHaveLength(5);
  });
});

describe("other bounded inputs (ARAD #27)", () => {
  it("bounds getOgQuery's responseStructure and query", () => {
    const schema = new GetOgQueryTool().inputSchema;
    const base = { url: "https://example.test", query: "q" };
    expect(schema.safeParse({ ...base, responseStructure: { type: "object" } }).success).toBe(true);
    expect(schema.safeParse({ ...base, responseStructure: { pad: "x".repeat(MAX_RESPONSE_STRUCTURE_CHARS) } }).success).toBe(false);
    expect(schema.safeParse({ ...base, responseStructure: 42 }).success).toBe(false);
    expect(schema.safeParse({ ...base, query: "x".repeat(MAX_QUERY_CHARS + 1) }).success).toBe(false);
    expect(schema.safeParse({ ...base, max_cache_age: -1 }).success).toBe(false);
  });

  it.each([
    ["cropX2", MAX_IMAGE_COORD + 1],
    ["cornerRadius", -1],
    ["cornerRadius", MAX_IMAGE_COORD + 1],
    ["autoCropPadding", 1e9],
  ])("refuses generateImage %s=%s", (field, value) => {
    const schema = new GenerateImageTool().inputSchema as any;
    expect(schema.shape[field].safeParse(value).success).toBe(false);
    expect(schema.shape[field].safeParse(10).success).toBe(true);
  });

  it("bounds iterateImage crop coordinates", () => {
    const schema = new IterateImageTool().inputSchema as any;
    expect(schema.shape.cropX1.safeParse(MAX_IMAGE_COORD + 1).success).toBe(false);
  });
});

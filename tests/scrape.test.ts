import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveTool } from "@/tools/registry";
import { ToolNames } from "@/tools/constants";
import { SCRAPE_FAILURE_TEXT } from "@/utils/og";

// Before Scrape Phase 1 every scrape failure came back as a bare 400 and the tool
// passed on only the message text, which upstreamDetail drops on a 5xx that names
// an address. og-api now names each failure with a contract reason (body `reason`,
// and the X-Failure-Reason header); the tool must explain it from that word alone.

// Byte-for-byte copy of the shared cross-repo contract; never edit it here.
const contract = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/screenshot-contract.json"), "utf8"),
);
const REASONS = contract.scrape.reasons as string[];
const STATUS = contract.scrape.statusByReason as Record<string, number>;

const guard = globalThis.fetch;
afterEach(() => { globalThis.fetch = guard; });

const CTX = { appId: "APPID", organizationId: "", accessToken: "", isLocal: false };
const URL_IN = "https://example.test/";

function stub(body: unknown, status: number, statusText: string, headers: Record<string, string> = {}) {
  globalThis.fetch = (async () => {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(raw, { status, statusText, headers: { "content-type": "application/json", ...headers } });
  }) as unknown as typeof fetch;
}

async function run(args: Record<string, unknown> = {}) {
  const t = resolveTool(ToolNames.GET_OG_SCRAPE_DATA, CTX);
  return (await t.execute(t.inputSchema.parse({ url: URL_IN, ...args }))) as any;
}

const text = (res: any) => res.content[0].text as string;

describe("scrape failures", () => {
  it.each(REASONS)("explains the %s reason from the body", async (reason) => {
    // A 5xx message naming an internal address is dropped by upstreamDetail; the reason must still show.
    stub({ error: { code: -2005, message: "connect ECONNREFUSED 10.0.0.1:443" }, reason }, STATUS[reason], "Status");
    const res = await run();
    expect(res.isError).toBe(true);
    expect(text(res)).toContain(`Scrape API request failed: ${STATUS[reason]} Status — ${SCRAPE_FAILURE_TEXT[reason]}`);
    expect(text(res)).not.toContain("10.0.0.1");
  });

  it.each(REASONS)("explains the %s reason from the header alone", async (reason) => {
    stub("", STATUS[reason], "Status", { "content-type": "text/plain", "X-Failure-Reason": reason });
    const res = await run();
    expect(text(res)).toContain(SCRAPE_FAILURE_TEXT[reason]);
  });

  it("reads the gateway's 504 with an empty body", async () => {
    stub("", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "gateway_timeout" });
    const res = await run();
    expect(text(res)).toContain(`504 Gateway Timeout — ${SCRAPE_FAILURE_TEXT.gateway_timeout}`);
  });

  it("explains a reason sent under the legacy 400 (SCRAPE_REAL_STATUS=false)", async () => {
    stub({ error: { code: -2005, message: "blocked" }, reason: "site_blocked" }, contract.scrape.legacyStatus, "Bad Request");
    const res = await run();
    expect(text(res)).toContain(SCRAPE_FAILURE_TEXT.site_blocked);
  });

  it("prefers the body's reason over the header", async () => {
    stub({ error: { message: "x" }, reason: "timeout" }, 504, "Gateway Timeout", { "X-Failure-Reason": "site_error" });
    const res = await run();
    expect(text(res)).toContain(SCRAPE_FAILURE_TEXT.timeout);
    expect(text(res)).not.toContain(SCRAPE_FAILURE_TEXT.site_error);
  });

  it("adds the API's message for invalid_request and plan_required, not for other reasons", async () => {
    stub({ error: { message: "proxy_country needs a paid plan" }, reason: "plan_required" }, 400, "Bad Request");
    expect(text(await run())).toContain(`${SCRAPE_FAILURE_TEXT.plan_required} proxy_country needs a paid plan`);
    stub({ error: { message: "Invalid URL" }, reason: "invalid_request" }, 400, "Bad Request");
    expect(text(await run())).toContain(`${SCRAPE_FAILURE_TEXT.invalid_request} Invalid URL`);
    stub({ error: { message: "private host secret.internal" }, reason: "blocked_target" }, 400, "Bad Request");
    expect(text(await run())).not.toContain("secret.internal");
  });

  it("includes the site's status when the header carries one", async () => {
    stub({ error: { message: "x" }, reason: "site_blocked" }, 403, "Forbidden", { "X-Failure-Reason": "site_blocked", "X-Target-Status": "429" });
    expect(text(await run())).toContain(`${SCRAPE_FAILURE_TEXT.site_blocked} The site answered 429.`);
  });

  it.each(["", "abc", "4290", "42", "99", "600", "403; drop"])("ignores a malformed target status %j", async (value) => {
    stub({ error: { message: "x" }, reason: "site_error" }, 502, "Bad Gateway", { "X-Target-Status": value });
    const res = await run();
    expect(text(res)).toContain(SCRAPE_FAILURE_TEXT.site_error);
    expect(text(res)).not.toMatch(/The site answered \d/);
  });

  it("ignores the target status when there is no known reason", async () => {
    stub({ error: { message: "Something odd" } }, 502, "Bad Gateway", { "X-Target-Status": "500" });
    expect(text(await run())).not.toMatch(/The site answered \d/);
  });

  it("falls back to today's message for an unknown reason", async () => {
    stub({ error: { message: "Something odd" }, reason: "not_a_reason" }, 500, "Internal Server Error");
    const res = await run();
    expect(text(res)).toContain("Scrape API request failed: 500 Internal Server Error — Something odd");
    expect(text(res)).not.toContain("not_a_reason");
  });

  it("does not take a screenshot only word as a scrape reason", async () => {
    stub({ error: { message: "Something odd" }, reason: "upload_failed" }, 500, "Internal Server Error");
    expect(text(await run())).toContain("500 Internal Server Error — Something odd");
  });

  it("ignores a header reason that is not in the contract", async () => {
    stub("", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "made_up" });
    const res = await run();
    expect(text(res)).toContain("Scrape API request failed: 504 Gateway Timeout");
    expect(text(res)).not.toContain("made_up");
    for (const line of Object.values(SCRAPE_FAILURE_TEXT)) expect(text(res)).not.toContain(line);
  });

  // An older og-api sends no reason at all; the gateway's own 403 (plan used up) and 404 carry none either.
  it.each([[400, "Bad Request"], [403, "Forbidden"], [404, "Not Found"]] as const)(
    "falls back to the message when a %s carries no reason",
    async (status, statusText) => {
      stub({ error: { code: -2005, message: "Received HTTP error code: 404 from the target site." } }, status, statusText);
      const res = await run();
      expect(text(res)).toContain(`Scrape API request failed: ${status} ${statusText} — Received HTTP error code: 404 from the target site.`);
      for (const line of Object.values(SCRAPE_FAILURE_TEXT)) expect(text(res)).not.toContain(line);
    },
  );

  // The errors docs page shows an MCP failure under this title.
  it("keeps the Scrape HTML title on the error", async () => {
    stub({ error: { message: "x" }, reason: "timeout" }, 504, "Gateway Timeout");
    expect(text(await run())).toMatch(/^## Could not complete request\n\n\*\*Scrape HTML\*\* — Scrape API request failed/);
  });
});

describe("scrape failure copy", () => {
  it("knows exactly the contract's scrape reasons", () => {
    expect(Object.keys(SCRAPE_FAILURE_TEXT)).toEqual(REASONS);
  });

  it.each(Object.entries(SCRAPE_FAILURE_TEXT))("%s has no hyphens or dashes", (_reason, line) => {
    expect(line).not.toMatch(/[-–—]/);
  });

  it.each(contract.scrape.billedReasons as string[])("says the %s result is charged", (reason) => {
    expect(SCRAPE_FAILURE_TEXT[reason]).toMatch(/charged/);
  });

  it("names the proxy cost on site_blocked", () => {
    expect(SCRAPE_FAILURE_TEXT.site_blocked).toMatch(/use_proxy.*cost more credits/);
  });
});

describe("scrape tool description", () => {
  const def = () => resolveTool(ToolNames.GET_OG_SCRAPE_DATA, CTX).toToolType() as any;

  it("keeps cache_ok and max_cache_age accepted but says they do nothing", async () => {
    const props = def().inputSchema.properties;
    expect(props.cache_ok.description).toMatch(/no effect/);
    expect(props.max_cache_age.description).toMatch(/no effect/);
    stub("<html></html>", 200, "OK", { "content-type": "text/html" });
    const res = await run({ cache_ok: false, max_cache_age: 1000 });
    expect(res.isError).toBeFalsy();
  });

  it("says it returns raw HTML, is never cached, and charges a retry once", () => {
    const d = def().description as string;
    expect(d).toMatch(/raw HTML/);
    expect(d).toMatch(/not cached/);
    expect(d).toMatch(/charged once, for the level that worked/);
    expect(d).not.toMatch(/[–—]|\w-\w/);
  });
});

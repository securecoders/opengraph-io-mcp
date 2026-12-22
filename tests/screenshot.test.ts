import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveTool } from "@/tools/registry";
import { ToolNames } from "@/tools/constants";
import { SCREENSHOT_FAILURE_TEXT, SCREENSHOT_PRESETS } from "@/utils/og";
import { SCREENSHOT_WARNING_TEXT } from "@/utils/format";

// The screenshot route accepts a fixed set of options (og-api, Screenshot Phase 1).
// Earlier releases advertised free-form WxH sizes, quality 1-100, format "jpg" and
// proxy/retry options the route never reads, so callers paid for captures that
// silently ignored what they asked for, and errors and warnings were not explained.

// Byte-for-byte copy of the shared cross-repo contract; never edit it here.
const contract = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/screenshot-contract.json"), "utf8"),
);

const guard = globalThis.fetch;
afterEach(() => { globalThis.fetch = guard; });

const CTX = { appId: "APPID", organizationId: "", accessToken: "", isLocal: false };
const URL_IN = "https://example.test/";

let seen: string[] = [];
let seenHeaders: Record<string, string>[] = [];

function stub(body: unknown, status = 200, statusText = "OK", headers: Record<string, string> = {}) {
  seen = [];
  seenHeaders = [];
  globalThis.fetch = (async (input: unknown, init: any) => {
    seen.push(String(input));
    seenHeaders.push(init?.headers ?? {});
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(raw, {
      status,
      statusText,
      headers: { "content-type": "application/json", ...headers },
    });
  }) as unknown as typeof fetch;
}

const ok = () => stub({ message: "ok", screenshotUrl: "https://img.test/a.jpg" });
const tool = () => resolveTool(ToolNames.GET_OG_SCREENSHOT, CTX);
const schema = () => tool().inputSchema;
const query = () => new URLSearchParams(seen[0].split("?")[1]);

async function run(args: Record<string, unknown>) {
  const t = tool();
  return (await t.execute(t.inputSchema.parse({ url: URL_IN, ...args }))) as any;
}

const text = (res: any) => res.content[0].text as string;

describe("screenshot format", () => {
  it("still accepts jpg but sends jpeg, which is the only name og-api accepts", async () => {
    ok();
    await run({ format: "jpg" });
    expect(query().get("format")).toBe("jpeg");
  });

  it.each(["jpeg", "png", "webp"])("accepts and sends %s", async (format) => {
    ok();
    await run({ format });
    expect(query().get("format")).toBe(format);
  });

  it("rejects other formats", () => {
    expect(schema().safeParse({ url: URL_IN, format: "gif" }).success).toBe(false);
    expect(schema().safeParse({ url: URL_IN, format: "JPEG" }).success).toBe(false);
  });

  it("advertises only the API's names", () => {
    const props = (tool().toToolType().inputSchema as any).properties;
    expect(props.format.enum).toEqual(["jpeg", "png", "webp"]);
    expect(props.format.description).toMatch(/Defaults to jpeg/);
  });
});

describe("screenshot dimensions", () => {
  it.each(Object.entries(SCREENSHOT_PRESETS))("maps the legacy %s size %s to its preset", async (preset, size) => {
    ok();
    await run({ dimensions: size });
    expect(query().get("dimensions")).toBe(preset);
  });

  it.each(Object.keys(SCREENSHOT_PRESETS))("accepts and sends the %s preset", async (preset) => {
    ok();
    await run({ dimensions: preset });
    expect(query().get("dimensions")).toBe(preset);
  });

  it("rejects any other size, names the presets, and fetches nothing", async () => {
    ok();
    const parsed = schema().safeParse({ url: URL_IN, dimensions: "1280x800" });
    expect(parsed.success).toBe(false);
    const message = parsed.error!.issues.map((i) => i.message).join(" ");
    expect(message).toContain("xs (375x812)");
    expect(message).toContain("sm (1024x768)");
    expect(message).toContain("md (1366x768)");
    expect(message).toContain("lg (1920x1080)");
    await expect(run({ dimensions: "1280x800" })).rejects.toThrow(/dimensions must be one of/);
    expect(seen).toEqual([]);
  });

  it("does not map prototype keys", () => {
    expect(schema().safeParse({ url: URL_IN, dimensions: "toString" }).success).toBe(false);
  });

  it("advertises the four presets", () => {
    const props = (tool().toToolType().inputSchema as any).properties;
    expect(props.dimensions.enum).toEqual(["xs", "sm", "md", "lg"]);
    expect(props.dimensions.description).toContain("md (1366x768)");
  });
});

describe("screenshot quality", () => {
  it.each([9, 81, 1, 100])("rejects %s", (quality) => {
    expect(schema().safeParse({ url: URL_IN, quality }).success).toBe(false);
  });

  it.each([10, 80])("accepts %s", async (quality) => {
    ok();
    await run({ quality });
    expect(query().get("quality")).toBe(String(quality));
  });
});

describe("screenshot options the route ignores", () => {
  const ignored = {
    use_proxy: true, use_premium: true, use_superior: true, proxy_country: "US",
    auto_proxy: true, retry: true, max_retries: 2, wait_for_selector: "#app",
    accept_lang: "en-US", max_cache_age: 1000, full_render: true,
  };

  it("are stripped, not rejected, and never sent", async () => {
    ok();
    const res = await run(ignored);
    expect(res.isError).toBeFalsy();
    for (const key of Object.keys(ignored)) expect(query().has(key)).toBe(false);
  });

  it("are not advertised", () => {
    const props = (tool().toToolType().inputSchema as any).properties;
    for (const key of Object.keys(ignored)) expect(props).not.toHaveProperty(key);
  });

  it("a default call sends no format, size, quality or accept_lang", async () => {
    ok();
    await run({});
    const q = query();
    for (const key of ["format", "dimensions", "quality", "accept_lang"]) expect(q.has(key)).toBe(false);
  });

  it("cache_ok and the capture options are still sent", async () => {
    ok();
    await run({ cache_ok: false, block_cookie_banner: false, navigationTimeout: 15000, full_page: true });
    const q = query();
    expect(q.get("cache_ok")).toBe("false");
    expect(q.get("block_cookie_banner")).toBe("false");
    expect(q.get("navigationTimeout")).toBe("15000");
    expect(q.get("full_page")).toBe("true");
  });

  it("caps capture_delay at the API's 5000 ms", () => {
    expect(schema().safeParse({ url: URL_IN, capture_delay: 5000 }).success).toBe(true);
    const capped = schema().safeParse({ url: URL_IN, capture_delay: 9000 });
    expect(capped.success).toBe(true);
    expect(capped.data.capture_delay).toBe(5000);
    expect(schema().safeParse({ url: URL_IN, capture_delay: 10001 }).success).toBe(false);
  });

  it("sends a capture_delay above 5000 as 5000", async () => {
    ok();
    await run({ capture_delay: 9000 });
    expect(query().get("capture_delay")).toBe("5000");
  });

  // The gateway tags MCP traffic by this header; without it MCP calls log as plain API use.
  it("sends the Referrer header the gateway uses to tag MCP traffic", async () => {
    ok();
    await run({});
    expect(seenHeaders[0].Referrer).toBe(contract.mcpReferrer);
  });
});

describe("screenshot result", () => {
  it("labels the sent values as requested, after mapping", async () => {
    ok();
    const res = await run({ dimensions: "1920x1080", format: "jpg", full_page: true });
    expect(res.structuredContent).toMatchObject({ dimensions: "lg", format: "jpeg", fullPage: true });
    expect(text(res)).toContain("Requested: lg · JPEG · full page");
  });

  it("states nothing about size or format when none was requested", async () => {
    ok();
    const res = await run({});
    expect(text(res)).not.toMatch(/Requested|viewport|JPEG/);
    expect(res.structuredContent.dimensions).toBeUndefined();
    expect(res.structuredContent.format).toBeUndefined();
  });

  it("surfaces known warnings in plain words and drops unknown ones", async () => {
    stub({ message: "ok", screenshotUrl: "https://img.test/a.jpg", warnings: ["site_blocked", "load_incomplete", "weird<b>"] });
    const t = tool();
    const res = t.conformOutput(await t.execute(t.inputSchema.parse({ url: URL_IN })));
    expect(text(res)).toContain(SCREENSHOT_WARNING_TEXT.site_blocked);
    expect(text(res)).toContain(SCREENSHOT_WARNING_TEXT.load_incomplete);
    expect(text(res)).not.toContain("weird");
    expect(res.structuredContent!.warnings).toEqual(["site_blocked", "load_incomplete"]);
    expect(() => (t.outputSchema as any).strict().parse(res.structuredContent)).not.toThrow();
  });

  it("omits warnings when there are none", async () => {
    stub({ message: "ok", screenshotUrl: "https://img.test/a.jpg", warnings: [] });
    const res = await run({});
    expect(text(res)).not.toContain("Warnings");
    expect(res.structuredContent).not.toHaveProperty("warnings");
  });

  it("ignores a malformed warnings field rather than failing the capture", async () => {
    stub({ message: "ok", screenshotUrl: "https://img.test/a.jpg", warnings: "blank_page" });
    const res = await run({});
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.screenshotUrl).toBe("https://img.test/a.jpg");
  });
});

describe("screenshot failures", () => {
  it.each(contract.reasons as string[])("explains the %s reason in plain words", async (reason) => {
    stub({ error: { message: "renderer said: stack at /var/task/index.js:1:1" }, reason }, 502, "Bad Gateway");
    const res = await run({});
    expect(res.isError).toBe(true);
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT[reason]);
    expect(text(res)).not.toContain("/var/task");
  });

  it("adds the API's own message for invalid_request", async () => {
    stub({ error: { message: "quality must be between 10 and 80" }, reason: "invalid_request" }, 400, "Bad Request");
    const res = await run({});
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT.invalid_request);
    expect(text(res)).toContain("quality must be between 10 and 80");
  });

  it("falls back to today's message for an unknown reason", async () => {
    stub({ error: { message: "Something odd" }, reason: "not_a_reason" }, 500, "Internal Server Error");
    const res = await run({});
    expect(text(res)).toContain("500 Internal Server Error — Something odd");
    expect(text(res)).not.toContain("not_a_reason");
  });

  // The shapes below are what og-api really sends for each kind of failure.
  it.each(["timeout", "site_unreachable", "render_error", "renderer_unavailable"])(
    "explains og-api's 500 capture failure with reason %s",
    async (reason) => {
      stub({ error: "Internal Server Error", reason }, 500, "Internal Server Error");
      const res = await run({});
      expect(res.isError).toBe(true);
      expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT[reason]);
    },
  );

  it("explains og-api's 400 rejected parameters with its message", async () => {
    stub({ message: "Invalid dimensions value", code: 2, reason: "invalid_request" }, 400, "Bad Request");
    const res = await run({});
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT.invalid_request);
    expect(text(res)).toContain("Invalid dimensions value");
  });

  it("explains og-api's 400 storage failure", async () => {
    stub({ message: "The screenshot could not be stored. Please try again.", reason: "upload_failed" }, 400, "Bad Request");
    const res = await run({});
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT.upload_failed);
  });

  it("reads the reason from the gateway's header when its 504 body is empty", async () => {
    stub("", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "gateway_timeout" });
    const res = await run({});
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("504");
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT.gateway_timeout);
  });

  it("prefers the body's reason over the header", async () => {
    stub({ error: "Internal Server Error", reason: "timeout" }, 500, "Internal Server Error", { "X-Failure-Reason": "render_error" });
    const res = await run({});
    expect(text(res)).toContain(SCREENSHOT_FAILURE_TEXT.timeout);
    expect(text(res)).not.toContain(SCREENSHOT_FAILURE_TEXT.render_error);
  });

  it("ignores a header reason that is not in the contract", async () => {
    stub("", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "made_up" });
    const res = await run({});
    expect(text(res)).toContain("504 Gateway Timeout");
    expect(text(res)).not.toContain("made_up");
    for (const line of Object.values(SCREENSHOT_FAILURE_TEXT)) expect(text(res)).not.toContain(line);
  });

  it("passes a 429's upstream message through", async () => {
    stub({ error: { code: 7, message: "Monthly limit reached" } }, 429, "Too Many Requests");
    const res = await run({});
    expect(text(res)).toContain("Monthly limit reached");
  });
});

// Exact outputs recorded before the failure text was shared with scrape (MCP 3.5.2);
// the shared code must not change a single character of what screenshot callers see.
describe("screenshot failure output is unchanged", () => {
  const P = "## Could not complete request\n\n**Screenshot URL** — Screenshot API request failed: ";
  it.each([
    [{ error: { message: "x" }, reason: "timeout" }, 502, "Bad Gateway", {}, "502 Bad Gateway — The page did not finish loading in time."],
    [{ error: { message: "quality must be between 10 and 80" }, reason: "invalid_request" }, 400, "Bad Request", {},
      "400 Bad Request — The request options were rejected. quality must be between 10 and 80"],
    ["", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "gateway_timeout" },
      "504 Gateway Timeout — The screenshot service did not answer in time."],
    ["", 504, "Gateway Timeout", { "content-type": "text/plain", "X-Failure-Reason": "made_up" }, "504 Gateway Timeout"],
    [{ error: { message: "Something odd" }, reason: "not_a_reason" }, 500, "Internal Server Error", {}, "500 Internal Server Error — Something odd"],
    [{ error: { message: "Something odd" }, reason: "site_blocked" }, 403, "Forbidden", { "X-Target-Status": "403" }, "403 Forbidden — Something odd"],
    [{ error: { message: "x" }, reason: "timeout" }, 500, "Internal Server Error", { "X-Target-Status": "403" },
      "500 Internal Server Error — The page did not finish loading in time."],
  ] as const)("case %#", async (body, status, statusText, headers, expected) => {
    stub(body, status, statusText, headers as Record<string, string>);
    const res = await run({});
    expect(text(res)).toBe(P + expected);
  });
});

describe("screenshot contract", () => {
  it("knows exactly the contract's failure reasons", () => {
    expect(Object.keys(SCREENSHOT_FAILURE_TEXT)).toEqual(contract.reasons);
  });

  it("knows exactly the contract's warnings", () => {
    expect(Object.keys(SCREENSHOT_WARNING_TEXT)).toEqual(contract.warnings);
  });
});

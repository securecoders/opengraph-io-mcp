import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/utils/oauth", () => ({
  verifyAccessToken: vi.fn(),
}));

vi.mock("@/utils/appKey", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/appKey")>()),
  resolveAppKey: vi.fn(),
}));

import { verifyAccessToken } from "@/utils/oauth";
import { resolveAppKey, AppKeyRejectedError } from "@/utils/appKey";
import {
  checkUrlSync,
  assertPublicUrl,
  assertPublicUrlArguments,
  urlArguments,
  isBlockedAddress,
  UrlPolicyError,
  type Resolver,
} from "@/utils/urlPolicy";
import { httpUrl, siteDomain } from "@/utils/urlInput";
import { extractAuth, authRejectedFields } from "@/http/handlers";
import { keyFingerprint } from "@/utils/log";

const resolvesTo = (...addresses: string[]): Resolver => async () => addresses.map((address) => ({ address }));
const doesNotResolve: Resolver = async () => { throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); };

describe("URL policy: literal and named hosts", () => {
  it.each([
    "http://127.0.0.1/",
    "http://127.8.9.10:8080/x",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fe80::1]/",
    "http://[fd00::1]/",
    "http://[fc00::abcd]/",
    "http://[ff02::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[64:ff9b::a00:1]/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://localhost/",
    "http://LOCALHOST:3000/",
    "http://printer.local/",
    "http://db.internal/",
    "http://intranet/",
    "http://user:pass@example.com/",
    "http://user@example.com/",
    "ftp://example.com/",
    "file:///etc/passwd",
    "not a url",
  ])("refuses %s", (value) => {
    expect(checkUrlSync(value)).not.toBeNull();
  });

  it.each([
    "https://example.com/",
    "http://example.com:8080/path?q=1",
    "https://93.184.216.34/",
    "https://[2606:2800:220:1:248:1893:25c8:1946]/",
    "https://172.32.0.1/",
    "https://100.128.0.1/",
  ])("accepts %s", (value) => {
    expect(checkUrlSync(value)).toBeNull();
  });

  it("is part of the tool input schemas", () => {
    expect(httpUrl().safeParse("http://169.254.169.254/").success).toBe(false);
    expect(httpUrl().safeParse("https://user:pw@example.com/").success).toBe(false);
    expect(siteDomain().safeParse("localhost:8080").success).toBe(false);
    expect(siteDomain().safeParse("10.0.0.8").success).toBe(false);
    expect(httpUrl().safeParse("https://example.com/").success).toBe(true);
  });

  it("classifies addresses", () => {
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("10.0.0.1")).toBe(true);
    expect(isBlockedAddress("2001:4860:4860::8888")).toBe(false);
    expect(isBlockedAddress("::ffff:10.0.0.1")).toBe(true);
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });
});

describe("URL policy: DNS resolution", () => {
  it("refuses a public-looking name that resolves to a private address", async () => {
    await expect(assertPublicUrl("https://rebind.example.com/", resolvesTo("10.0.0.7"))).rejects.toBeInstanceOf(UrlPolicyError);
    await expect(assertPublicUrl("https://meta.example.com/", resolvesTo("169.254.169.254"))).rejects.toThrow(/private, loopback or reserved/);
    await expect(assertPublicUrl("https://v6.example.com/", resolvesTo("::1"))).rejects.toBeInstanceOf(UrlPolicyError);
  });

  it("refuses when any resolved address is private", async () => {
    await expect(assertPublicUrl("https://mixed.example.com/", resolvesTo("93.184.216.34", "127.0.0.1"))).rejects.toBeInstanceOf(UrlPolicyError);
  });

  it("accepts a name that resolves only to public addresses", async () => {
    await expect(assertPublicUrl("https://example.com/", resolvesTo("93.184.216.34", "2606:2800:220:1::1"))).resolves.toBeUndefined();
  });

  it("lets an unresolvable name through for the API to report", async () => {
    await expect(assertPublicUrl("https://nx.example.com/", doesNotResolve)).resolves.toBeUndefined();
  });

  it("never echoes the query string or credentials in the error", async () => {
    const err = await assertPublicUrl("https://rebind.example.com/?token=secret123", resolvesTo("10.0.0.7")).catch((e) => e);
    expect(err.message).toContain("rebind.example.com");
    expect(err.message).not.toContain("secret123");
  });

  it("checks every URL argument of a tool call, including bare domains and lists", async () => {
    expect(urlArguments({ url: "https://a.example.com/", urls: ["https://b.example.com/"], domain: "c.example.com", other: "https://x/" }))
      .toEqual(["https://a.example.com/", "https://b.example.com/", "https://c.example.com"]);
    const resolve: Resolver = async (host) => [{ address: host.startsWith("c.") ? "192.168.0.10" : "93.184.216.34" }];
    await expect(assertPublicUrlArguments({ domain: "c.example.com" }, resolve)).rejects.toBeInstanceOf(UrlPolicyError);
    await expect(assertPublicUrlArguments({ url: "https://a.example.com/" }, resolve)).resolves.toBeUndefined();
  });
});

describe("auth failure logging", () => {
  const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlLXZhbHVl";
  const KEY = "0123abcd-0123-4abc-8def-0123456789ab";
  const req = (headers: Record<string, string>) =>
    ({ headers, method: "POST", originalUrl: "/mcp?app_id=" + KEY, ip: "203.0.113.5" }) as any;

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { delete process.env.MCP_ALLOW_LEGACY_APP_ID; });

  it("records why a bearer token was refused, with path and ip, and never the token", async () => {
    vi.mocked(verifyAccessToken).mockRejectedValueOnce(Object.assign(new Error("expired"), { code: "ERR_JWT_EXPIRED" }));
    const r = req({ authorization: `Bearer ${TOKEN}` });
    expect(await extractAuth(r)).toBeNull();
    const fields = authRejectedFields(r);
    expect(fields).toMatchObject({ reason: "ERR_JWT_EXPIRED", credential: "bearer", method: "POST", path: "/mcp", ip: "203.0.113.5" });
    expect(JSON.stringify(fields)).not.toContain(TOKEN);
    expect(JSON.stringify(fields)).not.toContain(KEY);
  });

  it("names the subject when its key is refused", async () => {
    vi.mocked(verifyAccessToken).mockResolvedValueOnce({ subject: "user-9", apiKeyId: "kid", organizationId: "org", scope: "mcp", expiresAt: 0 } as any);
    vi.mocked(resolveAppKey).mockRejectedValueOnce(new AppKeyRejectedError(403));
    const r = req({ authorization: `Bearer ${TOKEN}` });
    expect(await extractAuth(r)).toBeNull();
    expect(authRejectedFields(r)).toMatchObject({ reason: "app_key_rejected", principal: "sub:user-9" });
    expect(JSON.stringify(authRejectedFields(r))).not.toContain(TOKEN);
  });

  it("fingerprints a refused legacy key instead of logging it", async () => {
    const r = req({ "x-app-id": KEY });
    expect(await extractAuth(r)).toBeNull();
    const fields = authRejectedFields(r);
    expect(fields).toMatchObject({ reason: "legacy_disabled", credential: "x-app-id", principal: `app:${keyFingerprint(KEY)}` });
    expect(JSON.stringify(fields)).not.toContain(KEY);
  });

  it("reports a missing credential and an unsupported scheme", async () => {
    const none = req({});
    await extractAuth(none);
    expect(authRejectedFields(none)).toMatchObject({ reason: "missing", credential: "none" });
    const basic = req({ authorization: "Basic dXNlcjpwYXNz" });
    await extractAuth(basic);
    expect(authRejectedFields(basic)).toMatchObject({ reason: "unsupported_scheme", credential: "other" });
    expect(JSON.stringify(authRejectedFields(basic))).not.toContain("dXNlcjpwYXNz");
  });
});

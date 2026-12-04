import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createServer as createHttpServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "@/http/app";

// Regression cover for the express layer. It had none before createApp() was
// split out of the entrypoint: importing server-http.ts bound port 3010, so
// nothing could reach the routes, CORS, headers or error handling.
//
// node:http rather than fetch: tests/setup.ts replaces globalThis.fetch with a
// throw-guard so an unmocked upstream call fails loudly, and that guard would
// swallow these requests too.

let server: Server;
let port: number;

beforeAll(async () => {
  server = createHttpServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: () => any;
}

function call(
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: string } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method, headers: opts.headers ?? {} },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body,
            json: () => JSON.parse(body),
          }),
        );
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

const JSON_HEADERS = { "content-type": "application/json" };

describe("routes are mounted", () => {
  it("GET /health", async () => {
    const res = await call("GET", "/health");
    expect(res.status).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  // RFC 9728 discovery. A client that gets a 401 reads this to find the
  // authorization server, so breaking it breaks the whole OAuth flow.
  it("GET /.well-known/oauth-protected-resource", async () => {
    const res = await call("GET", "/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    const body = res.json();
    expect(body.resource).toBeTruthy();
    expect(Array.isArray(body.authorization_servers)).toBe(true);
    expect(body.bearer_methods_supported).toEqual(["header"]);
    expect(body.scopes_supported).toEqual(["mcp"]);
  });

  it.each([
    ["POST", '{"jsonrpc":"2.0","method":"tools/list","id":1}'],
    ["GET", undefined],
    ["DELETE", undefined],
  ])("%s /mcp reaches the handler and refuses an anonymous caller", async (method, body) => {
    const res = await call(method, "/mcp", { headers: JSON_HEADERS, body });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("Bearer");
  });

  it("unknown paths are 404, not a crash", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
  });
});

// OpenAI's plugin portal fetches this to verify the MCP domain. It rejects JSON,
// lists or padding: the body must be the token and nothing else.
describe("OpenAI domain challenge", () => {
  const PATH = "/.well-known/openai-apps-challenge";
  const origToken = process.env.OPENAI_APPS_CHALLENGE_TOKEN;
  afterEach(() => {
    if (origToken === undefined) delete process.env.OPENAI_APPS_CHALLENGE_TOKEN;
    else process.env.OPENAI_APPS_CHALLENGE_TOKEN = origToken;
  });

  it("serves the bare token as plain text", async () => {
    process.env.OPENAI_APPS_CHALLENGE_TOKEN = "  tok_abc123\n";
    const res = await call("GET", PATH);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    expect(res.body).toBe("tok_abc123");
  });

  it("is 404 while no token is configured", async () => {
    delete process.env.OPENAI_APPS_CHALLENGE_TOKEN;
    expect((await call("GET", PATH)).status).toBe(404);
  });

  it("is 404 when the token is only whitespace", async () => {
    process.env.OPENAI_APPS_CHALLENGE_TOKEN = "   ";
    expect((await call("GET", PATH)).status).toBe(404);
  });

  it("needs no credentials", async () => {
    process.env.OPENAI_APPS_CHALLENGE_TOKEN = "tok_abc123";
    const res = await call("GET", PATH);
    expect(res.status).toBe(200);
    expect(res.body).toBe("tok_abc123");
    expect(res.headers["www-authenticate"]).toBeUndefined();
  });
});

describe("CORS", () => {
  const origEnv = process.env.MCP_ALLOWED_ORIGINS;
  afterEach(() => {
    if (origEnv === undefined) delete process.env.MCP_ALLOWED_ORIGINS;
    else process.env.MCP_ALLOWED_ORIGINS = origEnv;
  });

  it("answers the preflight with 204 and the method/header allowances", async () => {
    process.env.MCP_ALLOWED_ORIGINS = "https://example.test";
    const res = await call("OPTIONS", "/mcp", { headers: { origin: "https://example.test" } });
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-methods"]).toContain("POST");
    expect(res.headers["access-control-allow-headers"]).toContain("Authorization");
    expect(res.headers["access-control-allow-headers"]).toContain("MCP-Session-Id");
  });

  // An unset allowlist used to reflect any origin with credentials and
  // expose the session id to it. It now allows no origin at all.
  it("allows no origin while MCP_ALLOWED_ORIGINS is unset", async () => {
    delete process.env.MCP_ALLOWED_ORIGINS;
    const res = await call("GET", "/health", { headers: { origin: "https://evil.test" } });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(res.headers["access-control-expose-headers"]).toBeUndefined();
    expect(res.headers["vary"]).toBe("Origin");
  });

  it("honours an allowlist when one is set", async () => {
    process.env.MCP_ALLOWED_ORIGINS = "https://good.test";
    const allowed = await call("GET", "/health", { headers: { origin: "https://good.test" } });
    const denied = await call("GET", "/health", { headers: { origin: "https://evil.test" } });
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://good.test");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("exposes the session id header to an allowed origin", async () => {
    process.env.MCP_ALLOWED_ORIGINS = "https://example.test";
    const res = await call("GET", "/health", { headers: { origin: "https://example.test" } });
    expect(res.headers["access-control-expose-headers"]).toContain("MCP-Session-Id");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });
});

// ARAD #28: withholding CORS headers stopped a foreign page reading the
// response, but the request itself still ran.
describe("Origin enforcement on /mcp", () => {
  const origEnv = process.env.MCP_ALLOWED_ORIGINS;
  afterEach(() => {
    if (origEnv === undefined) delete process.env.MCP_ALLOWED_ORIGINS;
    else process.env.MCP_ALLOWED_ORIGINS = origEnv;
  });
  const body = '{"jsonrpc":"2.0","method":"tools/list","id":1}';

  it.each(["POST", "GET", "DELETE", "OPTIONS"])("refuses %s from an unlisted origin before any handler", async (method) => {
    process.env.MCP_ALLOWED_ORIGINS = "https://good.test";
    const res = await call(method, "/mcp", {
      headers: { ...JSON_HEADERS, origin: "https://evil.test" },
      body: method === "POST" ? body : undefined,
    });
    expect(res.status).toBe(403);
    expect(res.headers["www-authenticate"]).toBeUndefined();
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("refuses any origin while no allowlist is set, including the opaque null origin", async () => {
    delete process.env.MCP_ALLOWED_ORIGINS;
    for (const origin of ["https://example.test", "null"]) {
      const res = await call("POST", "/mcp", { headers: { ...JSON_HEADERS, origin }, body });
      expect(res.status).toBe(403);
    }
  });

  it("lets a listed origin through to authentication", async () => {
    process.env.MCP_ALLOWED_ORIGINS = "https://good.test";
    const res = await call("POST", "/mcp", { headers: { ...JSON_HEADERS, origin: "https://good.test" }, body });
    expect(res.status).toBe(401);
  });

  it("lets a request with no Origin through, as non-browser MCP clients send", async () => {
    const res = await call("POST", "/mcp", { headers: JSON_HEADERS, body });
    expect(res.status).toBe(401);
  });

  it("does not gate discovery or health on Origin", async () => {
    delete process.env.MCP_ALLOWED_ORIGINS;
    const headers = { origin: "https://evil.test" };
    expect((await call("GET", "/health", { headers })).status).toBe(200);
    expect((await call("GET", "/.well-known/oauth-protected-resource", { headers })).status).toBe(200);
  });
});

describe("response headers", () => {
  // ARAD #53: session ids and auth challenges must not be cached anywhere.
  it("sets Cache-Control: no-store on success, auth refusal and parse errors", async () => {
    expect((await call("GET", "/health")).headers["cache-control"]).toBe("no-store");
    const anon = await call("POST", "/mcp", { headers: JSON_HEADERS, body: '{"jsonrpc":"2.0","method":"tools/list","id":1}' });
    expect(anon.status).toBe(401);
    expect(anon.headers["cache-control"]).toBe("no-store");
    const bad = await call("POST", "/mcp", { headers: JSON_HEADERS, body: "{bad" });
    expect(bad.headers["cache-control"]).toBe("no-store");
  });

  it("does not advertise express", async () => {
    expect((await call("GET", "/health")).headers["x-powered-by"]).toBeUndefined();
  });

  it("sets nosniff, including on an error response", async () => {
    expect((await call("GET", "/health")).headers["x-content-type-options"]).toBe("nosniff");
    const bad = await call("POST", "/mcp", { headers: JSON_HEADERS, body: "{bad" });
    expect(bad.headers["x-content-type-options"]).toBe("nosniff");
  });
});

// A malformed body used to surface body-parser's SyntaxError as an HTML stack
// trace naming paths under /app/node_modules.
describe("error handling", () => {
  it("returns generic JSON for a malformed body", async () => {
    const res = await call("POST", "/mcp", { headers: JSON_HEADERS, body: "{bad" });
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.json()).toEqual({
      error: "bad_request",
      error_description: "The request could not be parsed.",
    });
  });

  it("leaks no stack trace, file path or parser internals", async () => {
    const res = await call("POST", "/mcp", { headers: JSON_HEADERS, body: "{bad" });
    expect(res.body).not.toMatch(/node_modules|body-parser|SyntaxError|\bat \w+/);
  });
});

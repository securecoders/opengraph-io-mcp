// dotenv.config() runs at import time in src/utils/og.ts, site-audit-api.ts and
// og-image-api.ts, and this repo has a .env — without these sentinels a forgotten
// stub would reach production. dotenv does not override already-set vars, so
// these win.
process.env.OG_BASE_URL = "https://unmocked.invalid";
process.env.SITE_AUDIT_API_URL = "https://unmocked.invalid";
process.env.OG_IMAGE_AGENT_URL = "https://unmocked.invalid";
process.env.APIFUR_API_URL = "https://unmocked.invalid";
// serviceUrl only sends credentials to OpenGraph.io hosts unless one is listed
// here. These are the sentinels above and the account API stub in appKey.test.ts.
process.env.MCP_UPSTREAM_HOST_ALLOWLIST = "unmocked.invalid,account.test";
delete process.env.APP_ID;
delete process.env.OPENGRAPH_APP_ID;

// Kept so a test that genuinely needs the network (oauth.test.ts serves a JWKS
// over loopback) can restore it deliberately, rather than the guard forcing it
// to mock the very thing it is trying to exercise.
(globalThis as any).__realFetch = globalThis.fetch;

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`Unmocked network call to ${String(input)}`);
}) as unknown as typeof fetch;

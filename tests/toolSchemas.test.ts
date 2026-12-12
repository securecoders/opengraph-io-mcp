import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { toolDefinitions, resolveTool, registeredToolNames } from "@/tools/registry";

// Pins what AI clients read from tools/list and how each tool validates its
// arguments, so a schema-library upgrade cannot silently change either. Regenerate
// on purpose with UPDATE_TOOL_SCHEMAS=1.
const FIXTURE = resolve(process.cwd(), "tests/fixtures/tool-schemas.json");
const CTX = { appId: "app", organizationId: "org", accessToken: "tok", isLocal: false };
const GUID = "12345678-1234-1234-1234-123456789012";
const URL1 = "https://example.com";

const PROBES: Array<[string, Record<string, unknown>]> = [
  ["getOgScreenshot", { url: URL1, format: "jpg", dimensions: "1366x768" }],
  ["getOgScreenshot", { url: URL1, format: "png", dimensions: "huge" }],
  ["getOgQuery", { url: URL1, query: "q", responseStructure: { a: 1 } }],
  ["getOgQuery", { url: URL1, query: "q", responseStructure: "shape" }],
  ["getOgExtract", { url: URL1, selectors: { title: "h1" } }],
  ["getBrandIntelligence", { url: URL1, sections: { products: false } }],
  ["getBrandIntelligence", { url: URL1, sections: { notASection: false } }],
  ["inspectImageSession", { sessionId: GUID }],
  ["inspectImageSession", { sessionId: "not-a-uuid" }],
  ["generateImage", { prompt: "a cat" }],
  ["getSiteAuditReport", { auditId: GUID }],
];

function tool(name: string) {
  return resolveTool(name, CTX);
}

function summarise(t: ReturnType<typeof tool>, args: Record<string, unknown>) {
  const r = t.inputSchema.safeParse(args);
  return r.success ? { ok: true, data: r.data } : { ok: false, paths: r.error.issues.map((i) => i.path.join(".")) };
}

function build() {
  return {
    definitions: toolDefinitions,
    probes: PROBES.map(([name, args]) => ({ name, args, result: summarise(tool(name), args) })),
    emptyArgs: registeredToolNames.map((name) => ({ name, result: summarise(tool(name), {}) })),
    outputStrip: registeredToolNames.map((name) => ({
      name,
      keys: (() => {
        const r = tool(name).outputSchema.safeParse({ __undeclared__: 1 });
        return r.success ? Object.keys(r.data as object) : "invalid";
      })(),
    })),
  };
}

describe("tool schemas", () => {
  it("match the pinned fixture", () => {
    const actual = JSON.parse(JSON.stringify(build()));
    if (process.env.UPDATE_TOOL_SCHEMAS === "1" || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, JSON.stringify(actual, null, 2) + "\n");
    }
    expect(actual).toEqual(JSON.parse(readFileSync(FIXTURE, "utf8")));
  });
});

/**
 * The server's own OpenGraph key (APP_ID / OPENGRAPH_APP_ID) belongs to the one
 * local user of a stdio server. Over HTTP every call must carry the caller's
 * session key: falling back to the operator's key would bill the operator for a
 * caller nobody authenticated (ARAD-OGMCP-005, og-mcp#11).
 *
 * resolveTool() and the asset:// handler already refuse an HTTP call with no
 * session key, so this is the second lock: the fallback stays off until a local
 * server turns it on, and the HTTP entrypoint never creates one. A tool added
 * later without `requiresAppId` then fails closed instead of spending the
 * operator's key.
 */
let allowed = false;

/** Called by createServer({ local: true }) (stdio and the Smithery sandbox). */
export const allowEnvAppId = (): void => {
    allowed = true;
};

/** Tests only. */
export const resetEnvAppId = (): void => {
    allowed = false;
};

export const envAppId = (): string =>
    allowed ? (process.env.APP_ID || process.env.OPENGRAPH_APP_ID || "") : "";

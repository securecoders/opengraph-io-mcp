const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** OpenGraph.io's own domain. Every production upstream and the authorization server live under it. */
const TRUSTED_DOMAIN = "opengraph.io";

// Read per call: the entrypoint loads .env after this module is imported.
function extraHosts(): string[] {
    return (process.env.MCP_UPSTREAM_HOST_ALLOWLIST || "")
        .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
}

/**
 * Hosts this server may send credentials to: opengraph.io and its subdomains,
 * loopback, and any host named exactly in MCP_UPSTREAM_HOST_ALLOWLIST (the
 * deliberate exception for staging and development).
 */
export function isTrustedHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    if (LOCAL_HOSTS.includes(host)) return true;
    if (host === TRUSTED_DOMAIN || host.endsWith(`.${TRUSTED_DOMAIN}`)) return true;
    return extraHosts().includes(host);
}

/**
 * Validate a configured URL that credentials (an app_id, a bearer token) or
 * trust (signing keys) will flow through. Throws a message naming `envName`.
 */
export function trustedUrl(envName: string, raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(`${envName} is not a valid URL.`);
    }
    const local = LOCAL_HOSTS.includes(url.hostname);
    const schemeOk = url.protocol === "https:" || (url.protocol === "http:" && local);
    if (!schemeOk || url.username || url.password || url.search || url.hash) {
        throw new Error(`${envName} must be an https URL with no credentials or query (http is allowed for localhost).`);
    }
    // Any https origin used to pass, so whoever could set the environment chose
    // where callers' tokens went.
    if (!isTrustedHost(url.hostname)) {
        throw new Error(
            `${envName} points at ${url.hostname}, which is not an OpenGraph.io host. ` +
            "Add it to MCP_UPSTREAM_HOST_ALLOWLIST if it is a deliberate staging or development upstream.",
        );
    }
    return url;
}

/**
 * A base URL from the environment, checked before any request (or bearer
 * token) is sent to it. Unset falls back to the production default; a bad
 * value fails the call rather than being used or quietly replaced.
 */
export function serviceUrl(envName: string, fallback: string): string {
    const raw = process.env[envName];
    if (!raw) return fallback;
    trustedUrl(envName, raw);
    return raw.replace(/\/+$/, "");
}

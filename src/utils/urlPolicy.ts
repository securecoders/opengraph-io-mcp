import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Which URLs a tool will send upstream for fetching. Every URL a caller supplies
 * must be http(s), carry no credentials, and name a public host: loopback,
 * private, link-local, CGNAT, unique-local, multicast and unspecified addresses
 * are refused, both as literals and after DNS resolution.
 *
 * The synchronous half (`checkUrlSync`) runs inside the zod schemas; the DNS half
 * (`assertPublicUrl`) runs once per tool call before the tool executes.
 */

export class UrlPolicyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UrlPolicyError";
    }
}

const BLOCKED_HOSTNAMES = /^(localhost|localhost\.localdomain|ip6-localhost|ip6-loopback)$/i;
const BLOCKED_SUFFIXES = /\.(localhost|local|internal|intranet|lan|home\.arpa)$/i;

function ipv4ToInt(ip: string): number {
    return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKS: Array<[string, number]> = [
    ["0.0.0.0", 8],        // "this network", unspecified
    ["10.0.0.0", 8],       // RFC 1918
    ["100.64.0.0", 10],    // CGNAT
    ["127.0.0.0", 8],      // loopback
    ["169.254.0.0", 16],   // link-local, cloud metadata
    ["172.16.0.0", 12],    // RFC 1918
    ["192.0.0.0", 24],     // IETF protocol assignments
    ["192.168.0.0", 16],   // RFC 1918
    ["198.18.0.0", 15],    // benchmarking
    ["224.0.0.0", 4],      // multicast
    ["240.0.0.0", 4],      // reserved, broadcast
];

export function isBlockedIPv4(ip: string): boolean {
    const n = ipv4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => {
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        return (n & mask) === (ipv4ToInt(base) & mask);
    });
}

/** Expand an IPv6 literal to eight 16-bit groups (handles :: and a dotted IPv4 tail). */
function ipv6Groups(ip: string): number[] | null {
    let addr = ip.toLowerCase().split("%")[0];
    const v4Tail = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Tail) {
        const n = ipv4ToInt(v4Tail[1]);
        addr = addr.slice(0, -v4Tail[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
    }
    const [head, tail] = addr.split("::");
    const h = head ? head.split(":") : [];
    const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
    const fill = addr.includes("::") ? 8 - h.length - t.length : 0;
    const groups = [...h, ...Array(Math.max(fill, 0)).fill("0"), ...t].map((g) => parseInt(g, 16));
    return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

export function isBlockedIPv6(ip: string): boolean {
    const g = ipv6Groups(ip);
    if (!g) return true; // unparseable: refuse
    if (g.every((x) => x === 0)) return true;                                 // ::
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;       // ::1
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judge the IPv4.
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
        const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
        return isBlockedIPv4(v4);
    }
    // NAT64 well-known prefix 64:ff9b::/96 embeds an IPv4 address too.
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
        return isBlockedIPv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
}

export function isBlockedAddress(ip: string): boolean {
    const family = isIP(ip);
    if (family === 4) return isBlockedIPv4(ip);
    if (family === 6) return isBlockedIPv6(ip);
    return true;
}

/** Strip the brackets URL keeps around an IPv6 host. */
const bareHost = (hostname: string): string => hostname.replace(/^\[|\]$/g, "");

/**
 * Checks that need no network: scheme, credentials, and hosts that are private
 * by name or by literal address. Returns a reason, or null when the URL passes.
 */
export function checkUrlSync(value: string): string | null {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return "Must be a valid http:// or https:// URL.";
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "Must be an http:// or https:// URL.";
    if (url.username || url.password) return "URLs with embedded credentials are not allowed.";
    const host = bareHost(url.hostname);
    if (!host) return "URL must include a host.";
    if (isIP(host)) {
        return isBlockedAddress(host) ? "URL points to a private, loopback or reserved address." : null;
    }
    // WHATWG URL normalises decimal, hex and octal IPv4 forms (http://2130706433/) to dotted quads,
    // so a remaining all-numeric host is malformed rather than a public name.
    if (/^[\d.]+$/.test(host)) return "URL host is not a valid address.";
    if (BLOCKED_HOSTNAMES.test(host) || BLOCKED_SUFFIXES.test(host) || !host.includes(".")) {
        return "URL points to a local or internal host name.";
    }
    return null;
}

export type Resolver = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultResolver: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

/**
 * Full check, including DNS: every address the host resolves to must be public.
 * A host that does not resolve is let through; the API will report it as
 * unreachable, and refusing here would only change the error message.
 */
export async function assertPublicUrl(value: string, resolve: Resolver = defaultResolver): Promise<void> {
    const reason = checkUrlSync(value);
    if (reason) throw new UrlPolicyError(`${reason} (${redactForMessage(value)})`);
    const host = bareHost(new URL(value).hostname);
    if (isIP(host)) return;
    let addresses: Array<{ address: string }>;
    try {
        addresses = await resolve(host);
    } catch {
        return;
    }
    if (addresses.some((a) => isBlockedAddress(a.address))) {
        throw new UrlPolicyError(`URL host resolves to a private, loopback or reserved address. (${redactForMessage(value)})`);
    }
}

/** The host, for error messages: never echo a query string or credentials back. */
function redactForMessage(value: string): string {
    try {
        return new URL(value).hostname;
    } catch {
        return "invalid URL";
    }
}

/** Tool argument keys that carry a URL or site the API will fetch. */
const URL_KEYS = new Set(["url", "urls", "domain"]);

/** The URL-valued arguments of a parsed tool call, with bare domains given https://. */
export function urlArguments(args: unknown): string[] {
    if (!args || typeof args !== "object") return [];
    const out: string[] = [];
    for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
        if (!URL_KEYS.has(key)) continue;
        for (const v of Array.isArray(value) ? value : [value]) {
            if (typeof v !== "string" || !v.trim()) continue;
            const trimmed = v.trim();
            out.push(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
        }
    }
    return out;
}

/** Run assertPublicUrl over every URL argument of a tool call. */
export async function assertPublicUrlArguments(args: unknown, resolve?: Resolver): Promise<void> {
    for (const url of urlArguments(args)) await assertPublicUrl(url, resolve);
}

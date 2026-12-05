/** Most sessions one principal may hold; opening another evicts their least recently used. */
export const MAX_SESSIONS_PER_OWNER = 50;
/** Process-wide ceiling. Past it, new sessions are refused until the sweep frees some. */
export const MAX_SESSIONS = 10_000;
/** Owners are free to mint, so the rate limit alone would let one address fill the ceiling over a day or two. */
export const MAX_SESSIONS_PER_IP = 100;

/** New sessions per client IP per window. Reconnects are cheap for a real client; this is far above them. */
export const SESSION_CREATE_WINDOW_MS = 15 * 60 * 1000;
export const SESSION_CREATE_LIMIT = 60;

/** Tool calls and resource reads per principal, across all their sessions: a generous burst, then two a second. */
export const CALL_BURST = 120;
export const CALL_REFILL_PER_SEC = 2;

/**
 * Calls one principal may have running at once. Each can hold a 32 MiB upstream
 * body, so the per-call caps alone did not bound memory once calls overlapped.
 */
export const MAX_IN_FLIGHT_PER_OWNER = 8;
/** Calls running at once across the whole process. */
export const MAX_IN_FLIGHT = 256;
/** Past this many tracked principals, idle ones are dropped. */
const MAX_TRACKED_PRINCIPALS = 20_000;
/** Largest pixel coordinate or radius an image tool accepts; well past any generated image. */
export const MAX_IMAGE_COORD = 10_000;
/** Largest serialized `responseStructure` schema getOgQuery forwards. */
export const MAX_RESPONSE_STRUCTURE_CHARS = 16_384;
/** Longest natural-language question getOgQuery forwards. */
export const MAX_QUERY_CHARS = 10_000;

/** Failed authentications per client IP per window, whether or not the request names a session. */
export const AUTH_FAIL_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_FAIL_LIMIT = 100;

/** Each subscription drives a notification every 10 seconds. */
export const MAX_SUBSCRIPTIONS = 100;
export const MAX_SUBSCRIPTION_URI_CHARS = 2048;

/** Behind a reverse proxy, trusting none would key every client on the proxy's IP and make the limiter global. */
export function resolveTrustProxy(): number | boolean {
    const raw = process.env.MCP_TRUST_PROXY;
    if (raw === undefined || raw === "") return 1;
    if (raw === "false") return false;
    const hops = Number(raw);
    return Number.isInteger(hops) && hops >= 0 ? hops : 1;
}

export class TokenBucket {
    private tokens: number;
    private last: number;

    constructor(
        private readonly capacity: number,
        private readonly refillPerSec: number,
        private readonly now: () => number = Date.now,
    ) {
        this.tokens = capacity;
        this.last = now();
    }

    /** True once the bucket has refilled completely, i.e. it carries no state worth keeping. */
    full(): boolean {
        const t = this.now();
        return this.tokens + ((t - this.last) / 1000) * this.refillPerSec >= this.capacity;
    }

    take(): boolean {
        const t = this.now();
        this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
        this.last = t;
        if (this.tokens < 1) return false;
        this.tokens -= 1;
        return true;
    }
}

// ---------------------------------------------------------------------------
// Per-principal call budget
// ---------------------------------------------------------------------------

interface PrincipalBudget {
    bucket: TokenBucket;
    inFlight: number;
}

const principals = new Map<string, PrincipalBudget>();
let totalInFlight = 0;

export type Admission =
    | { ok: true; release: () => void }
    | { ok: false; reason: "rate" | "concurrency" | "capacity" };

function prune(): void {
    for (const [owner, p] of principals) {
        if (p.inFlight === 0 && p.bucket.full()) principals.delete(owner);
    }
}

/**
 * Admit one tool call or resource read for `owner`. The budget is keyed by
 * principal rather than session, so opening more sessions buys no more calls.
 * On success the caller must call `release()` exactly once, in a finally, so a
 * throw or an upstream timeout gives the slot back.
 */
export function admitCall(owner: string): Admission {
    let p = principals.get(owner);
    if (!p) {
        if (principals.size >= MAX_TRACKED_PRINCIPALS) prune();
        p = { bucket: new TokenBucket(CALL_BURST, CALL_REFILL_PER_SEC), inFlight: 0 };
        principals.set(owner, p);
    }
    if (totalInFlight >= MAX_IN_FLIGHT) return { ok: false, reason: "capacity" };
    if (p.inFlight >= MAX_IN_FLIGHT_PER_OWNER) return { ok: false, reason: "concurrency" };
    if (!p.bucket.take()) return { ok: false, reason: "rate" };

    p.inFlight += 1;
    totalInFlight += 1;
    const held = p;
    let released = false;
    return {
        ok: true,
        release: () => {
            if (released) return;
            released = true;
            held.inFlight -= 1;
            totalInFlight -= 1;
        },
    };
}

/** Tests only. */
export function resetCallBudgets(): void {
    principals.clear();
    totalInFlight = 0;
}

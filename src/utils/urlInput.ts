import { z } from "zod";
import { checkUrlSync } from "@/utils/urlPolicy";

const MAX_URL_LENGTH = 2048;
/** The audit service's own ceiling on pages per audit. */
export const MAX_AUDIT_PAGES = 500;
/**
 * The audit service never audits more than MAX_AUDIT_PAGES of a list, so a
 * longer one bought nothing and only grew the payload.
 */
export const MAX_AUDIT_URL_LIST = MAX_AUDIT_PAGES;
/** discoverSiteUrls returns homepage text unbounded; this only stops an absurd payload. */
export const MAX_SITE_CONTEXT_CHARS = 1_000_000;

const HTTP_SCHEME = /^https?:\/\//i;

/** The upstreams only fetch http(s); any other scheme is a mistake or an injection. */
export const httpUrl = () =>
    z.string().max(MAX_URL_LENGTH).url().regex(HTTP_SCHEME, "Must be an http:// or https:// URL.")
        .superRefine((value, ctx) => {
            // Credentials and private/internal hosts (literal or by name). DNS is checked per call.
            const reason = checkUrlSync(value);
            if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason });
        });

/** Accepts a bare host (`example.com`) or an http(s) URL, matching what the API takes. */
export const siteDomain = () =>
    z.string().min(1).max(MAX_URL_LENGTH).refine(
        (v) => toSiteUrl(v) !== null,
        "Must be a domain such as example.com, or an http:// or https:// URL.",
    ).superRefine((value, ctx) => {
        const url = toSiteUrl(value);
        if (!url) return;
        const reason = checkUrlSync(url.href);
        if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason });
    });

function toSiteUrl(value: string): URL | null {
    const trimmed = value.trim();
    // Anything with a scheme must be http(s); a bare host gets https.
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[^:/]+:\d+(\/|$)/.test(trimmed);
    if (hasScheme && !HTTP_SCHEME.test(trimmed)) return null;
    try {
        const url = new URL(HTTP_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
        return url.hostname ? url : null;
    } catch {
        return null;
    }
}

const bareHostname = (hostname: string): string => hostname.replace(/^www\./i, "").toLowerCase();

/**
 * Mirrors the Open Graph Audit API's same-host rule, which
 * rejects the whole audit if any URL is off-domain. Checking here first names the
 * offending URLs instead of spending a round trip to learn the same thing.
 */
export function isUnderDomain(candidate: string, domain: string): boolean {
    const a = toSiteUrl(candidate);
    const b = toSiteUrl(domain);
    if (!a || !b) return false;
    return bareHostname(a.hostname) === bareHostname(b.hostname);
}

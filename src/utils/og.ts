import dotenv from "dotenv";
import { z } from "zod";
import { serviceUrl } from "@/utils/serviceUrl";
import {
    OG_API_TIMEOUT_MS,
    fetchWithTimeout,
    readErrorBody,
    readJson,
    readText,
    upstreamDetail,
} from "@/utils/http";

dotenv.config();

// ---------------------------------------------------------------------------
// Base URL + App ID resolution
// ---------------------------------------------------------------------------

export const getBaseUrl = (): string => {
    return serviceUrl('OG_BASE_URL', 'https://opengraph.io');
};

const getAppId = (app_id?: string): string => {
    return app_id || process.env.APP_ID || process.env.OPENGRAPH_APP_ID || '';
};

// ---------------------------------------------------------------------------
// API version map — single place to control which version each capability
// hits.  `extract` stays on 1.1 (no v3 GET route exists).
// `query` stays on 1.1 until the API's billing path check is updated for 3.0.
// ---------------------------------------------------------------------------

export const API_VERSIONS = {
    site:       '3.0',
    scrape:     '3.0',
    screenshot: '3.0',
    markdown:   '3.0',
    query:      '3.0',
    extract:    '3.0',
    // og-api registers brand only under 1.1: 3.0's smart defaults would put
    // every internal page fetch on the retry ladder and blow its time budget.
    brand:      '1.1',
} as const;

// ---------------------------------------------------------------------------
// Option interfaces
// ---------------------------------------------------------------------------

/** Shared fetch/proxy options available on all scraping endpoints. */
export interface CommonOgOptions {
    // Cache
    cache_ok?: boolean;
    max_cache_age?: number;
    // Rendering
    full_render?: boolean;
    auto_render?: boolean;
    wait_for_selector?: string;
    scroll_to_bottom?: boolean;
    load_more_selector?: string;
    load_more_clicks?: number;
    load_more_wait?: number;
    load_more_item_selector?: string;
    load_more_scroll?: boolean;
    // Language
    accept_lang?: string;
    // Proxy / retry
    use_proxy?: boolean;
    use_premium?: boolean;
    use_superior?: boolean;
    proxy_country?: string;
    auto_proxy?: boolean;
    retry?: boolean;
    max_retries?: number;
    retry_escalate?: boolean;
    // AI sanitizer
    ai_sanitize?: boolean;
    ai_sanitize_mode?: 'sanitize' | 'warn' | 'block';
}

/** Additional options exclusive to the /sites (OG data) endpoint. */
export interface SiteOptions extends CommonOgOptions {
    use_ai?: boolean;
}

export const SCREENSHOT_FORMATS = ['jpeg', 'png', 'webp'] as const;

export const SCREENSHOT_PRESETS = {
    xs: '375x812',
    sm: '1024x768',
    md: '1366x768',
    lg: '1920x1080',
} as const;

export type ScreenshotPreset = keyof typeof SCREENSHOT_PRESETS;

/** The screenshot route ignores the proxy, retry and render options, so they are not offered. */
export interface ScreenshotOptions {
    cache_ok?: boolean;
    full_page?: boolean;
    format?: typeof SCREENSHOT_FORMATS[number];
    dimensions?: ScreenshotPreset;
    quality?: number;
    dark_mode?: boolean;
    block_cookie_banner?: boolean;
    selector?: string;
    /** Comma-separated CSS selectors to hide before capture. */
    exclude_selectors?: string;
    hideSelectors?: boolean;
    capture_delay?: number;
    navigationTimeout?: number;
}

export interface QueryOptions extends CommonOgOptions {
    modelSize?: string;
}

export interface ExtractOptions extends CommonOgOptions {
    /**
     * CSS selector → label map for structured extraction.
     * Keys are output labels; values are CSS selectors.
     * When provided, the response contains a `data` object keyed by label
     * rather than a flat array of matched elements.
     * Example: { "title": "article h1", "price": ".price-box .price" }
     */
    selectors?: Record<string, string>;
}

export interface MarkdownOptions extends CommonOgOptions {
    /** Comma-separated CSS selectors — keep only matching elements. */
    include_tags?: string[];
    /** Comma-separated CSS selectors to remove; supports *regex* wildcards. */
    exclude_tags?: string[];
    /** Strip nav/header/footer/ads heuristics. Defaults to true server-side. */
    only_main_content?: boolean;
    /** Truncate the returned Markdown to this many characters. */
    max_chars?: number;
    // Chunking (server-side; requires the JSON envelope, which this client always requests)
    chunking?: boolean;
    chunk_size?: number;
    chunk_overlap?: number;
    heading_aware?: boolean;
    heading_aware_level?: number;
    max_chunks?: number;
    /** Natural-language question — ranks chunks by relevance (BM25). Requires chunking. */
    query?: string;
    query_top_k?: number;
    // Structure extraction
    include_links?: boolean;
    include_images?: boolean;
    include_headings?: boolean;
    // Envelope section toggles
    include_markdown?: boolean;
    include_metadata?: boolean;
    include_chunks?: boolean;
    // Additional render controls
    load_more_item_selector?: string;
    load_more_scroll?: boolean;
}

export const BRAND_SECTIONS = [
    'brand', 'identity', 'products', 'audiences', 'positioning',
    'messaging', 'voice', 'visual', 'links',
] as const;

export type BrandSection = typeof BRAND_SECTIONS[number];

export const BRAND_QUESTION_TYPES = ['string', 'boolean', 'number', 'string[]', 'object'] as const;

export interface BrandQuestion {
    key: string;
    question: string;
    type?: typeof BRAND_QUESTION_TYPES[number];
}

export interface BrandOptions {
    sections?: Partial<Record<BrandSection, boolean>>;
    questions?: BrandQuestion[];
    include_meta?: boolean;
    cache_ok?: boolean;
}

/** The v3 markdown JSON envelope. Every section but `usage` is conditional. */
export interface MarkdownResult {
    markdown?:  string;
    metadata?:  Record<string, any>;
    usage?:     Record<string, any>;
    chunks?:    Array<Record<string, any>>;
    headings?:  Array<Record<string, any>>;
    links?:     Array<Record<string, any>>;
    images?:    Array<Record<string, any>>;
    ai_safety?: Record<string, any> | null;
    debug?:     Record<string, any>;
    request_id?: string;
    tables_detected?: boolean;
    code_blocks_detected?: boolean;
}

// ---------------------------------------------------------------------------
// Query parameter builder
// ---------------------------------------------------------------------------

/** Parameters a caller option may never set: the credential travels in a header. */
const CREDENTIAL_PARAMS = new Set(['app_id', 'api-key', 'api_key']);

/**
 * The request header that carries the caller's key. The API accepts the key in
 * the `api-key` header, which keeps it out of URLs and so out of access logs,
 * proxy logs and error messages that echo the request line.
 */
export function credentialHeaders(appId: string): Record<string, string> {
    return { 'api-key': appId };
}

export function buildQueryParams(
    options: Record<string, any>,
    { defaultAcceptLang = true }: { defaultAcceptLang?: boolean } = {},
): string {
    const params = new URLSearchParams();

    if (defaultAcceptLang && options.accept_lang === undefined) {
        params.set('accept_lang', 'auto');
    }

    for (const [key, value] of Object.entries(options)) {
        if (value === undefined || value === null) continue;
        if (CREDENTIAL_PARAMS.has(key.toLowerCase())) continue;

        // Array params: comma-join (include_tags, exclude_tags)
        if (Array.isArray(value)) {
            if (value.length > 0) {
                params.set(key, value.join(','));
            }
        } else {
            params.set(key, String(value));
        }
    }

    return params.toString();
}

// ---------------------------------------------------------------------------
// API client functions
// ---------------------------------------------------------------------------

const SERVICE = "The OpenGraph API";

const ogFetch = (url: string, init: RequestInit = {}): Promise<Response> =>
    fetchWithTimeout(SERVICE, url, init, OG_API_TIMEOUT_MS);

/** Without this, a non-2xx body is handed back as data. */
async function throwFailed(label: string, response: Response): Promise<never> {
    const detail = upstreamDetail(await readErrorBody(SERVICE, response), response.status);
    throw new Error(`${label} request failed: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`);
}

/** Scrape raw HTML from a URL via /api/3.0/scrape. */
export const scrapeSite = async (
    url: string,
    app_id?: string,
    options: CommonOgOptions = {},
): Promise<string> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    const qs = buildQueryParams(options);
    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.scrape}/scrape/${encodeURIComponent(url)}?${qs}`,
        { headers: { ...credentialHeaders(actualAppId), "Referrer": "mcp" } },
    );
    if (!response.ok) await throwReasonFailed("scrape", response);
    return readText(SERVICE, response);
};

const OGScreenshotResponseSchema = z.object({
    screenshotUrl: z.string(),
    message: z.string().optional(),
    warnings: z.array(z.string()).optional().catch(undefined),
});

/** Failure reasons og-api may put in a screenshot error body (shared screenshot contract). */
export const SCREENSHOT_FAILURE_TEXT: Record<string, string> = {
    timeout:              "The page did not finish loading in time.",
    site_unreachable:     "The site could not be reached.",
    blocked_target:       "That address cannot be captured.",
    too_large:            "The screenshot was too large to return. Try a smaller size or turn off full page.",
    render_error:         "The page could not be captured.",
    renderer_unavailable: "The screenshot service is busy or unavailable. Try again shortly.",
    upload_failed:        "The screenshot was taken but could not be stored. Try again.",
    invalid_request:      "The request options were rejected.",
    gateway_timeout:      "The screenshot service did not answer in time.",
};

/** Failure reasons og-api may put in a scrape error body (shared contract, `scrape.reasons`). */
export const SCRAPE_FAILURE_TEXT: Record<string, string> = {
    invalid_request:      "The request was rejected. Check the URL and the options.",
    blocked_target:       "That address cannot be scraped.",
    plan_required:        "An option you asked for is not on your plan. Try again without it.",
    not_found:            "The page does not exist. Check the URL. This result is charged.",
    site_blocked:         "The site refused the request. Try again with use_proxy: true. Proxies cost more credits per request.",
    site_error:           "The site returned an error. Try again later, or check the URL.",
    site_unreachable:     "The site could not be reached. Check that the address is right and the site is up.",
    timeout:              "The site did not answer in time. Try full_render: true, or try again.",
    too_large:            "The page is over the size limit, so its HTML cannot be returned.",
    unsupported_content:  "The URL points to a file such as a PDF or an image, not a web page, so there is no HTML to return.",
    content_blocked:      "The safety check blocked the page because it looks like it holds instructions aimed at AI models. This result is charged.",
    proxy_unavailable:    "Our proxy service is busy right now. Try again shortly.",
    render_error:         "The page could not be rendered in a browser. Try again, or try without full_render.",
    renderer_unavailable: "Our page rendering service is busy right now. Try again shortly.",
    internal_error:       "Something went wrong on our side. Try again shortly.",
    gateway_timeout:      "The request took too long to finish. Try again shortly.",
};

const FAILURES = {
    screenshot: { label: "Screenshot API", text: SCREENSHOT_FAILURE_TEXT, withDetail: ["invalid_request"], targetStatus: false },
    scrape:     { label: "Scrape API", text: SCRAPE_FAILURE_TEXT, withDetail: ["invalid_request", "plan_required"], targetStatus: true },
} as const;

/** Explains a failure by its contract reason; message text is never matched, since upstreamDetail drops some of it. */
async function throwReasonFailed(product: keyof typeof FAILURES, response: Response): Promise<never> {
    const { label, text, withDetail, targetStatus } = FAILURES[product];
    const body = await readErrorBody(SERVICE, response) as any;
    const prefix = `${label} request failed: ${response.status} ${response.statusText}`;
    const known = (r: unknown): r is string =>
        typeof r === "string" && Object.prototype.hasOwnProperty.call(text, r);
    // The gateway's own 504 has an empty body and names the reason only in a header.
    const header = response.headers?.get?.("x-failure-reason");
    const reason = known(body?.reason) ? body.reason : known(header) ? header : undefined;
    const detail = upstreamDetail(body, response.status);

    if (reason) {
        const extra = (withDetail as readonly string[]).includes(reason) && detail ? ` ${detail}` : "";
        const site = targetStatus ? siteStatus(response) : undefined;
        const answered = site ? ` The site answered ${site}.` : "";
        throw new Error(`${prefix} — ${text[reason]}${answered}${extra}`);
    }
    throw new Error(`${prefix}${detail ? ` — ${detail}` : ''}`);
}

function siteStatus(response: Response): number | undefined {
    const raw = response.headers?.get?.("x-target-status")?.trim();
    if (!raw || !/^\d{3}$/.test(raw)) return undefined;
    const status = Number(raw);
    return status >= 100 && status <= 599 ? status : undefined;
}

/** Capture a screenshot and return the hosted URL via /api/3.0/screenshot. */
export const getScreenshotUrl = async (
    url: string,
    app_id?: string,
    options: ScreenshotOptions = {},
): Promise<{ screenshotUrl: string; message?: string; warnings?: string[] }> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    const qs = buildQueryParams(options, { defaultAcceptLang: false });
    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.screenshot}/screenshot/${encodeURIComponent(url)}?${qs}`,
        { headers: { ...credentialHeaders(actualAppId), "Referrer": "mcp" } },
    );
    if (!response.ok) await throwReasonFailed("screenshot", response);
    const data = await readJson(SERVICE, response);
    return OGScreenshotResponseSchema.parse(data);
};

/** Fetch OG / hybrid / HTML-inferred metadata via /api/3.0/site. */
export const getSiteOgData = async (
    url: string,
    app_id?: string,
    options: SiteOptions = {},
): Promise<{ hybridGraph: any; openGraph: any; htmlInferred: any; requestInfo?: any }> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    const qs = buildQueryParams(options);
    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.site}/site/${encodeURIComponent(url)}?${qs}`,
        { headers: { ...credentialHeaders(actualAppId), "Referrer": "mcp" } },
    );
    if (!response.ok) await throwFailed("Site API", response);
    const data = await readJson(SERVICE, response) as {
        hybridGraph: any;
        openGraph: any;
        htmlInferred: any;
        requestInfo?: any;
        is_cache?: boolean;
    };
    return {
        hybridGraph:  data.hybridGraph,
        openGraph:    data.openGraph,
        htmlInferred: data.htmlInferred,
        requestInfo:  pickRequestInfo(data.requestInfo, data.is_cache),
    };
};

// og-api merges its whole options object into requestInfo, including the
// caller's organization, plan and usage counters; only page facts go to the model.
// og-api reports is_cache beside requestInfo, not inside it.
const REQUEST_INFO_FIELDS = ["responseCode", "redirects", "host", "responseContentType", "responseLength"] as const;

export function pickRequestInfo(info: unknown, isCache?: unknown): Record<string, unknown> | undefined {
    const picked: Record<string, unknown> = {};
    if (typeof isCache === "boolean") picked.is_cache = isCache;
    if (info && typeof info === "object") {
        for (const key of REQUEST_INFO_FIELDS) {
            if (key in info) picked[key] = (info as Record<string, unknown>)[key];
        }
    }
    return Object.keys(picked).length ? picked : undefined;
}

/** Ask a natural-language question about page content via /api/1.1/query. */
export const querySite = async (
    site: string,
    query: string,
    responseStructure?: any,
    app_id?: string,
    options: QueryOptions = {},
): Promise<any> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    const encodedSite = encodeURIComponent(site);
    const qs = buildQueryParams(options);
    const url = `${getBaseUrl()}/api/${API_VERSIONS.query}/query/${encodedSite}?${qs}`;
    const body: any = { query };
    if (responseStructure !== undefined) {
        body.responseStructure = responseStructure;
    }
    const response = await ogFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...credentialHeaders(actualAppId), "Referrer": "mcp" },
        body: JSON.stringify(body),
    });
    if (!response.ok) await throwFailed("Query API", response);
    return readJson(SERVICE, response);
};

/**
 * Extract HTML elements or structured CSS-selector data via /api/3.0/extract (POST).
 *
 * Pass `html_elements` for tag-name-based extraction (e.g. ['h1','p','a']).
 * Pass `options.selectors` for CSS-selector-based structured extraction
 * (e.g. { title: 'article h1', price: '.price' }) — returns a keyed `data` object.
 * Fetch/proxy/cache options go in the query string; content params go in the POST body.
 */
export const extractHtmlElements = async (
    url: string,
    html_elements: string[],
    app_id?: string,
    options: ExtractOptions = {},
): Promise<any> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }

    // Destructure selectors out so they don't end up in query params
    const { selectors, ...fetchOptions } = options;
    const qs = buildQueryParams(fetchOptions);

    const body: Record<string, any> = {
        site: url,
        html_elements: html_elements.length > 0 ? html_elements.join(',') : 'title,h1,h2,h3,h4,h5,p',
    };
    if (selectors && Object.keys(selectors).length > 0) {
        body.selectors = selectors;
    }

    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.extract}/extract?${qs}`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...credentialHeaders(actualAppId), 'Referrer': 'mcp' },
            body: JSON.stringify(body),
        },
    );

    if (!response.ok) await throwFailed("Extract API", response);

    return readJson(SERVICE, response);
};

/** Convert a URL's HTML to clean Markdown via /api/3.0/markdown. */
export const getSiteMarkdown = async (
    url: string,
    app_id?: string,
    options: MarkdownOptions = {},
): Promise<MarkdownResult> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    // format is fixed by this client, not the caller: the structured envelope is
    // what lets the tool surface metadata, usage and safety alongside the prose.
    const qs = buildQueryParams({ ...options, format: 'json' });
    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.markdown}/markdown/${encodeURIComponent(url)}?${qs}`,
        { headers: { ...credentialHeaders(actualAppId), "Referrer": "mcp", "Accept": "application/json" } },
    );

    const body = await readText(SERVICE, response);
    if (!response.ok) {
        // A block (422) carries an ai_safety report whose signals include the
        // literal matched injection text. Echoing the raw body would hand the
        // model the very strings the block exists to withhold, so only the
        // message and risk level are surfaced.
        let detail: string;
        try {
            const parsed = JSON.parse(body);
            const risk = parsed?.ai_safety?.risk_level;
            detail = [upstreamDetail(parsed, response.status), risk ? `risk: ${risk}` : null]
                .filter(Boolean).join(' — ') || response.statusText;
        } catch {
            detail = response.statusText;
        }
        throw new Error(`Markdown API request failed: ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`);
    }

    // An API deployment that predates the JSON envelope still answers
    // text/markdown. Treat the body as prose rather than throwing on parse.
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("json")) {
        return { markdown: body };
    }
    try {
        return JSON.parse(body) as MarkdownResult;
    } catch {
        // Claimed JSON and wasn't: a truncated or intercepted envelope. Handing
        // that to the model as prose would disguise a transport failure.
        throw new Error("Markdown API returned a malformed JSON envelope.");
    }
};

/** Build a structured brand profile for a site via /api/1.1/brand (POST). */
export const getBrandIntelligence = async (
    url: string,
    app_id?: string,
    options: BrandOptions = {},
): Promise<Record<string, any>> => {
    const actualAppId = getAppId(app_id);
    if (!actualAppId) {
        throw new Error("OpenGraph app_id is required. Provide it as an argument or set OPENGRAPH_APP_ID environment variable.");
    }
    const { cache_ok, ...body } = options;
    // format is not forwarded: JSON is the profile, and markdown would leave
    // structuredContent empty.
    const qs = buildQueryParams({ cache_ok });
    const response = await ogFetch(
        `${getBaseUrl()}/api/${API_VERSIONS.brand}/brand/${encodeURIComponent(url)}?${qs}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", ...credentialHeaders(actualAppId), "Referrer": "mcp" },
            body: JSON.stringify(body),
        },
    );
    if (!response.ok) await throwFailed("Brand Intelligence API", response);
    return readJson<Record<string, any>>(SERVICE, response);
};

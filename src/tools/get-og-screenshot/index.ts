import BaseTool from "@/tools/base";
import { ToolNames } from "@/tools/constants";
import { z } from "zod";
import { httpUrl } from "@/utils/urlInput";
import { getScreenshotUrl, SCREENSHOT_FORMATS, SCREENSHOT_PRESETS, ScreenshotPreset } from "@/utils/og";
import { formatScreenshot, formatError, toResult } from "@/utils/format";
import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const PRESET_LIST = Object.entries(SCREENSHOT_PRESETS).map(([k, size]) => `${k} (${size})`).join(", ");
const PRESET_BY_SIZE: Record<string, ScreenshotPreset> = Object.fromEntries(
    Object.entries(SCREENSHOT_PRESETS).map(([k, size]) => [size, k as ScreenshotPreset]),
);
const PRESET_KEYS = Object.keys(SCREENSHOT_PRESETS) as [ScreenshotPreset, ...ScreenshotPreset[]];

class GetOgScreenshotTool extends BaseTool {
    private appId: string;

    constructor(appId = '') {
        super();
        this.appId = appId;
    }

    name = ToolNames.GET_OG_SCREENSHOT;
    description =
        "Capture a screenshot of any URL via the OpenGraph.io API (v3). " +
        "Supports full-page or viewport captures, four viewport size presets (" + PRESET_LIST + "), dark mode, " +
        "image format/quality control, cookie-banner dismissal, and CSS selector-based element targeting or exclusion.\n\n" +
        "Returns a `screenshotUrl` — a hosted URL pointing to the screenshot image file, not inline image data. " +
        "Use this URL directly in a browser, an <img> tag, or pass it to another tool.\n\n" +
        "Pick the right tool:\n" +
        "  getOgData        → Open Graph tags, social preview metadata (title, description, image, favicon)\n" +
        "  getOgMarkdown    → Clean readable text / article prose — ideal for feeding into an LLM\n" +
        "  getOgScrapeData  → Raw HTML — use when you need to do your own parsing or link extraction\n" +
        "  getOgExtract     → Targeted elements by tag (html_elements) or named CSS selectors (selectors)\n" +
        "  getOgScreenshot  → Visual capture of a page as an image\n" +
        "  getOgQuery       → Natural-language question answered from page content (100–200 credits/request)";

    annotations = {
        title: "Screenshot URL",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    };

    inputSchema = z.object({
        url: httpUrl().describe("URL of the webpage to screenshot."),
        // Screenshot-specific
        full_page: z.boolean().optional().describe(
            "Capture the full scrollable page height. Defaults to false (viewport only).",
        ),
        // jpg was the old name; og-api only accepts jpeg.
        format: z.preprocess(
            (v) => (v === "jpg" ? "jpeg" : v),
            z.enum(SCREENSHOT_FORMATS),
        ).optional().describe(
            "Image format: jpeg, png or webp. Defaults to jpeg.",
        ),
        // The WxH strings are what earlier releases accepted.
        dimensions: z.preprocess(
            (v) => (typeof v === "string" && Object.prototype.hasOwnProperty.call(PRESET_BY_SIZE, v) ? PRESET_BY_SIZE[v] : v),
            z.enum(PRESET_KEYS, {
                errorMap: () => ({ message: `dimensions must be one of ${PRESET_LIST}.` }),
            }),
        ).optional().describe(
            `Viewport size preset: ${PRESET_LIST}. Defaults to md. Other sizes are not supported.`,
        ),
        quality: z.number().int().min(10).max(80).optional().describe(
            "Image quality 10–80, rounded to steps of 10. Only applies to jpeg and webp. Defaults to 80.",
        ),
        dark_mode: z.boolean().optional().describe(
            "Enable dark mode (prefers-color-scheme: dark). Defaults to false.",
        ),
        block_cookie_banner: z.boolean().optional().describe(
            "Dismiss cookie consent banners before capturing. Defaults to true; set false to keep them.",
        ),
        selector: z.string().optional().describe(
            "CSS selector — crop the screenshot to just this element.",
        ),
        exclude_selectors: z.string().optional().describe(
            "Comma-separated CSS selectors to hide (set visibility: hidden) before capturing.",
        ),
        hideSelectors: z.boolean().optional().describe(
            "Only with selector: dim and grey out everything except the chosen element. Defaults to false.",
        ),
        capture_delay: z.number().int().min(0).max(10000).transform((ms) => Math.min(ms, 5000)).optional().describe(
            "Milliseconds to wait after page load before capturing (0–5 000; higher values are capped at 5 000). Defaults to 0.",
        ),
        navigationTimeout: z.number().int().min(1000).max(60000).optional().describe(
            "Navigation timeout in milliseconds. Defaults to 10 000; values above about 20 000 are capped by the renderer.",
        ),
        cache_ok: z.boolean().optional().describe(
            "Use cached results. Set to false to bypass cache. Defaults to true.",
        ),
    });

    outputSchema = z.object({
        url:           z.string().describe("Source URL that was screenshotted"),
        screenshotUrl: z.string().describe("Hosted URL of the screenshot image"),
        dimensions:    z.string().optional().describe("Viewport preset requested; the API does not confirm it"),
        format:        z.string().optional().describe("Image format requested; the API does not confirm it"),
        fullPage:      z.boolean().optional().describe("Whether a full-page capture was requested"),
        warnings:      z.array(z.string()).optional().describe("Capture warnings, e.g. blank_page or site_blocked"),
    });

    async execute(args: z.infer<typeof this.inputSchema>): Promise<CallToolResult> {
        try {
            const { url, ...options } = args;
            const result = await getScreenshotUrl(url, this.appId, options);
            return toResult(
                formatScreenshot(url, {
                    screenshotUrl: result.screenshotUrl,
                    message:       result.message,
                    dimensions:    options.dimensions,
                    format:        options.format,
                    fullPage:      options.full_page,
                    warnings:      result.warnings,
                }),
            );
        } catch (error: unknown) {
            const reason = error instanceof Error ? error.message : String(error);
            return toResult(formatError("Screenshot URL", reason));
        }
    }
}

export default GetOgScreenshotTool;

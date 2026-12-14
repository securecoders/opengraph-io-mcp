import { z } from "zod";
import { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export interface ToolAnnotations {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
}

// zod 4's converter adds details the published schemas never had (and ChatGPT's strict
// validation rejects some of them), and omits additionalProperties:false on inputs.
function toClientSchema(schema: z.ZodType<any>, io: "input" | "output"): Record<string, unknown> {
    const tidy = (node: unknown): void => {
        if (Array.isArray(node)) return node.forEach(tidy);
        if (node === null || typeof node !== "object") return;
        const n = node as Record<string, any>;
        if (n.properties && n.additionalProperties === undefined) n.additionalProperties = false;
        if (n.propertyNames && n.propertyNames.type === "string" && Object.keys(n.propertyNames).length === 1) delete n.propertyNames;
        if (n.items && Object.keys(n.items).length === 0) delete n.items;
        if (n.maximum === Number.MAX_SAFE_INTEGER) delete n.maximum;
        if (n.minimum === Number.MIN_SAFE_INTEGER) delete n.minimum;
        Object.values(n).forEach(tidy);
    };
    const json = z.toJSONSchema(schema, { target: "draft-07", io });
    tidy(json);
    return json;
}

abstract class BaseTool {
    constructor() {}

    abstract name:        string;
    abstract description: string;

    abstract inputSchema:  z.ZodType<any>;
    abstract outputSchema: z.ZodType<any>;

    annotations?: ToolAnnotations;

    abstract execute(args: any): Promise<CallToolResult>;

    toToolType(): Tool {
        return {
            name: this.name,
            description: this.description,
            inputSchema: toClientSchema(this.inputSchema, "input") as Tool["inputSchema"],
            outputSchema: toClientSchema(this.outputSchema, "output") as Tool["outputSchema"],
            ...(this.annotations && { annotations: this.annotations }),
        };
    }

    // The published schema forbids undeclared fields and ChatGPT enforces that, so
    // anything an upstream adds beyond the schema is dropped here.
    conformOutput(result: CallToolResult): CallToolResult {
        if (result.isError || result.structuredContent === undefined) return result;
        const parsed = this.outputSchema.safeParse(result.structuredContent);
        return parsed.success ? { ...result, structuredContent: parsed.data } : result;
    }
}
export default BaseTool;

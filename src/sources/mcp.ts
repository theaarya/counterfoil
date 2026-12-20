// The little of an MCP client the connectors use: the SDK's Client fits it, and so does a test's stand-in.

export interface McpToolResult {
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpToolCaller {
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<McpToolResult>;
}

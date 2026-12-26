import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { INSTRUCTIONS, registerTools } from "./register-tools.ts";

const server = new McpServer(
  { name: "dualsport", version: "0.1.0" },
  { instructions: INSTRUCTIONS }
);

registerTools(server);

await server.connect(new StdioServerTransport());
process.stderr.write("dualsport MCP server ready\n");

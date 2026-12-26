import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import http from "node:http";
import { INSTRUCTIONS, registerTools } from "./register-tools.ts";

const PORT = parseInt(process.env.PORT ?? "3456");
const API_KEY = process.env.MCP_API_KEY ?? "";

const sessions = new Map<string, { transport: StreamableHTTPServerTransport }>();

function checkAuth(req: http.IncomingMessage): boolean {
  if (!API_KEY) return true;
  const auth = req.headers["authorization"] ?? "";
  return auth === `Bearer ${API_KEY}`;
}

const httpServer = http.createServer(async (req, res) => {
  if (req.url === "/health") {
    res.writeHead(200).end("ok");
    return;
  }

  if (req.url !== "/mcp") {
    res.writeHead(404).end("not found");
    return;
  }

  if (!checkAuth(req)) {
    res.writeHead(401, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: "unauthorized" }));
    return;
  }

  if (req.method === "DELETE") {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId && sessions.has(sessionId)) {
      await sessions.get(sessionId)!.transport.close();
      sessions.delete(sessionId);
    }
    res.writeHead(200).end();
    return;
  }

  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  if (sessionId && sessions.has(sessionId)) {
    await sessions.get(sessionId)!.transport.handleRequest(req, res);
    return;
  }

  // New session
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, { transport });
    },
  });

  transport.onclose = () => {
    const id = transport.sessionId;
    if (id) sessions.delete(id);
  };

  const server = new McpServer(
    { name: "dualsport", version: "0.1.0" },
    { instructions: INSTRUCTIONS }
  );
  registerTools(server);
  await server.connect(transport);
  await transport.handleRequest(req, res);
});

httpServer.listen(PORT, "127.0.0.1", () => {
  process.stderr.write(`dualsport MCP HTTP server listening on 127.0.0.1:${PORT}\n`);
});

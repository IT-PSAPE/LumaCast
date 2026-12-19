// The agent endpoint's transport. Lumaflux's MCP server runs in the main
// process behind a loopback HTTP endpoint (bearer token, 127.0.0.1 only, no
// browser origins, bounded request bodies, capped sessions). The tools it
// serves are registered in ./tools.ts. The stdio bridge in this folder is the
// client-facing half: it is built to a single standalone file so an external
// MCP client can spawn it with `node` and it can reach the endpoint.
import { JsonRequestLimitError, readBoundedJsonRequest } from "@lumacast/desktop";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { Commands } from "@lumacast/photo-library";
import { createMcpServer, MCP_REQUEST_LIMITS } from "./tools";

export { assertAllowed, createMcpServer, MCP_REQUEST_LIMITS } from "./tools";

export async function startMcp(
  commands: Commands,
  options: { token: string; roots: string[]; port?: number },
) {
  const sessions = new Map<
    string,
    {
      transport: StreamableHTTPServerTransport;
      server: McpServer;
      lastUsed: number;
    }
  >();
  const http = createServer((req, res) => void handleRequest(req, res));
  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const deny = (status: number, message: string) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    };
    const auth = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${options.token}`);
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      deny(401, "Authentication required");
      return;
    }
    if (
      req.headers.origin ||
      !/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? "")
    ) {
      deny(403, "Only local agent clients are allowed");
      return;
    }
    if (req.url !== "/mcp") {
      deny(404, "Not found");
      return;
    }
    let initialized: { transport: StreamableHTTPServerTransport; server: McpServer } | undefined;
    let aborted = false;
    let closeInitialization: (() => Promise<void>) | undefined;
    const onResponseClose = () => {
      if (res.writableFinished) return;
      aborted = true;
      if (closeInitialization) void closeInitialization().catch(() => {});
    };
    try {
      const sessionId = req.headers["mcp-session-id"];
      let session =
        typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
      const body = req.method === "POST" ? await readBoundedJsonRequest(req, MCP_REQUEST_LIMITS) : undefined;
      if (!session) {
        if (sessionId) {
          deny(404, "Session not found");
          return;
        }
        if (req.method !== "POST" || !isInitializeRequest(body)) {
          deny(400, "Initialize a session first");
          return;
        }
        if (sessions.size >= 16) {
          deny(429, "Too many agent sessions");
          return;
        }
        const server = createMcpServer(commands, options.roots);
        const transport: StreamableHTTPServerTransport =
          new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            maxRequestBodySize: MCP_REQUEST_LIMITS.maxBytes,
            onsessioninitialized: (id: string): void => {
              sessions.set(id, { transport, server, lastUsed: Date.now() });
            },
          });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
          void server.close();
        };
        initialized = { transport, server };
        let closing: Promise<void> | undefined;
        closeInitialization = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
          return closing ??= server.close();
        };
        res.once("close", onResponseClose);
        await server.connect(transport);
        if (aborted || res.destroyed) return;
        session = { transport, server, lastUsed: Date.now() };
      }
      session.lastUsed = Date.now();
      await session.transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent && !res.destroyed) {
        if (e instanceof JsonRequestLimitError) res.setHeader("Connection", "close");
        deny(e instanceof JsonRequestLimitError ? e.status : 400, (e as Error).message);
      }
    } finally {
      res.off("close", onResponseClose);
      // A malformed initialization must not leave an untracked transport alive.
      if (initialized && (!initialized.transport.sessionId || aborted || (res.destroyed && !res.writableFinished))) {
        await closeInitialization!();
      }
    }
  }
  const expiry = setInterval(() => {
    for (const [id, session] of sessions) {
      if (Date.now() - session.lastUsed > 30 * 60 * 1000) {
        sessions.delete(id);
        void session.server.close();
      }
    }
  }, 60_000);
  expiry.unref();
  http.requestTimeout = 30000;
  http.headersTimeout = 10000;
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("Could not start MCP");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: async () => {
      clearInterval(expiry);
      await Promise.all([...sessions.values()].map((s) => s.server.close()));
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

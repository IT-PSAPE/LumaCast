// The agent endpoint's transport. LumaFlux's MCP server runs in the main
// process behind a loopback HTTP endpoint (bearer token, 127.0.0.1 only, no
// browser origins, bounded request bodies, capped sessions). The tools it
// serves are in ./tools.ts, and who may call them is decided in ./service.ts.
// The stdio bridge in this folder is the client-facing half: it is built to a
// single standalone file so an external MCP client can spawn it with `node`
// and it can reach the endpoint.
import { JsonRequestLimitError, readBoundedJsonRequest } from "@lumacast/desktop";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

export const MCP_REQUEST_LIMITS = { maxBytes: 1_048_576, maxBatchMessages: 100, maxElements: 100_000, maxDepth: 64 } as const;

/** What one token opens. A session belongs to the one it started with. */
export interface McpAccess {
  /** The tools for a new session. */
  createServer(): McpServer;
}
/** A session nobody holds a connection to still counts as connected for this long. */
const CONNECTED_MS = 2 * 60_000;

/** `accessFor`: what a bearer token opens now, or null. */
export async function startMcp(accessFor: (token: string) => McpAccess | null, port = 0) {
  const sessions = new Map<
    string,
    {
      transport: StreamableHTTPServerTransport;
      server: McpServer;
      lastUsed: number;
      access: McpAccess;
      /** Responses still open, the client's listening stream among them. */
      open: number;
    }
  >();
  const http = createServer((req, res) => void handleRequest(req, res));
  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const deny = (status: number, message: string) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    };
    const access = accessFor(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
    if (!access) {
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
      if (!session || session.access !== access) {
        if (sessionId) {
          deny(404, "Session not found");
          return;
        }
        if (req.method !== "POST" || !isInitializeRequest(body)) {
          deny(400, "Initialize a session first");
          return;
        }
        // Counted apart, so one way in cannot shut another out.
        if ([...sessions.values()].filter((one) => one.access === access).length >= 16) {
          deny(429, "Too many agent sessions");
          return;
        }
        const server = access.createServer();
        const transport: StreamableHTTPServerTransport =
          new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            maxRequestBodySize: MCP_REQUEST_LIMITS.maxBytes,
            onsessioninitialized: (id: string): void => {
              sessions.set(id, { transport, server, lastUsed: Date.now(), access, open: 0 });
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
        session = { transport, server, lastUsed: Date.now(), access, open: 0 };
      }
      const used = session;
      used.lastUsed = Date.now();
      used.open += 1;
      res.once("close", () => {
        used.open -= 1;
        used.lastUsed = Date.now();
      });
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
      if (!session.open && Date.now() - session.lastUsed > 30 * 60 * 1000) {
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
    http.listen(port, "127.0.0.1", resolve);
  });
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("Could not start MCP");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    /** The servers of sessions someone is still at the other end of. */
    connected: (access: McpAccess) =>
      [...sessions.values()].filter((one) => one.access === access && (one.open > 0 || Date.now() - one.lastUsed < CONNECTED_MS)).map(({ server }) => server),
    /** Ends every session of an access that no longer counts. */
    end: async (access: McpAccess) => {
      const ended = [...sessions].filter(([, one]) => one.access === access);
      for (const [id] of ended) sessions.delete(id);
      await Promise.all(ended.map(([, { server }]) => server.close()));
    },
    close: async () => {
      clearInterval(expiry);
      await Promise.all([...sessions.values()].map((s) => s.server.close()));
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

// What an outside app starts to reach LumaFlux. It only carries messages
// between the app and LumaFlux, so both see the other as it is: the app's own
// name, and whether it can put a question to the person.
import { readFile } from "node:fs/promises";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { InitializeResultSchema, isJSONRPCRequest, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";
async function main() {
  const configPath = process.argv[2];
  if (!configPath)
    throw new Error(
      "Pass the connection file path shown under Settings › Assistant in LumaFlux.",
    );
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const url = new URL(config.url);
  if (url.hostname !== "127.0.0.1" || url.protocol !== "http:")
    throw new Error("Connection must use loopback HTTP");
  const app = new StdioServerTransport();
  const lumaflux = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${config.token}` } },
  });
  app.onmessage = (message) => {
    lumaflux.send(message).catch((error: Error) => {
      if (!isJSONRPCRequest(message)) return;
      void app.send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: `LumaFlux did not answer: ${error.message}` } });
    });
  };
  lumaflux.onmessage = (message) => {
    const started = isJSONRPCResultResponse(message) ? InitializeResultSchema.safeParse(message.result) : null;
    if (started?.success) lumaflux.setProtocolVersion(started.data.protocolVersion);
    void app.send(message);
  };
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await lumaflux.terminateSession().catch(() => {});
    await lumaflux.close();
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void close());
  process.on("SIGTERM", () => void close());
  process.stdin.on("end", () => void close());
  await lumaflux.start();
  await app.start();
}
main().catch((e) => {
  console.error(
    `LumaFlux MCP: ${(e as Error).message}. Open LumaFlux and allow apps under Settings › Assistant.`,
  );
  process.exit(1);
});

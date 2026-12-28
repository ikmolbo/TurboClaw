/** A tiny MCP server for the tests: answers on stdin and stdout, with one tool. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

if (!process.env.FAKE_KEY) throw new Error("No key");
const server = new McpServer({ name: "fake", version: "1.0.0" });
server.registerTool("say_hello", { description: "Says hello" }, async () => ({ content: [{ type: "text", text: "hello" }] }));
await server.connect(new StdioServerTransport());

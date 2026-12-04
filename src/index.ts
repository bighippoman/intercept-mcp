#!/usr/bin/env node
import { createRequire } from "node:module";

const args = process.argv.slice(2);
if (args[0] === "doctor") {
  const { doctorMain } = await import("./doctor.js");
  process.exitCode = await doctorMain(args.slice(1));
} else if (args[0] === "--version" || args[0] === "-v") {
  console.log(createRequire(import.meta.url)("../package.json").version);
} else if (args[0] === "--help" || args[0] === "-h") {
  console.log("Usage: intercept-mcp [serve]\n       intercept-mcp doctor [--json] [--offline]\n       intercept-mcp --version\n\nWith no arguments, starts the MCP server over stdio.\nDoctor checks local configuration, the MCP handshake and public retrieval providers.");
} else if (args.length === 0 || (args.length === 1 && args[0] === "serve")) {
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { createServer } = await import("./server.js");
  await createServer().connect(new StdioServerTransport());
} else {
  console.error("Unknown command. Run intercept-mcp --help for available commands.");
  process.exitCode = 2;
}

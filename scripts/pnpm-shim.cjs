#!/usr/bin/env node
// Reuse the exact pnpm CLI that invoked the workspace script when available.
// Corepack-only Windows environments expose no standalone pnpm shim, while
// offline standalone-pnpm environments must not require a Corepack download.
const { spawnSync } = require("node:child_process");

const args = process.argv.slice(2);
const execPath = process.env.npm_execpath;
const invokedPnpm = typeof execPath === "string" && execPath.toLowerCase().includes("pnpm");
const jsEntryPoint = invokedPnpm && (execPath.toLowerCase().endsWith(".js") || execPath.toLowerCase().endsWith(".cjs"));
const result = invokedPnpm
  ? jsEntryPoint
    ? spawnSync(process.execPath, [execPath, ...args], { stdio: "inherit" })
    : spawnSync(execPath, args, { stdio: "inherit" })
  : spawnSync("corepack", ["pnpm", ...args], { stdio: "inherit", shell: process.platform === "win32" });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);

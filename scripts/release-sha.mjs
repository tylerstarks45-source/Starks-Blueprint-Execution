import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const isReleaseSha = (value) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const gitOptions = {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
};

export function getReleaseSha() {
  const supplied = process.env.RELEASE_SHA;
  let head;
  try {
    head = execFileSync("git", ["rev-parse", "HEAD"], gitOptions).trim();
  } catch {
    // Source archives may omit Git metadata. They can supply the source SHA at build time.
  }
  if (supplied && (!isReleaseSha(supplied) || (head && supplied !== head))) {
    throw new Error("RELEASE_SHA must be the full lowercase Git SHA of the source being built.");
  }
  if (head && execFileSync("git", ["status", "--porcelain"], gitOptions)) {
    if (supplied) throw new Error("Build from a clean checkout to mark the release with RELEASE_SHA.");
    return null;
  }
  return supplied || (isReleaseSha(head) ? head : null);
}

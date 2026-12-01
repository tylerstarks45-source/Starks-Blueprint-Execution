import { isReleaseSha } from "./release-sha.mjs";

async function smoke(origin, sha, rollout) {
  async function get(path, contentType) {
    const response = await fetch(new URL(path, origin), {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const type = response.headers.get("content-type")?.split(";")[0];
    if (response.status !== 200 || !contentType.test(type ?? "")) {
      throw new Error(`${path} returned HTTP ${response.status} (${type ?? "no content type"})`);
    }
    return response;
  }

  for (const [path, status] of [["/api/healthz", "ok"], ["/api/readyz", "ready"]]) {
    const response = await get(path, /^application\/json$/i);
    if (response.headers.get("x-starks-release") !== sha) throw new Error(`${path} served a different or unmarked release`);
    if (response.headers.get("x-starks-public-rollout") !== rollout) throw new Error(`${path} did not report public rollout ${rollout}`);
    const body = await response.json();
    if (body.status !== status || (status === "ready" && body.db !== "ok")) throw new Error(`${path} did not report ${status}`);
    console.log(`PASS ${path} (${status}, rollout ${rollout})`);
  }

  const entrypoints = new Set();
  for (const path of ["/", "/pricing", "/missions"]) {
    const response = await get(path, /^text\/html$/i);
    const html = await response.text();
    const meta = html.match(/<meta name="starks-release" content="([a-f0-9]{40})"/i);
    if (meta?.[1] !== sha) throw new Error(`${path} served a different or unmarked release`);
    const script = html.match(/<script type="module"[^>]+src="(\/assets\/[^"\/]+\.js)"/i);
    if (!script) throw new Error(`${path} does not reference a built entry script`);
    entrypoints.add(script[1]);
    console.log(`PASS ${path} (matching web release)`);
  }
  for (const path of entrypoints) {
    const response = await get(path, /^(?:application|text)\/(?:javascript|ecmascript)$/i);
    await response.body?.cancel();
    console.log(`PASS ${path} (JavaScript served)`);
  }
  console.log(`Release ${sha} passed on ${origin.origin}.`);
}

try {
  const [url, sha, rollout = "closed", ...extra] = process.argv.slice(2);
  if (!url || !isReleaseSha(sha) || !["closed", "open"].includes(rollout) || extra.length) {
    throw new Error("Usage: release:smoke <origin> <full-git-sha> [closed|open]");
  }
  const origin = new URL(url);
  const localHttp = origin.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  if ((!localHttp && origin.protocol !== "https:") || origin.pathname !== "/" || origin.username ||
      origin.password || origin.search || origin.hash) {
    throw new Error("Use an HTTPS origin or a loopback HTTP origin without credentials or a path.");
  }
  await smoke(origin, sha, rollout);
} catch (error) {
  console.error(`Release smoke failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

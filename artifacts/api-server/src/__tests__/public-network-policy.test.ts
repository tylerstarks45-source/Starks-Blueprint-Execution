import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isBlockedUrl, isPublicAddress } from "../lib/connectors/ssrf-guard";
import { transport, publicLookup } from "../lib/connectors/public-https";

const dns = vi.hoisted(() => ({ addresses: [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => dns.addresses),
}));

afterEach(() => vi.restoreAllMocks());

describe("public network address policy", () => {
  it.each([
    "https://[::1]/", "https://[fc00::1]/", "https://[fe80::1]/",
    "https://[::ffff:127.0.0.1]/", "https://[::ffff:a00:1]/",
    "https://127.1/", "https://0x7f000001/", "https://2130706433/",
    "https://100.64.0.1/", "https://192.0.2.1/", "https://224.0.0.1/",
    "https://localhost./", "https://service.localhost/", "https://metadata.google.internal./",
    "https://user:password@example.com/", "file:///etc/passwd",
  ])("rejects non-public or credential-bearing URL %s", (url) => {
    expect(isBlockedUrl(url)).toBe(true);
  });

  it.each([
    "https://example.com/", "https://fca.example.com/", "https://fd.example.com/",
    "http://example.com/", "https://8.8.8.8/", "https://[2606:4700:4700::1111]/",
  ])("preserves public destination %s", (url) => {
    expect(isBlockedUrl(url)).toBe(false);
  });

  it("blocks mapped and transition addresses consistently at DNS resolution", async () => {
    for (const address of ["::ffff:7f00:1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::"]) {
      expect(isPublicAddress(address)).toBe(false);
      dns.addresses = [{ address: "93.184.216.34", family: 4 }, { address, family: 6 }];
      const error = await new Promise<Error | null>((resolve) => {
        publicLookup("example.com", { all: true }, (err) => resolve(err));
      });
      expect(error?.message).toContain("private");
    }
    expect(isPublicAddress("not-an-address")).toBe(false);
  });

  it("rejects literal private IPv6 before opening an HTTPS socket", async () => {
    const request = vi.spyOn(https, "request").mockImplementation(() => {
      throw new Error("Unexpected network request");
    });
    await expect(transport.send(new URL("https://[::1]/"), { method: "GET", headers: {} }))
      .rejects.toThrow("public HTTPS");
    expect(request).not.toHaveBeenCalled();
  });
});

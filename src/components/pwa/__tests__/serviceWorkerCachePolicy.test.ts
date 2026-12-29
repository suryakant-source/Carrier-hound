// @vitest-environment jsdom
/**
 * Guards against a stale service worker surviving a deploy:
 * - /sw.js must not sit behind Cloudflare Pages' default 4-hour max-age=14400 cache header.
 * - ServiceWorkerRegistrar must register with updateViaCache: "none" so browsers always check the network for a new SW.
 * - public/sw.js must keep per-build cache names, skipWaiting, claim-then-delete, and network-first navigations.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ServiceWorkerRegistrar } from "@/components/pwa/ServiceWorkerRegistrar";

const ROOT = resolve(__dirname, "../../../..");
const headersFile = readFileSync(resolve(ROOT, "public/_headers"), "utf8");
const swFile = readFileSync(resolve(ROOT, "public/sw.js"), "utf8");

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("service worker cache policy", () => {
  it("serves /sw.js with no-cache, no-store, must-revalidate in public/_headers", () => {
    expect(headersFile).toMatch(/^\/sw\.js\s*\n\s*Cache-Control:\s*no-cache,\s*no-store,\s*must-revalidate\b/m);
    expect(headersFile).toMatch(/^\/_next\/static\/\*\s*\n\s*Cache-Control:\s*public,\s*max-age=31536000,\s*immutable\b/m);
  });

  it("keeps per-build cache versioning and network-first navigations in public/sw.js", () => {
    expect(swFile).toContain('searchParams.get("v")');
    expect(swFile).toContain('const VERSION = "cm-sw-" + BUILD;');
    expect(swFile).toContain("self.skipWaiting()");
    expect(swFile).toContain("self.clients");
    expect(swFile).toContain(".claim()");
    expect(swFile).toContain('request.mode === "navigate"');
    expect(swFile).toContain("fetch(request)");
  });

  it("registers /sw.js?v=<build> with updateViaCache: 'none' on production hosts", async () => {
    const register = vi.fn(async () => ({}));
    const originalHost = window.location.hostname;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, hostname: "careermonke.com" },
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register, getRegistrations: vi.fn(async () => []) },
    });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_CM_BUILD_ID", "c9c7aeefc409");

    try {
      render(React.createElement(ServiceWorkerRegistrar));
      await waitFor(() =>
        expect(register).toHaveBeenCalledWith("/sw.js?v=c9c7aeefc409", { updateViaCache: "none" })
      );
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { ...window.location, hostname: originalHost },
      });
    }
  });
});

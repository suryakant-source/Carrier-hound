// @vitest-environment jsdom
/**
 * Job 2 proof: returning existing accounts with no saved category go through the same category chooser
 * before landing on the feed; accounts that already saved a category (or answered Skip) go straight to /jobs;
 * fresh signups keep their exact existing order.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_CATEGORY_COOKIE, DEMO_CATEGORY_NO_PICK } from "@/lib/demo/demoCategoryCookie";
import { categoryStepIfNeeded } from "@/lib/demo/demoFunnel";
import { freshSignupHref } from "@/lib/navigation/nextChain";
import { resolvePostAuthDestination } from "@/lib/auth/onboarding";

function clearCategoryCookie() {
  document.cookie = `${DEMO_CATEGORY_COOKIE}=; path=/; max-age=0`;
}

function setCategoryCookie(value: string) {
  document.cookie = `${DEMO_CATEGORY_COOKIE}=${encodeURIComponent(value)}; path=/`;
}

function mockStatus(onboardingCompleted: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ onboardingCompleted, deletionPending: false }),
    }))
  );
}

const fakeSupabase = {
  auth: {
    getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }),
  },
};

afterEach(() => {
  clearCategoryCookie();
  vi.unstubAllGlobals();
});

describe("categoryStepIfNeeded", () => {
  it("sends a bare /jobs destination with no cookie to the category chooser", () => {
    expect(categoryStepIfNeeded("/jobs", "")).toBe("/demo?phase=category&next=%2Fjobs");
    expect(categoryStepIfNeeded("/jobs", null)).toBe("/demo?phase=category&next=%2Fjobs");
    expect(categoryStepIfNeeded("/jobs", undefined)).toBe("/demo?phase=category&next=%2Fjobs");
    expect(categoryStepIfNeeded("/jobs?tab=recommended", "")).toBe(
      "/demo?phase=category&next=%2Fjobs%3Ftab%3Drecommended"
    );
  });

  it("lets a saved category or the no-pick sentinel go straight through", () => {
    expect(categoryStepIfNeeded("/jobs", "sales")).toBe("/jobs");
    expect(categoryStepIfNeeded("/jobs", "engineering")).toBe("/jobs");
    expect(categoryStepIfNeeded("/jobs", DEMO_CATEGORY_NO_PICK)).toBe("/jobs");
  });

  it("leaves non-feed destinations and explicit category/job links unchanged", () => {
    expect(categoryStepIfNeeded("/profile", "")).toBe("/profile");
    expect(categoryStepIfNeeded("/onboarding?next=%2Fjobs", "")).toBe("/onboarding?next=%2Fjobs");
    expect(categoryStepIfNeeded("/pricing", "")).toBe("/pricing");
    expect(categoryStepIfNeeded("/jobs?id=abc", "")).toBe("/jobs?id=abc");
    expect(categoryStepIfNeeded("/jobs?jobId=abc", "")).toBe("/jobs?jobId=abc");
    expect(categoryStepIfNeeded("/jobs?category=sales", "")).toBe("/jobs?category=sales");
    expect(categoryStepIfNeeded("/jobs?jobFunctionCategory=Healthcare", "")).toBe(
      "/jobs?jobFunctionCategory=Healthcare"
    );
  });
});

describe("existing account sign-in vs fresh signup flows", () => {
  it("existing completed account with no category goes to the chooser", async () => {
    clearCategoryCookie();
    mockStatus(true);
    const dest = await resolvePostAuthDestination(fakeSupabase, "u-existing-1", "/jobs");
    expect(dest).toBe("/demo?phase=category&next=%2Fjobs");
  });

  it("existing completed account with a saved category goes straight to /jobs", async () => {
    setCategoryCookie("sales");
    mockStatus(true);
    const dest = await resolvePostAuthDestination(fakeSupabase, "u-existing-2", "/jobs");
    expect(dest).toBe("/jobs");
  });

  it("existing completed account who skipped the chooser (sentinel) does not loop", async () => {
    setCategoryCookie(DEMO_CATEGORY_NO_PICK);
    mockStatus(true);
    const dest = await resolvePostAuthDestination(fakeSupabase, "u-existing-3", "/jobs");
    expect(dest).toBe("/jobs");
  });

  it("fresh signup keeps today's order unchanged", async () => {
    clearCategoryCookie();
    mockStatus(false);
    expect(await resolvePostAuthDestination(fakeSupabase, "u-fresh", "/jobs")).toBe("/start?next=%2Fjobs");
    expect(freshSignupHref("/jobs")).toBe("/demo?phase=category&next=%2Fjobs");
    expect(freshSignupHref("/onboarding")).toBe("/demo?phase=category&next=%2Fjobs");
  });
});

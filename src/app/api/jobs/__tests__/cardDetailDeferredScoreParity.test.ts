/**
 * Job 1 regression test: feed card match score MUST equal detail page match score even when
 * `readDeferredDescriptions` serves `{ state: "stored", text: "", chars: N }` from `description_chars`.
 *
 * Uses 6 jobs whose `jobs.description` is empty, `jobs.skills` is `[]`, and whose body lives in
 * `job_descriptions.description_text` (with `description_chars` populated):
 *   - 3 rows carry `jobs.scoring_inputs` (must trigger ZERO `description_text` reads)
 *   - 3 rows have `scoring_inputs: null` (must read `description_text` score-side only, never in payload)
 *
 * On pre-fix `upstream/main`, every row whose body changes the score prints a lower card score than detail score.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveScoringInputs } from "@/lib/jobs/scoringInputs";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  descReads: [] as Array<{ cols: string; ids: string[] }>,
  users: {} as Record<string, { id: string; user_metadata: Record<string, unknown> }>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let selectedCols = "";
    let requestedIds: string[] | null = null;
    let limit: number | null = null;
    let range: [number, number] | null = null;
    let head = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const run = () => {
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) =>
          a[o.col] === b[o.col] ? 0 : (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1)
        );
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      if (table === "job_descriptions") {
        db.descReads.push({ cols: selectedCols, ids: requestedIds ? [...requestedIds] : rows.map((r) => String(r.job_id)) });
      }
      return { data: head ? null : rows, error: null, count };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, p) {
          if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
          if (p === "maybeSingle" || p === "single") {
            return async () => {
              const r = run();
              return { data: r.data?.[0] ?? null, error: null };
            };
          }
          if (p === "select") {
            return (c?: string, o?: { head?: boolean }) => {
              selectedCols = c ?? "";
              head = Boolean(o?.head);
              return b;
            };
          }
          if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
          if (p === "neq") return (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; };
          if (p === "is") return (c: string, v: unknown) => { preds.push(v === null ? (r) => r[c] == null : (r) => r[c] === v); return b; };
          if (p === "in") {
            return (c: string, vs: unknown[]) => {
              if (table === "job_descriptions" && c === "job_id") requestedIds = vs.map(String);
              preds.push((r) => vs.includes(r[c]));
              return b;
            };
          }
          if (p === "or") return () => b;
          if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
          if (p === "range") return (f: number, t: number) => { range = [f, t]; return b; };
          if (p === "limit") return (n: number) => { limit = n; return b; };
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    auth: {
      getUser: async (token?: string) => ({
        data: { user: db.users[token || ""] ?? null },
        error: db.users[token || ""] ? null : { message: "no session" },
      }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client, __client: client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/billing/serverEntitlement", () => {
  const entitlement = async (id: string) => ({ isPro: id.startsWith("pro") });
  return { getServerEntitlement: entitlement, getServerEntitlementOrNull: entitlement };
});
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const NOW = new Date("2026-12-28T12:00:00Z").getTime();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();

const RESUME_PROFILE = {
  jobTitles: ["Senior Software Engineer"],
  skills: ["TypeScript", "React", "Node.js", "PostgreSQL", "Docker", "Kubernetes", "AWS"],
  preferredRoles: ["Senior Software Engineer"],
  education: [],
  yearsOfExperience: 6,
  location: "Remote",
};

const ANSWERS = {
  roles: ["Software Engineer"],
  experienceLevel: "senior",
  remotePreference: "remote",
  locations: ["United States"],
  employmentTypes: ["full-time"],
  categories: ["engineering"],
  resumeProfile: RESUME_PROFILE,
} as any;

const JOB_SPECS = [
  {
    id: "11111111-1111-4111-8111-000000000001",
    title: "Senior Platform Engineer",
    withScoringInputs: true,
    body: "You will build distributed systems using TypeScript, React, Node.js, PostgreSQL, Docker, Kubernetes, and AWS. At least 5 years of production experience required. ".repeat(4),
  },
  {
    id: "11111111-1111-4111-8111-000000000002",
    title: "Senior Backend Engineer",
    withScoringInputs: true,
    body: "We run microservices in PostgreSQL, Node.js, Docker, and Kubernetes on AWS. Candidates need 4+ years of backend engineering experience delivering scalable APIs. ".repeat(4),
  },
  {
    id: "11111111-1111-4111-8111-000000000003",
    title: "Fullstack Product Engineer",
    withScoringInputs: true,
    body: "Own features end to end in React, TypeScript, and Node.js backed by PostgreSQL. Looking for 3 years of experience shipping customer-facing software products. ".repeat(4),
  },
  {
    id: "11111111-1111-4111-8111-000000000004",
    title: "Senior Software Engineer",
    withScoringInputs: false,
    body: "Hands-on role working heavily with TypeScript, React, Node.js, PostgreSQL, Docker, Kubernetes, and AWS every day. Minimum 5 years of experience in cloud software engineering. ".repeat(4),
  },
  {
    id: "11111111-1111-4111-8111-000000000005",
    title: "Cloud Infrastructure Engineer",
    withScoringInputs: false,
    body: "Design and operate Kubernetes clusters on AWS with Docker automation and PostgreSQL reliability. Bring 6 years of experience building resilient production platforms. ".repeat(4),
  },
  {
    id: "11111111-1111-4111-8111-000000000006",
    title: "Senior Engineering Lead",
    withScoringInputs: false,
    body: "Lead cross-functional initiatives and coordinate engineering roadmaps with product leadership across multiple business units and customer teams globally. ".repeat(4),
  },
];

const buildFixture = () => {
  const jobs = JOB_SPECS.map((spec, idx) => {
    const base: any = {
      id: spec.id,
      title: spec.title,
      company: `Co ${idx + 1}`,
      company_id: `co-${idx + 1}`,
      location: "Remote",
      remote: true,
      is_remote: true,
      remote_scope: "worldwide",
      remote_eligibility: "worldwide",
      job_type: "full-time",
      category: "engineering",
      country: "United States",
      country_code: "US",
      description: "",
      skills: [],
      apply_url: `https://jobs.example.com/${spec.id}`,
      source_type: "greenhouse",
      status: "active",
      is_active: true,
      verified: true,
      posted_at: iso(idx + 1),
      created_at: iso(idx + 1),
      first_seen_at: iso(idx + 1),
      salary_min: 140000,
      salary_max: 190000,
      salary_text: "$140k-$190k",
      currency: "USD",
      salary_period: "year",
      experience_years_min: null,
      experience_years_max: null,
      companies: { name: `Co ${idx + 1}`, logo_url: null, domain: "example.com", category: "tech", canonical_domain: "example.com" },
    };
    base.scoring_inputs = spec.withScoringInputs
      ? deriveScoringInputs({ ...base, description: spec.body })
      : null;
    return base;
  });
  const job_descriptions = JOB_SPECS.map((spec) => ({
    job_id: spec.id,
    description_text: spec.body,
    description_chars: spec.body.length,
  }));
  return { jobs, job_descriptions };
};

const env = {
  NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
  SUPABASE_URL: "https://fake.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
  NEXT_PUBLIC_BILLING_ENABLED: "true",
  NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
};

const req = (url: string, token: string) =>
  new Request(`http://localhost${url}`, { headers: { authorization: `Bearer ${token}` } });

let client: any;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  client = ((await import("@supabase/supabase-js")) as any).__client;
});
beforeEach(() => {
  Object.assign(process.env, env);
  const { jobs, job_descriptions } = buildFixture();
  db.tables = {
    jobs,
    jobs_public: jobs,
    job_descriptions,
    user_preferences: [
      {
        user_id: "pro-1",
        roles: ["Software Engineer"],
        experience_level: "senior",
        remote_preference: "remote",
        locations: ["United States"],
        employment_types: ["full-time"],
        categories: ["engineering"],
        salary_currency: "USD",
        eligibility_filter: false,
      },
      {
        user_id: "free-1",
        roles: ["Software Engineer"],
        experience_level: "senior",
        remote_preference: "remote",
        locations: ["United States"],
        employment_types: ["full-time"],
        categories: ["engineering"],
        salary_currency: "USD",
        eligibility_filter: false,
      },
    ],
    onboarding_resume_uploads: [
      { user_id: "pro-1", storage_path: "pro-1/resume.pdf" },
      { user_id: "free-1", storage_path: "free-1/resume.pdf" },
    ],
    onboarding_resume_profiles: [
      { user_id: "pro-1", parse_status: "parsed", source_storage_path: "pro-1/resume.pdf", profile: RESUME_PROFILE },
      { user_id: "free-1", parse_status: "parsed", source_storage_path: "free-1/resume.pdf", profile: RESUME_PROFILE },
    ],
    company_profile_facts: [],
    company_profile_leadership: [],
    company_profile_news: [],
    company_profile_refresh_state: [],
  };
  db.descReads = [];
  db.users = {
    "tok-pro": { id: "pro-1", user_metadata: {} },
    "tok-free": { id: "free-1", user_metadata: {} },
  };
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.resetModules();
});

describe("card score equals detail score with deferred descriptions", () => {
  it("matches /api/jobs/pro?id= for all 6 jobs (3 scoring_inputs, 3 fallback body), keeps list payload empty of bodies, and reports how many bodies moved the score", async () => {
    const { GET: recGET } = await import("@/app/api/jobs/recommended/route");
    const { GET: proGET } = await import("@/app/api/jobs/pro/route");

    const recRes = await recGET(req("/api/jobs/recommended?pageSize=10", "tok-pro"));
    expect(recRes.status).toBe(200);
    const recBody = await recRes.json();
    const cardsById = new Map<string, any>((recBody.jobs || []).map((j: any) => [String(j.id), j]));
    expect(cardsById.size).toBe(JOB_SPECS.length);

    // Label read must stay deferred (description_chars only).
    const labelReads = db.descReads.filter((r) => r.cols.includes("description_chars"));
    expect(labelReads.length).toBeGreaterThanOrEqual(1);
    for (const r of labelReads) expect(r.cols).not.toContain("description_text");

    // Score-side text fallback must ask ONLY for the 3 rows lacking scoring_inputs.
    const bodyReads = db.descReads.filter((r) => r.cols.includes("description_text"));
    expect(bodyReads).toHaveLength(1);
    expect([...bodyReads[0].ids].sort()).toEqual(
      JOB_SPECS.filter((s) => !s.withScoringInputs).map((s) => s.id).sort()
    );

    const summary: Array<{ id: string; emptyScore: number | null; cardScore: number | null; detailScore: number | null; changedByText: boolean; via: string }> = [];
    for (const spec of JOB_SPECS) {
      const card = cardsById.get(spec.id)!;
      expect(card.description, "no description body in list payload").toBe("");
      expect(card.descriptionState).toBe("complete");

      const detailRes = await proGET(req(`/api/jobs/pro?id=${spec.id}`, "tok-pro"));
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()).job;

      const baseRow = db.tables.jobs.find((j) => j.id === spec.id);
      const emptyScore = sharedDisplayScore({ ...baseRow, description: "", lean: false, scoring_inputs: null }, ANSWERS, true, NOW);
      const changedByText = emptyScore !== detail.matchScore;

      expect(card.matchScore, `${spec.id} card score must equal detail score`).toBe(detail.matchScore);
      summary.push({
        id: spec.id.slice(-4),
        emptyScore,
        cardScore: card.matchScore,
        detailScore: detail.matchScore,
        changedByText,
        via: spec.withScoringInputs ? "scoring_inputs" : "score_body_fallback",
      });
    }

    const movedCount = summary.filter((s) => s.changedByText).length;
    console.log("CARD_DETAIL_PARITY_TABLE:", JSON.stringify({ movedCount, rows: summary }));
    expect(movedCount).toBeGreaterThanOrEqual(4);
  });

  it("signed-in Free cards also match detail score without leaking description bodies", async () => {
    const { GET: recGET } = await import("@/app/api/jobs/recommended/route");
    const { GET: proGET } = await import("@/app/api/jobs/pro/route");

    const recRes = await recGET(req("/api/jobs/recommended?pageSize=10", "tok-free"));
    expect(recRes.status).toBe(200);
    const recBody = await recRes.json();
    const cardsById = new Map<string, any>((recBody.jobs || []).map((j: any) => [String(j.id), j]));

    for (const spec of JOB_SPECS) {
      const card = cardsById.get(spec.id)!;
      expect(card.description).toBe("");
      expect(card.descriptionState).toBe("complete");

      const detailRes = await proGET(req(`/api/jobs/pro?id=${spec.id}`, "tok-pro"));
      const detail = (await detailRes.json()).job;
      expect(card.matchScore, `Free ${spec.id} card score must equal detail score`).toBe(detail.matchScore);
    }
  });
});

/**
 * The country rung's complement stranded every NULL country_code row.
 *
 * Four dimensions were fixed on 27 Dec (route.ts:1590, route.ts:1582, jobFilters.ts:71-78). Country was not:
 * - explicitCountryExclusion returned a bare `country_code.not.eq.<code>` for unknown codes and called
 *   `negateClause(picked.expr)` with no nullable predicate for the other shapes.
 * - savedCountriesCountryExclusion returned a bare `country_code.not.in.(...)` with no `country_code.is.null` arm.
 *
 * Asserted here:
 * 1. Exact partition: every row lands in strict OR complement, and never in both.
 * 2. NULL country_code rows that miss strict land in the complement (and only there).
 * 3. Excluded country_code rows (and empty string "") land in the complement (and only there).
 * 4. End-to-end GET /api/jobs/recommended with PostgREST three-valued NULL evaluation: the other_countries rung
 *    admits eligible worldwide-remote NULL country_code rows, keeps strict US rows out of the rung, and NEVER admits
 *    a NULL country_code row excluded by another dimension (jobType or category).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COUNTRY_EQUALITY_FLAG,
  explicitCountryConstraint,
  explicitCountryExclusion,
  savedCountriesCountryExclusion,
  savedCountriesOrClause,
} from "@/lib/countries";
import { splitClause } from "@/lib/jobs/clauseNegation";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ jobs: [] as any[], otherCountriesQueries: [] as string[] }));

vi.mock("@supabase/supabase-js", () => {
  const read = (table: string) => {
    const keep: Array<(r: any) => boolean> = [];
    const ors: string[] = [];
    let window: [number, number] | null = null;
    const answer = () => {
      if (!table.startsWith("jobs")) return { data: table === "subscriptions" ? [PRO] : [], error: null };
      if (ors.some((e) => e.includes("remote_scope.eq.worldwide,remote_eligibility.eq.worldwide"))) {
        state.otherCountriesQueries.push(...ors);
      }
      const rows = state.jobs
        .filter((r) => keep.every((k) => k(r)))
        .sort((a, b) => (a.posted_at < b.posted_at ? 1 : a.posted_at > b.posted_at ? -1 : b.id.localeCompare(a.id)));
      return { data: window ? rows.slice(window[0], window[1] + 1) : rows, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, p) {
          if (p === "then") return (ok: any, no: any) => Promise.resolve(answer()).then(ok, no);
          if (p === "maybeSingle" || p === "single") return async () => ({ data: answer().data?.[0] ?? null, error: null });
          if (p === "eq") return (c: string, v: unknown) => (keep.push((r) => r[c] === v), b);
          if (p === "in") return (c: string, v: unknown[]) => (keep.push((r) => v.includes(r[c])), b);
          if (p === "is") return (c: string, v: unknown) => (keep.push((r) => (v === null ? r[c] == null : r[c] === v)), b);
          if (p === "or") return (e: string) => (ors.push(e), keep.push((r) => matchesPostgrestOr(e, r)), b);
          if (p === "gte") return (c: string, v: any) => (keep.push((r) => r[c] != null && r[c] >= v), b);
          if (p === "gt") return (c: string, v: any) => (keep.push((r) => r[c] != null && r[c] > v), b);
          if (p === "lte") return (c: string, v: any) => (keep.push((r) => r[c] != null && r[c] <= v), b);
          if (p === "lt") return (c: string, v: any) => (keep.push((r) => r[c] != null && r[c] < v), b);
          if (p === "neq") return (c: string, v: any) => (keep.push((r) => r[c] != null && r[c] !== v), b);
          if (p === "range") return (f: number, t: number) => ((window = [f, t]), b);
          return () => b;
        },
      }
    );
    return b;
  };
  return {
    createClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.invalid" } }, error: null }) },
      from: read,
      rpc: () => read("jobs"),
    }),
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PRO = {
  user_id: "u1",
  status: "active",
  plan_id: "monthly",
  current_period_end: new Date(Date.now() + 9e8).toISOString(),
  grace_period_end: null,
  created_at: new Date().toISOString(),
};

const served = (clause: string, row: Record<string, any>) => matchesPostgrestOr(clause, row) === true;

const FIXTURE_ROWS: Array<{ label: string; row: Record<string, any> }> = [
  { label: "US row", row: { id: "us", country_code: "US", location: "Austin, TX, USA" } },
  { label: "IN row", row: { id: "in", country_code: "IN", location: "Bengaluru, India" } },
  { label: "DE row", row: { id: "de", country_code: "DE", location: "Berlin, Germany" } },
  { label: "MX row", row: { id: "mx", country_code: "MX", location: "Mexico City, Mexico" } },
  { label: "GE row", row: { id: "ge", country_code: "GE", location: "Tbilisi, Georgia" } },
  { label: "ZZ row", row: { id: "zz", country_code: "ZZ", location: "Nowhere" } },
  { label: "XX remote-anywhere sentinel", row: { id: "xx", country_code: "XX", location: "Remote" } },
  { label: "empty country_code", row: { id: "empty", country_code: "", location: "Remote" } },
  { label: "NULL country_code with non-matching location", row: { id: "null-remote", country_code: null, location: "Remote" } },
  { label: "NULL country_code and NULL location", row: { id: "null-both", country_code: null, location: null } },
  { label: "NULL country_code with India location", row: { id: "null-in", country_code: null, location: "Mumbai, India" } },
  { label: "NULL country_code with Indiana location", row: { id: "null-indiana", country_code: null, location: "Indianapolis, Indiana" } },
  { label: "NULL country_code with Germany location", row: { id: "null-de", country_code: null, location: "Munich, Germany" } },
  { label: "NULL country_code with New Mexico location", row: { id: "null-nm", country_code: null, location: "Santa Fe, New Mexico" } },
  { label: "NULL country_code with Georgia USA location", row: { id: "null-ga", country_code: null, location: "Atlanta, Georgia, USA" } },
  { label: "US code with NULL location", row: { id: "us-nullloc", country_code: "US", location: null } },
];

describe("country complement partition invariant", () => {
  const EXPLICIT_CASES: Array<{ label: string; codes: string[]; raw: string; equalityOnly: boolean }> = [
    { label: "equalityOnly US", codes: ["US"], raw: "US", equalityOnly: true },
    { label: "equalityOnly IN", codes: ["IN"], raw: "IN", equalityOnly: true },
    { label: "unknown raw code ZZ (eq form)", codes: [], raw: "ZZ", equalityOnly: false },
    { label: "historical DE (default name branch)", codes: ["DE"], raw: "DE", equalityOnly: false },
    { label: "historical IN (India not Indiana)", codes: ["IN"], raw: "IN", equalityOnly: false },
    { label: "historical MX (Mexico not New Mexico)", codes: ["MX"], raw: "MX", equalityOnly: false },
    { label: "historical GE (Georgia not USA)", codes: ["GE"], raw: "GE", equalityOnly: false },
  ];

  for (const c of EXPLICIT_CASES) {
    describe(`explicitCountryExclusion: ${c.label}`, () => {
      const picked = explicitCountryConstraint(c.codes, c.raw, c.equalityOnly);
      const strictClause = picked.kind === "eq" ? `country_code.eq.${picked.code}` : picked.expr;
      const complement = explicitCountryExclusion(c.codes, c.raw, c.equalityOnly);

      it("produces a complement", () => {
        expect(complement).not.toBeNull();
      });

      for (const { label, row } of FIXTURE_ROWS) {
        it(`${label} lands in exactly one of strict and complement`, () => {
          const inStrict = served(strictClause, row);
          const inComp = served(complement as string, row);
          expect(inStrict && inComp, `${c.label} / ${label}: in BOTH sets (strict=${strictClause}, comp=${complement})`).toBe(false);
          expect(inStrict || inComp, `${c.label} / ${label}: in NEITHER set (strict=${strictClause}, comp=${complement})`).toBe(true);
        });
      }

      it("puts NULL country_code rows that miss strict into the complement", () => {
        const missedNulls = FIXTURE_ROWS.filter(({ row }) => row.country_code === null && !served(strictClause, row));
        expect(missedNulls.length).toBeGreaterThan(0);
        for (const { label, row } of missedNulls) {
          expect(served(complement as string, row), `${c.label} / ${label} dropped from complement`).toBe(true);
        }
      });

      it("puts empty country_code rows into the complement when not in strict", () => {
        const emptyRow = FIXTURE_ROWS.find(({ row }) => row.id === "empty")!.row;
        expect(served(strictClause, emptyRow)).toBe(false);
        expect(served(complement as string, emptyRow)).toBe(true);
      });
    });
  }

  describe("savedCountriesCountryExclusion (country arm)", () => {
    for (const codes of [["US"], ["US", "IN"]]) {
      describe(`saved codes [${codes.join(",")}]`, () => {
        const fullClause = savedCountriesOrClause(codes, true)!;
        const countryArm = splitClause(fullClause).find((item) => item.startsWith("country_code.in."))!;
        const complement = savedCountriesCountryExclusion(codes, true);

        it("produces a complement", () => {
          expect(complement).not.toBeNull();
        });

        for (const { label, row } of FIXTURE_ROWS) {
          it(`${label} lands in exactly one of country arm and complement`, () => {
            const inArm = served(countryArm, row);
            const inComp = served(complement as string, row);
            expect(inArm && inComp, `[${codes}] / ${label}: in BOTH sets`).toBe(false);
            expect(inArm || inComp, `[${codes}] / ${label}: in NEITHER set`).toBe(true);
          });
        }

        it("puts a NULL country_code row in the complement and only there", () => {
          const nullRow = FIXTURE_ROWS.find(({ row }) => row.id === "null-remote")!.row;
          expect(served(countryArm, nullRow)).toBe(false);
          expect(served(complement as string, nullRow)).toBe(true);
        });
      });
    }

    it("still returns null when equalityOnly is false", () => {
      expect(savedCountriesCountryExclusion(["GB"], false)).toBeNull();
    });
  });
});

describe("GET /api/jobs/recommended other_countries rung with PostgREST three-valued NULL semantics", () => {
  let GET: (r: Request) => Promise<Response>;
  const realNow = Date.now.bind(Date);
  const hour = 3600e3;
  const makeJob = (id: string, ageHours: number, over: Record<string, unknown>) => ({
    id,
    title: "Software Engineer",
    company: `Co ${id}`,
    company_id: `co_${id}`,
    category: "engineering",
    job_type: "full-time",
    remote: true,
    remote_scope: "worldwide",
    remote_eligibility: "worldwide",
    source_type: "ats",
    source: "ats",
    status: "active",
    is_active: true,
    posted_at: new Date(realNow() - ageHours * hour).toISOString(),
    created_at: new Date(realNow() - ageHours * hour).toISOString(),
    ...over,
  });

  beforeAll(async () => {
    GET = (await import("@/app/api/jobs/recommended/route")).GET;
  }, 30000);

  const IDS = {
    usStrict: "11111111-1111-4111-8111-000000000001",
    gbWorldwide: "11111111-1111-4111-8111-000000000002",
    nullWorldwide: "11111111-1111-4111-8111-000000000003",
    nullWrongType: "11111111-1111-4111-8111-000000000004",
    nullWrongCat: "11111111-1111-4111-8111-000000000005",
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries({
      NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "fake",
      COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    })) {
      vi.stubEnv(k, v);
    }
    state.otherCountriesQueries = [];
    state.jobs = [
      makeJob(IDS.usStrict, 1, { country_code: "US", country: "US", location: "Austin, TX" }),
      makeJob(IDS.gbWorldwide, 2, { country_code: "GB", country: "GB", location: "London, UK" }),
      makeJob(IDS.nullWorldwide, 3, { country_code: null, country: null, location: "Remote" }),
      makeJob(IDS.nullWrongType, 4, { country_code: null, country: null, location: "Remote", job_type: "contract" }),
      makeJob(IDS.nullWrongCat, 5, { country_code: null, country: null, location: "Remote", category: "sales" }),
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const walkFeed = async (query: string) => {
    const allIds: string[] = [];
    const pages: Array<{ step: number; ids: string[]; hasNextPage: boolean; cursorHead: string; relaxed: unknown }> = [];
    let cursor: string | null = null;
    for (let i = 1; i <= 6; i++) {
      const url = `http://localhost/api/jobs/recommended?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await GET(new Request(url, { headers: { Authorization: "Bearer t" } }));
      expect(res.status).toBe(200);
      const body = await res.json();
      const pageIds = (body.jobs ?? []).map((j: any) => j.id);
      const cursorHead = body.nextCursor ? String(body.nextCursor).split("|").slice(0, -1).join("|") : "";
      pages.push({ step: i, ids: pageIds, hasNextPage: Boolean(body.hasNextPage), cursorHead, relaxed: body.relaxed ?? null });
      allIds.push(...pageIds);
      if (!body.hasNextPage || !body.nextCursor) break;
      cursor = body.nextCursor;
    }
    return { allIds, pages };
  };

  it.each(["true", "false"])(
    "serves worldwide-remote NULL and GB rows on other_countries without leaking other-dimension exclusions (equalityOnly=%s)",
    async (flagValue) => {
      vi.stubEnv(COUNTRY_EQUALITY_FLAG, flagValue);
      const { allIds: ids, pages } = await walkFeed("pageSize=25&country_code=US&jobType=full-time&category=engineering");
      expect(ids, JSON.stringify(pages)).toContain(IDS.usStrict);
      expect(ids, JSON.stringify(pages)).toContain(IDS.gbWorldwide);
      expect(ids, JSON.stringify(pages)).toContain(IDS.nullWorldwide);
      expect(ids, JSON.stringify(pages)).not.toContain(IDS.nullWrongType);
      expect(ids, JSON.stringify(pages)).not.toContain(IDS.nullWrongCat);
      expect(state.otherCountriesQueries.some((q) => q.includes("country_code.is.null")), JSON.stringify(state.otherCountriesQueries)).toBe(true);
    }
  );

  it("reaches the NULL country_code row on page 1 when strict has zero matches, without leaking other dimensions", async () => {
    vi.stubEnv(COUNTRY_EQUALITY_FLAG, "true");
    state.jobs = state.jobs.filter((j) => j.id !== IDS.usStrict);
    const { allIds: ids, pages } = await walkFeed("pageSize=25&country_code=US&jobType=full-time&category=engineering");
    expect(ids, JSON.stringify(pages)).toContain(IDS.gbWorldwide);
    expect(ids, JSON.stringify(pages)).toContain(IDS.nullWorldwide);
    expect(ids, JSON.stringify(pages)).not.toContain(IDS.nullWrongType);
    expect(ids, JSON.stringify(pages)).not.toContain(IDS.nullWrongCat);
    expect(state.otherCountriesQueries.some((q) => q.includes("country_code.is.null")), JSON.stringify(state.otherCountriesQueries)).toBe(true);
  });
});

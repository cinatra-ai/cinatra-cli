// Focused unit tests for cinatra#260 Step 5 — the built-in `cinatra doctor`
// content-editor write-path self-check.
//
// Verifies the codex must-fixes specifically:
//   - creds + public URL asserted as ONE AND (no false PASS from two greens);
//     creds-only must FAIL (the documented false-PASS trap).
//   - an unreachable token endpoint / local /api/mcp / public URL / CMS is
//     SKIPPED-with-warning, NEVER passed.
//   - per-assertion verdicts (pass / fail / skip); no tool is required by name,
//     and the public list must hold every local tool.
//   - dev-app clone presence.
//   - SECRET BOUNDARY: no token/secret ever appears in an assertion object.
//
// Hermetic: a mock pg client + injected fetch + injected docker runner. No live
// DB, no app, no docker.

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi } from "vitest";

import {
  gatherDoctorReport,
  planDoctorFixActions,
  applyDoctorFix,
  runDoctorCore,
  deriveConfiguredPublicMcpUrl,
  doctorAssertLlmMcpAccess,
  doctorAssertDevAppsPresence,
  effectiveComposeProjectName,
  LLM_MCP_SETTINGS_KEY,
  MCP_SETTINGS_KEY,
} from "../src/index.mjs";

// --- Mock pg client: answers metadata SELECTs from a programmable store -----
function createMetadataClient(store = {}) {
  return {
    async query(text, params) {
      const sql = String(text);
      if (/select value from .*\.metadata where key/i.test(sql)) {
        const key = params?.[0];
        const value = store[key];
        return { rows: value === undefined ? [] : [{ value: JSON.stringify(value) }], rowCount: value === undefined ? 0 : 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const SCHEMA = "cinatra";
const ENV = { BETTER_AUTH_URL: "http://localhost:3000" };

// connector_config:* keys are stored under the bare suffix in metadata reads.
const LLM_KEY = LLM_MCP_SETTINGS_KEY; // "connector_config:llm_mcp_access"
const MCP_KEY = MCP_SETTINGS_KEY; // "connector_config:mcp_server"

function provisionedLlm() {
  return {
    providers: {
      openai: { clientId: "cinatra-llm-openai", clientSecret: "plain-secret-openai", scope: "mcp:connect" },
    },
  };
}

function publicUrlRow() {
  return { publicBaseUrl: "https://node.example.ts.net", publicBaseUrlSource: "tailscale-auto" };
}

// A fetch stub router keyed by (url, method).
function makeFetch(routes) {
  return async function fetchImpl(url, opts = {}) {
    const method = opts.method ?? "GET";
    const key = `${method} ${url}`;
    const handler = routes[key] ?? routes[url] ?? routes.__default;
    if (!handler) throw new Error(`unrouted fetch: ${key}`);
    return handler(url, opts);
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

function throwingFetch() {
  return async function () {
    throw new Error("ECONNREFUSED");
  };
}

// A docker runner stub keyed by the first meaningful arg. `composeRunning`
// answers the label-scoped lookups (com.docker.compose.project + .service)
// the wayflow assertion uses; `running` answers the fixed-name lookups of the
// CMS assertions.
function makeDocker({ running = [], plugins = [], modules = [], composeRunning = [], published = "127.0.0.1:3010" } = {}) {
  return function dockerImpl(args) {
    // cinatra-cli#233 — `docker port <container> 3010`: the host address THIS
    // instance published, which is what the doctor derives its endpoint from
    // (a hardcoded :3010 would probe the default stack). `published: null`
    // models a container that publishes nothing.
    if (args[0] === "port") {
      const known = composeRunning.some((c) => c.name === args[1]) || running.includes(args[1]);
      return known && published ? { status: 0, stdout: `${published}\n` } : { status: 1, stdout: "" };
    }
    if (args[0] === "ps") {
      const labelFilters = args
        .filter((a) => typeof a === "string" && a.startsWith("label=com.docker.compose."))
        .map((a) => a.replace("label=", "").split("="));
      if (labelFilters.length > 0) {
        const want = Object.fromEntries(labelFilters);
        const hit = composeRunning.find(
          (c) =>
            (!want["com.docker.compose.project"] || c.project === want["com.docker.compose.project"]) &&
            (!want["com.docker.compose.service"] || c.service === want["com.docker.compose.service"]),
        );
        return { status: 0, stdout: hit ? hit.name : "" };
      }
      const filter = args.find((a) => a.startsWith("name=^/"));
      const name = filter ? filter.replace("name=^/", "").replaceAll("$", "") : "";
      return { status: 0, stdout: running.includes(name) ? name : "" };
    }
    if (args[0] === "exec" && args.includes("plugin")) {
      return { status: 0, stdout: plugins.join("\n") };
    }
    if (args[0] === "exec" && args.includes("pm:list")) {
      return { status: 0, stdout: modules.join("\n") };
    }
    return { status: -1, stdout: "" };
  };
}

const NO_DOCKER = () => {
  throw new Error("docker not found");
};

function byId(report, id) {
  return report.assertions.find((a) => a.id === id);
}

// =========================================================================
// deriveConfiguredPublicMcpUrl — mirrors the RUNTIME read, not CLI validation
// =========================================================================
describe("deriveConfiguredPublicMcpUrl", () => {
  it("appends /api/mcp to a valid origin", () => {
    expect(deriveConfiguredPublicMcpUrl({ publicBaseUrl: "https://x.ts.net" })).toBe(
      "https://x.ts.net/api/mcp",
    );
  });
  it("drops a source==='cli' (retired tunnel) URL", () => {
    expect(
      deriveConfiguredPublicMcpUrl({ publicBaseUrl: "https://dead.example", publicBaseUrlSource: "cli" }),
    ).toBeNull();
  });
  it("normalizes a legacy pathful URL to origin (does NOT reject it)", () => {
    // normalizeOptionalUrl would reject a path; the runtime read normalizes it.
    expect(deriveConfiguredPublicMcpUrl({ publicBaseUrl: "https://x.ts.net/legacy/path" })).toBe(
      "https://x.ts.net/api/mcp",
    );
  });
  it("returns null for empty / invalid / non-http", () => {
    expect(deriveConfiguredPublicMcpUrl({})).toBeNull();
    expect(deriveConfiguredPublicMcpUrl({ publicBaseUrl: "   " })).toBeNull();
    expect(deriveConfiguredPublicMcpUrl({ publicBaseUrl: "ftp://x" })).toBeNull();
    expect(deriveConfiguredPublicMcpUrl({ publicBaseUrl: "not a url" })).toBeNull();
  });
});

// =========================================================================
// 1+2 — single AND (the false-PASS trap)
// =========================================================================
describe("doctorAssertLlmMcpAccess — creds AND public URL as ONE AND", () => {
  it("PASS only when BOTH creds and public URL are present", async () => {
    const client = createMetadataClient({ [LLM_KEY]: provisionedLlm(), [MCP_KEY]: publicUrlRow() });
    const { assertion, publicMcpUrl } = await doctorAssertLlmMcpAccess(client, SCHEMA);
    expect(assertion.verdict).toBe("pass");
    expect(publicMcpUrl).toBe("https://node.example.ts.net/api/mcp");
  });

  it("FAILS (not passes) when creds present but NO public URL — the false-PASS trap", async () => {
    const client = createMetadataClient({ [LLM_KEY]: provisionedLlm(), [MCP_KEY]: {} });
    const { assertion } = await doctorAssertLlmMcpAccess(client, SCHEMA);
    expect(assertion.verdict).toBe("fail");
    expect(assertion.detail).toMatch(/NO public MCP URL/i);
  });

  it("FAILS when public URL present but no creds", async () => {
    const client = createMetadataClient({ [LLM_KEY]: {}, [MCP_KEY]: publicUrlRow() });
    const { assertion } = await doctorAssertLlmMcpAccess(client, SCHEMA);
    expect(assertion.verdict).toBe("fail");
  });

  it("FAILS when neither present", async () => {
    const client = createMetadataClient({});
    const { assertion } = await doctorAssertLlmMcpAccess(client, SCHEMA);
    expect(assertion.verdict).toBe("fail");
  });
});

// =========================================================================
// 8 — dev-app clone presence
// =========================================================================
describe("doctorAssertDevAppsPresence", () => {
  it("SKIPS when no cinatra.devApps config is found at the given root", () => {
    // packages/cli has no cinatra.devApps config → SKIP (not a pass/fail).
    const a = doctorAssertDevAppsPresence(process.cwd());
    expect(a.verdict).toBe("skip");
  });

  // (Dropped in the standalone repo: a case that resolved the MONOREPO root via
  // `process.cwd()/../..` to read its real `cinatra.devApps` config. That root
  // does not exist above the extracted CLI repo; the pass/fail/skip behavior is
  // fully covered by the synthetic-tmpdir cases below.)

  it("FAILS with a clear remediation when a configured clone is missing", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "doctor-devapps-"));
    writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({
        cinatra: {
          devApps: {
            "@cinatra-ai/wordpress-plugin": { path: "dev/wordpress-plugin" },
            "@cinatra-ai/drupal-module": { path: "dev/drupal-module/cinatra" },
          },
        },
      }),
    );
    const a = doctorAssertDevAppsPresence(tmp);
    expect(a.verdict).toBe("fail");
    expect(a.detail).toMatch(/dev\/wordpress-plugin/);
    expect(a.remediation).toMatch(/cinatra instance setup dev/);
  });

  it("FAILS when config exists but a required CMS entry is UNDECLARED (codex must-fix)", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "doctor-devapps-partial-"));
    // Config present but omits the Drupal entry entirely.
    writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({
        cinatra: {
          devApps: {
            "@cinatra-ai/wordpress-plugin": { path: "dev/wordpress-plugin" },
          },
        },
      }),
    );
    mkdirSync(path.join(tmp, "dev/wordpress-plugin"), { recursive: true });
    const a = doctorAssertDevAppsPresence(tmp);
    expect(a.verdict).toBe("fail");
    expect(a.detail).toMatch(/undeclared/i);
    expect(a.detail).toMatch(/drupal-module/);
  });

  it("PASSES when both configured clones exist on disk", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "doctor-devapps-ok-"));
    writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({
        cinatra: {
          devApps: {
            "@cinatra-ai/wordpress-plugin": { path: "dev/wordpress-plugin" },
            "@cinatra-ai/drupal-module": { path: "dev/drupal-module/cinatra" },
          },
        },
      }),
    );
    mkdirSync(path.join(tmp, "dev/wordpress-plugin"), { recursive: true });
    mkdirSync(path.join(tmp, "dev/drupal-module/cinatra"), { recursive: true });
    expect(doctorAssertDevAppsPresence(tmp).verdict).toBe("pass");
  });
});

// =========================================================================
// gatherDoctorReport — end-to-end with injected fetch + docker
// =========================================================================
describe("gatherDoctorReport — full report", () => {
  function baseStore() {
    return { [LLM_KEY]: provisionedLlm(), [MCP_KEY]: publicUrlRow() };
  }

  it("happy path: token mint OK, local + public tools/list answer → those PASS", async () => {
    const TOKEN = "super-secret-token-NEVER-LOG";
    const fetchImpl = makeFetch({
      "POST http://localhost:3000/api/auth/oauth2/token": () =>
        jsonResponse(200, { access_token: TOKEN }),
      "POST http://localhost:3000/api/mcp": () =>
        jsonResponse(200, { result: { tools: [{ name: "crm_contact_search" }, { name: "crm_account_search" }] } }),
      "POST https://node.example.ts.net/api/mcp": () =>
        jsonResponse(200, { result: { tools: [{ name: "crm_account_search" }, { name: "crm_contact_search" }] } }),
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: NO_DOCKER,
    });

    expect(byId(report, "llm-mcp-access").verdict).toBe("pass");
    expect(byId(report, "token-mint").verdict).toBe("pass");
    expect(byId(report, "local-tools-list").verdict).toBe("pass");
    expect(byId(report, "public-reachability").verdict).toBe("pass");

    // SECRET BOUNDARY: the minted token must NOT appear anywhere in the report.
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain("plain-secret-openai");
  });

  it("app down: token endpoint unreachable → token-mint SKIP, local + public SKIP (never PASS)", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    expect(byId(report, "token-mint").verdict).toBe("skip");
    expect(byId(report, "local-tools-list").verdict).toBe("skip");
    expect(byId(report, "public-reachability").verdict).toBe("skip");
    // 1+2 is a pure DB read — still PASS.
    expect(byId(report, "llm-mcp-access").verdict).toBe("pass");
  });

  it("local PASS but PUBLIC unreachable → public SKIP (codex must-fix: local success alone is NOT proof)", async () => {
    const fetchImpl = makeFetch({
      "POST http://localhost:3000/api/auth/oauth2/token": () => jsonResponse(200, { access_token: "t" }),
      "POST http://localhost:3000/api/mcp": () =>
        jsonResponse(200, { result: { tools: [{ name: "crm_contact_search" }] } }),
      "POST https://node.example.ts.net/api/mcp": () => {
        throw new Error("ETIMEDOUT");
      },
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: NO_DOCKER,
    });
    expect(byId(report, "local-tools-list").verdict).toBe("pass");
    expect(byId(report, "public-reachability").verdict).toBe("skip");
  });

  // Both endpoints answer with the given names; a null list makes that endpoint
  // unreachable.
  async function reportForToolLists(localNames, publicNames) {
    const answer = (names) => () => {
      if (names === null) throw new Error("ECONNREFUSED");
      return jsonResponse(200, { result: { tools: names.map((name) => ({ name })) } });
    };
    return gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: makeFetch({
        "POST http://localhost:3000/api/auth/oauth2/token": () => jsonResponse(200, { access_token: "t" }),
        "POST http://localhost:3000/api/mcp": answer(localNames),
        "POST https://node.example.ts.net/api/mcp": answer(publicNames),
      }),
      dockerImpl: NO_DOCKER,
    });
  }

  it("no tool is required by name: any non-empty list passes, locally and publicly", async () => {
    const report = await reportForToolLists(["some_tool"], ["some_tool"]);
    expect(byId(report, "local-tools-list").verdict).toBe("pass");
    expect(byId(report, "public-reachability").verdict).toBe("pass");
  });

  it("an empty tools/list FAILS, locally and publicly", async () => {
    const report = await reportForToolLists([], []);
    expect(byId(report, "local-tools-list").verdict).toBe("fail");
    expect(byId(report, "local-tools-list").detail).toMatch(/returned 0 tools/);
    expect(byId(report, "public-reachability").verdict).toBe("fail");
    expect(byId(report, "public-reachability").detail).toMatch(/returned 0 tools/);
  });

  it("an empty public list FAILS even when there is no local list", async () => {
    const report = await reportForToolLists(null, []);
    expect(byId(report, "local-tools-list").verdict).toBe("skip");
    expect(byId(report, "public-reachability").verdict).toBe("fail");
  });

  it("no local list: a public list with one tool passes", async () => {
    const report = await reportForToolLists(null, ["some_tool"]);
    expect(byId(report, "local-tools-list").verdict).toBe("skip");
    expect(byId(report, "public-reachability").verdict).toBe("pass");
  });

  it("a public list that holds every local name and more passes", async () => {
    const report = await reportForToolLists(["tool_a"], ["tool_b", "tool_a"]);
    expect(byId(report, "public-reachability").verdict).toBe("pass");
  });

  it("--fix plans no `setup dev` when no write tool is listed", async () => {
    const report = await reportForToolLists(["some_tool"], ["some_tool"]);
    expect(planDoctorFixActions(report)).not.toContain("setup");
  });

  // Both endpoints answer tools/list in pages. `pageOf(cursor)` gives one
  // answer's `result`; every cursor that was asked for is recorded per endpoint.
  async function reportForPagedLists(localPageOf, publicPageOf) {
    const asked = { local: [], public: [] };
    const answer = (side, pageOf) => (url, opts) => {
      const cursor = JSON.parse(opts.body).params.cursor;
      asked[side].push(cursor);
      return jsonResponse(200, { result: pageOf(cursor) });
    };
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: makeFetch({
        "POST http://localhost:3000/api/auth/oauth2/token": () => jsonResponse(200, { access_token: "t" }),
        "POST http://localhost:3000/api/mcp": answer("local", localPageOf),
        "POST https://node.example.ts.net/api/mcp": answer("public", publicPageOf),
      }),
      dockerImpl: NO_DOCKER,
    });
    return { report, asked };
  }

  const toolPage = (names, nextCursor) => ({ tools: names.map((name) => ({ name })), nextCursor });
  const twoPages = (first, second) => (cursor) =>
    cursor === undefined ? toolPage(first, "page-2") : toolPage(second);

  it("a public list split over two pages holds every local name", async () => {
    const { report, asked } = await reportForPagedLists(
      () => toolPage(["tool_a", "tool_b"]),
      twoPages(["tool_a"], ["tool_b"]),
    );
    expect(byId(report, "public-reachability").verdict).toBe("pass");
    expect(asked.public).toEqual([undefined, "page-2"]);
    expect(planDoctorFixActions(report)).not.toContain("setup");
  });

  it("a local tool on a later page is compared with the public list", async () => {
    const { report } = await reportForPagedLists(
      twoPages(["tool_a"], ["tool_b"]),
      () => toolPage(["tool_a"]),
    );
    expect(byId(report, "local-tools-list").detail).toBe("2 tool(s)");
    expect(byId(report, "public-reachability").verdict).toBe("fail");
    expect(byId(report, "public-reachability").detail).toMatch(/missing 1 of the 2 tool\(s\)/);
  });

  it("a list that does not end stops at the page cap and FAILS", async () => {
    let n = 0;
    const endless = () => toolPage(["tool_a"], `page-${(n += 1)}`);
    const { report, asked } = await reportForPagedLists(endless, endless);
    for (const id of ["local-tools-list", "public-reachability"]) {
      expect(byId(report, id).verdict).toBe("fail");
      expect(byId(report, id).detail).toMatch(/did not end after 100 pages/);
    }
    expect(asked.local).toHaveLength(100);
    expect(asked.public).toHaveLength(100);
  });

  it("a repeated page cursor FAILS at once", async () => {
    const stuck = () => toolPage(["tool_a"], "again");
    const { report, asked } = await reportForPagedLists(stuck, stuck);
    for (const id of ["local-tools-list", "public-reachability"]) {
      expect(byId(report, id).verdict).toBe("fail");
      expect(byId(report, id).detail).toMatch(/repeated a page cursor/);
    }
    expect(asked.local).toEqual([undefined, "again"]);
  });

  it("a page cursor that is not text FAILS", async () => {
    const broken = () => toolPage(["tool_a"], 7);
    const { report } = await reportForPagedLists(broken, broken);
    expect(byId(report, "local-tools-list").verdict).toBe("fail");
    expect(byId(report, "public-reachability").detail).toMatch(/not text/);
  });

  // Like reportForPagedLists, but `answerFor(cursor, options)` gives one side's
  // whole response (or throws), so a later page can go wrong.
  const BEARER = "minted-bearer-value";
  function gatherWithAnswers(localAnswer, publicAnswer) {
    const route = (answer) => (url, opts) => answer(JSON.parse(opts.body).params.cursor, opts);
    return gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: makeFetch({
        "POST http://localhost:3000/api/auth/oauth2/token": () => jsonResponse(200, { access_token: BEARER }),
        "POST http://localhost:3000/api/mcp": route(localAnswer),
        "POST https://node.example.ts.net/api/mcp": route(publicAnswer),
      }),
      dockerImpl: NO_DOCKER,
    });
  }
  const listAnswer = (names, nextCursor) => jsonResponse(200, { result: toolPage(names, nextCursor) });
  const whole = (names) => () => listAnswer(names);
  // Page 1 lists tool_a and names a next page; `second` answers that page.
  const brokenSecondPage = (second) => (cursor, opts) =>
    cursor === undefined ? listAnswer(["tool_a"], "page-2") : second(opts);
  const rpcError = (message) => () =>
    jsonResponse(200, { jsonrpc: "2.0", id: 2, error: { code: -32602, message } });
  const notJson = () => ({
    ok: true,
    status: 200,
    async json() {
      throw new SyntaxError("Unexpected token <");
    },
  });

  it.each([
    ["a JSON-RPC error", rpcError("Invalid cursor"), /page 2 answered without a tool list \(JSON-RPC error -32602: Invalid cursor\)/],
    ["a result without a tool list", () => jsonResponse(200, { result: {} }), /page 2 answered without a tool list$/],
    ["a null body", () => jsonResponse(200, null), /page 2 answered without a tool list$/],
    ["a body that is not JSON", notJson, /page 2 answered without a tool list \(the answer is not JSON\)/],
    ["an HTTP error", () => jsonResponse(500, {}), /returned HTTP 500 on page 2/],
    ["an entry without a name", () => jsonResponse(200, { result: { tools: [{ name: "tool_b" }, {}] } }), /page 2 holds a tool entry without a name/],
    ["an entry with an empty name", () => listAnswer([""]), /page 2 holds a tool entry without a name/],
  ])("a later page that answers with %s FAILS, locally and publicly", async (_what, second, detail) => {
    const local = await gatherWithAnswers(brokenSecondPage(second), whole(["tool_a"]));
    expect(byId(local, "local-tools-list").verdict).toBe("fail");
    expect(byId(local, "local-tools-list").detail).toMatch(detail);

    const pub = await gatherWithAnswers(whole(["tool_a", "tool_b"]), brokenSecondPage(second));
    expect(byId(pub, "public-reachability").verdict).toBe("fail");
    expect(byId(pub, "public-reachability").detail).toMatch(detail);
  });

  it("a later page that cannot be reached SKIPS, as the first page does", async () => {
    const down = () => {
      throw new Error("ETIMEDOUT");
    };
    const report = await gatherWithAnswers(brokenSecondPage(down), brokenSecondPage(down));
    expect(byId(report, "local-tools-list").verdict).toBe("skip");
    expect(byId(report, "public-reachability").verdict).toBe("skip");
  });

  it("a first page that is a JSON-RPC error FAILS with its code", async () => {
    const report = await gatherWithAnswers(rpcError("Invalid request"), whole(["tool_a"]));
    expect(byId(report, "local-tools-list").detail).toMatch(/page 1 .*JSON-RPC error -32602: Invalid request/);
  });

  it("a JSON-RPC error message is cut short and never shows the Bearer", async () => {
    const report = await gatherWithAnswers(
      rpcError(`bad bearer ${BEARER}\n${"x".repeat(500)}`),
      whole(["tool_a"]),
    );
    const detail = byId(report, "local-tools-list").detail;
    expect(detail).toContain("bad bearer [token] ");
    expect(detail).not.toContain(BEARER);
    expect(detail).not.toContain("\n");
    expect(detail.length).toBeLessThan(220);
  });

  it("a name that two pages list counts once", async () => {
    const twice = (cursor) => (cursor === undefined ? listAnswer(["tool_a"], "p2") : listAnswer(["tool_a", "tool_b"]));
    const report = await gatherWithAnswers(twice, whole(["tool_a", "tool_b"]));
    expect(byId(report, "local-tools-list").detail).toBe("2 tool(s)");
  });

  it("an empty-string marker names another page and a null marker ends the list", async () => {
    const asked = [];
    const emptyMarker = (cursor) => {
      asked.push(cursor);
      return cursor === undefined ? listAnswer(["tool_a"], "") : listAnswer(["tool_b"], null);
    };
    const report = await gatherWithAnswers(emptyMarker, whole(["tool_a", "tool_b"]));
    expect(asked).toEqual([undefined, ""]);
    expect(byId(report, "local-tools-list").detail).toBe("2 tool(s)");
    expect(byId(report, "public-reachability").verdict).toBe("pass");
  });

  it("a list that keeps paging past 30 s stops there and SKIPS", async () => {
    vi.useFakeTimers();
    try {
      let pages = 0;
      // Every page arrives after 4 s, within its own bound, and names a next one.
      const slow = (_cursor, opts) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(listAnswer(["tool_a"], `page-${(pages += 1)}`)), 4000);
          opts.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      const run = gatherWithAnswers(slow, slow);
      await vi.advanceTimersByTimeAsync(1_000_000);
      const report = await run;
      for (const id of ["local-tools-list", "public-reachability"]) {
        expect(byId(report, id).verdict).toBe("skip");
        expect(byId(report, id).detail).toMatch(/did not finish within 30 s/);
      }
      // Seven whole pages per list; the eighth is cut at the bound.
      expect(pages).toBe(14);
    } finally {
      vi.useRealTimers();
    }
  });

  it("creds-only (no public URL): token-mint still runs but public is SKIP, llm-mcp-access FAIL", async () => {
    const fetchImpl = makeFetch({
      "POST http://localhost:3000/api/auth/oauth2/token": () => jsonResponse(200, { access_token: "t" }),
      "POST http://localhost:3000/api/mcp": () =>
        jsonResponse(200, { result: { tools: [{ name: "crm_contact_search" }] } }),
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient({ [LLM_KEY]: provisionedLlm(), [MCP_KEY]: {} }),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: NO_DOCKER,
    });
    expect(byId(report, "llm-mcp-access").verdict).toBe("fail");
    expect(byId(report, "public-reachability").verdict).toBe("skip");
  });

  it("WP/Drupal: container down → SKIP (never PASS); docker absent → SKIP", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    expect(byId(report, "wordpress-readiness").verdict).toBe("skip");
    expect(byId(report, "drupal-readiness").verdict).toBe("skip");
  });

  it("WP readiness: container up + mcp-adapter route present + all plugins active → PASS", async () => {
    const fetchImpl = makeFetch({
      __default: (url) => {
        if (url.includes("mcp-adapter-default-server")) return jsonResponse(200, {});
        if (url.includes("_mcp_tools")) return jsonResponse(200, {});
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = makeDocker({
      running: ["cinatra-wordpress-1", "cinatra-drupal-1"],
      plugins: ["cinatra", "abilities-api", "mcp-adapter", "akismet"],
      modules: ["system", "cinatra", "node"],
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl,
    });
    expect(byId(report, "wordpress-readiness").verdict).toBe("pass");
    expect(byId(report, "drupal-readiness").verdict).toBe("pass");
  });

  it("WP/Drupal readiness: a 5xx/3xx route status → SKIP, never PASS (codex must-fix)", async () => {
    const fetchImpl = makeFetch({
      __default: (url) => {
        if (url.includes("mcp-adapter-default-server")) return jsonResponse(503, {});
        if (url.includes("_mcp_tools")) return jsonResponse(500, {});
        throw new Error("ECONNREFUSED");
      },
    });
    // Containers up + plugins/modules active — but the route returns 5xx, so the
    // route is NOT proven present → must SKIP (a 500 is not proof of readiness).
    const dockerImpl = makeDocker({
      running: ["cinatra-wordpress-1", "cinatra-drupal-1"],
      plugins: ["cinatra", "abilities-api", "mcp-adapter"],
      modules: ["cinatra"],
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl,
    });
    expect(byId(report, "wordpress-readiness").verdict).toBe("skip");
    expect(byId(report, "drupal-readiness").verdict).toBe("skip");
  });

  it("a public list that misses a local name FAILS (stale/wrong endpoint)", async () => {
    const report = await reportForToolLists(["tool_a", "tool_b"], ["tool_a", "tool_c"]);
    expect(byId(report, "local-tools-list").verdict).toBe("pass");
    const pub = byId(report, "public-reachability");
    expect(pub.verdict).toBe("fail");
    expect(pub.detail).toMatch(/missing 1 of the 2 tool\(s\)/);
    expect(planDoctorFixActions(report)).toContain("setup");
  });

  it("WP readiness: route present but a required plugin inactive → FAIL", async () => {
    const fetchImpl = makeFetch({
      __default: (url) => {
        if (url.includes("mcp-adapter-default-server")) return jsonResponse(401, {});
        if (url.includes("_mcp_tools")) return jsonResponse(404, {});
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = makeDocker({
      running: ["cinatra-wordpress-1", "cinatra-drupal-1"],
      plugins: ["cinatra"], // abilities-api + mcp-adapter missing
      modules: [], // cinatra module not enabled
    });
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl,
    });
    const wp = byId(report, "wordpress-readiness");
    expect(wp.verdict).toBe("fail");
    expect(wp.detail).toMatch(/abilities-api|mcp-adapter/);
    // Drupal: /_mcp_tools 404 → module not enabled → FAIL.
    expect(byId(report, "drupal-readiness").verdict).toBe("fail");
  });

  it("counts add up across all 8 assertions", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    const total = report.counts.pass + report.counts.fail + report.counts.skip;
    expect(total).toBe(report.assertions.length);
    expect(report.assertions.length).toBe(8);
  });
});

// =========================================================================
// cinatra#14 — `cinatra doctor --fix` auto-remediation
// =========================================================================

// Minimal report builder keyed by assertion id → { verdict, detail }.
function makeReport(byIdMap = {}) {
  const assertions = Object.entries(byIdMap).map(([id, v]) => ({
    id,
    label: id,
    verdict: v.verdict,
    detail: v.detail ?? "",
    remediation: null,
  }));
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const a of assertions) counts[a.verdict] += 1;
  return { assertions, counts };
}

describe("planDoctorFixActions — verdict → remediation mapping (pure)", () => {
  it("no public MCP URL (llm-mcp-access FAIL) → ['tunnel'] only", () => {
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "1 provider(s) provisioned, but NO public MCP URL is set",
      },
      "public-reachability": {
        verdict: "skip",
        detail: "no public MCP URL configured (see the LLM-MCP-access assertion)",
      },
    });
    expect(planDoctorFixActions(report)).toEqual(["tunnel"]);
  });

  it("missing provider creds → re-provision via 'setup'; with no URL also 'tunnel' (setup first)", () => {
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "no LLM provider credentials and no public MCP URL",
      },
    });
    // 'setup' (creds) runs before 'tunnel' (URL re-establish then verify).
    expect(planDoctorFixActions(report)).toEqual(["setup", "tunnel"]);
  });

  it("public endpoint REJECTS the Bearer (public-reachability FAIL) → ['setup'] only", () => {
    const report = makeReport({
      "llm-mcp-access": { verdict: "pass", detail: "ok" },
      "public-reachability": {
        verdict: "fail",
        detail: "public tools/list returned HTTP 401",
      },
    });
    expect(planDoctorFixActions(report)).toEqual(["setup"]);
  });

  it("all checks pass → no actions", () => {
    const report = makeReport({
      "llm-mcp-access": { verdict: "pass", detail: "ok" },
      "public-reachability": { verdict: "pass", detail: "ok" },
    });
    expect(planDoctorFixActions(report)).toEqual([]);
  });

  it("only CMS / app-down SKIPs (no URL/creds issue) → no actions (CMS not auto-fixed)", () => {
    const report = makeReport({
      "llm-mcp-access": { verdict: "pass", detail: "ok" },
      "public-reachability": {
        verdict: "skip",
        detail: "the configured public MCP URL is unreachable or timed out",
      },
      "wordpress-readiness": {
        verdict: "skip",
        detail: "WordPress dev container is not running",
      },
      "dev-apps-presence": { verdict: "fail", detail: "dev-app clone missing" },
    });
    expect(planDoctorFixActions(report)).toEqual([]);
  });
});

describe("applyDoctorFix — runs planned remediations through injected seams", () => {
  function recordingDeps() {
    const calls = [];
    return {
      calls,
      deps: {
        runSetup: async (mode) => {
          calls.push(`setup:${mode}`);
        },
        runDevTunnel: async (argv) => {
          calls.push(`tunnel:${argv.join(" ")}`);
        },
      },
    };
  }

  it("no-URL report → calls dev tunnel start, not setup", async () => {
    const { calls, deps } = recordingDeps();
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "1 provider(s) provisioned, but NO public MCP URL is set",
      },
    });
    const result = await applyDoctorFix({ report, deps });
    expect(calls).toEqual(["tunnel:start"]);
    expect(result.applied).toEqual(["tunnel"]);
    expect(result.failed).toEqual([]);
  });

  it("missing-creds report → runs setup dev THEN dev tunnel start in order", async () => {
    const { calls, deps } = recordingDeps();
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "no LLM provider credentials and no public MCP URL",
      },
    });
    const result = await applyDoctorFix({ report, deps });
    expect(calls).toEqual(["setup:dev", "tunnel:start"]);
    expect(result.attempted).toEqual(["setup", "tunnel"]);
    expect(result.applied).toEqual(["setup", "tunnel"]);
  });

  it("healthy report → no seam invoked", async () => {
    const { calls, deps } = recordingDeps();
    const report = makeReport({
      "llm-mcp-access": { verdict: "pass", detail: "ok" },
      "public-reachability": { verdict: "pass", detail: "ok" },
    });
    const result = await applyDoctorFix({ report, deps });
    expect(calls).toEqual([]);
    expect(result.attempted).toEqual([]);
  });

  it("a failed `setup` prerequisite ABORTS the dependent tunnel bring-up (fail-closed)", async () => {
    // SECURITY: `tunnel` exposes the public MCP endpoint via Funnel; it must
    // only run once `setup` (OAuth/JWKS/public-URL provisioning) succeeded. If
    // setup fails we MUST NOT bring the Funnel up over an unprovisioned auth
    // surface — the dependent action is aborted, never attempted.
    const calls = [];
    const deps = {
      runSetup: async () => {
        calls.push("setup");
        throw new Error("provisioning blew up");
      },
      runDevTunnel: async (argv) => {
        calls.push(`tunnel:${argv.join(" ")}`);
      },
    };
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "no LLM provider credentials and no public MCP URL",
      },
    });
    const result = await applyDoctorFix({ report, deps });
    // setup threw → tunnel is ABORTED, never invoked.
    expect(calls).toEqual(["setup"]);
    expect(calls).not.toContain("tunnel:start");
    expect(result.failed).toEqual(["setup"]);
    expect(result.aborted).toEqual(["tunnel"]);
    expect(result.applied).toEqual([]);
  });

  it("a failed independent remediation does NOT abort the tunnel when setup succeeded", async () => {
    // Guard the converse: only a FAILED PREREQUISITE gates the tunnel. When
    // setup SUCCEEDS, the tunnel still runs as planned.
    const calls = [];
    const deps = {
      runSetup: async () => {
        calls.push("setup");
      },
      runDevTunnel: async (argv) => {
        calls.push(`tunnel:${argv.join(" ")}`);
      },
    };
    const report = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "no LLM provider credentials and no public MCP URL",
      },
    });
    const result = await applyDoctorFix({ report, deps });
    expect(calls).toEqual(["setup", "tunnel:start"]);
    expect(result.applied).toEqual(["setup", "tunnel"]);
    expect(result.aborted).toEqual([]);
    expect(result.failed).toEqual([]);
  });

  it("SECRET BOUNDARY: a thrown remediation error is NOT echoed to output", async () => {
    // Assembled from fragments so no credential-shaped literal exists in source
    // (the secret-scan gate flags a verbatim connection-string literal). At
    // runtime this stands in for the kind of secret-bearing connection string a
    // `setup`/`tunnel` error can carry; the gate-relevant property is that the
    // applier never echoes the thrown message.
    const SECRET = ["sentinel", "user", "DO-NOT-LOG-CREDENTIAL", "db.internal"].join("::");
    const logs = [];
    const origErr = console.error;
    const origLog = console.log;
    console.error = (...a) => logs.push(a.join(" "));
    console.log = (...a) => logs.push(a.join(" "));
    try {
      const deps = {
        runSetup: async () => {
          throw new Error(`connection failed: ${SECRET}`);
        },
        runDevTunnel: async () => {},
      };
      const report = makeReport({
        "llm-mcp-access": {
          verdict: "fail",
          detail: "no LLM provider credentials and no public MCP URL",
        },
      });
      await applyDoctorFix({ report, deps });
    } finally {
      console.error = origErr;
      console.log = origLog;
    }
    expect(logs.join("\n")).not.toContain("DO-NOT-LOG-CREDENTIAL");
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

describe("runDoctorCore — gather → remediate → fresh re-gather → gate", () => {
  function failingThenHealthy() {
    const reports = [
      makeReport({
        "llm-mcp-access": {
          verdict: "fail",
          detail: "1 provider(s) provisioned, but NO public MCP URL is set",
        },
      }),
      makeReport({ "llm-mcp-access": { verdict: "pass", detail: "ok" } }),
    ];
    let i = 0;
    const calls = [];
    const gather = async () => {
      calls.push("gather");
      return reports[Math.min(i++, reports.length - 1)];
    };
    return { gather, calls };
  }

  it("without --fix: gathers ONCE, no remediation, gates on the (failing) report", async () => {
    const { gather, calls } = failingThenHealthy();
    let applied = false;
    const res = await runDoctorCore({
      strict: false,
      fix: false,
      gather,
      applyFix: async () => {
        applied = true;
      },
    });
    expect(calls).toEqual(["gather"]);
    expect(applied).toBe(false);
    expect(res.fixed).toBe(false);
    expect(res.exitNonZero).toBe(true); // first report had a FAIL
  });

  it("with --fix on a failing report: remediates, RE-GATHERS, gates on the post-fix report", async () => {
    const { gather, calls } = failingThenHealthy();
    let applied = false;
    const res = await runDoctorCore({
      strict: false,
      fix: true,
      gather,
      applyFix: async () => {
        applied = true;
      },
    });
    expect(applied).toBe(true);
    expect(calls).toEqual(["gather", "gather"]); // fresh re-gather after fix
    expect(res.fixed).toBe(true);
    expect(res.exitNonZero).toBe(false); // post-fix report PASSes → exit 0
  });

  it("with --fix when the fix does NOT stick: final (still-failing) report gates non-zero", async () => {
    const stillFailing = makeReport({
      "llm-mcp-access": {
        verdict: "fail",
        detail: "1 provider(s) provisioned, but NO public MCP URL is set",
      },
    });
    const calls = [];
    const res = await runDoctorCore({
      strict: false,
      fix: true,
      gather: async () => {
        calls.push("gather");
        return stillFailing;
      },
      applyFix: async () => {},
    });
    expect(calls).toEqual(["gather", "gather"]);
    expect(res.exitNonZero).toBe(true); // fix didn't help → still gates non-zero
  });

  it("with --fix on an already-healthy report: no remediation, no re-gather", async () => {
    const healthy = makeReport({ "llm-mcp-access": { verdict: "pass", detail: "ok" } });
    let applied = false;
    const calls = [];
    const res = await runDoctorCore({
      strict: false,
      fix: true,
      gather: async () => {
        calls.push("gather");
        return healthy;
      },
      applyFix: async () => {
        applied = true;
      },
    });
    expect(applied).toBe(false);
    expect(calls).toEqual(["gather"]); // no re-gather when nothing to fix
    expect(res.exitNonZero).toBe(false);
  });

  it("--strict gates non-zero on a SKIP-only report (no --fix)", async () => {
    const skipOnly = makeReport({
      "public-reachability": {
        verdict: "skip",
        detail: "the configured public MCP URL is unreachable or timed out",
      },
    });
    const res = await runDoctorCore({
      strict: true,
      fix: false,
      gather: async () => skipOnly,
      applyFix: async () => {},
    });
    expect(res.exitNonZero).toBe(true);
  });
});

// =========================================================================
// WayFlow agent runtime readiness. cinatra#2654: an install that owns a local
// compose stack starts the runtime by DEFAULT, so an absent container is a
// FAILURE, not the expected fresh-install state. The two legitimate non-failing
// cases are read from the install's own recorded decision in .env.local:
// `off` (deliberate --no-wayflow) and `external` (owns no local stack).
// =========================================================================
describe("gatherDoctorReport: wayflow-readiness", () => {
  // With no recorded install row for this dir, the assertion falls back to the
  // EFFECTIVE compose project (env or checkout basename). Tests derive the same
  // one the assertion will (repoRoot: process.cwd()).
  const PROJECT = effectiveComposeProjectName(process.cwd());
  const WAYFLOW_UP = makeDocker({
    composeRunning: [{ project: PROJECT, service: "wayflow", name: `${PROJECT}-wayflow-1` }],
  });
  function baseStore() {
    return { [LLM_KEY]: provisionedLlm(), [MCP_KEY]: publicUrlRow() };
  }
  async function reportWith({ fetchImpl, dockerImpl }) {
    return gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl,
    });
  }

  it("container down on an install that promised one → FAIL with the exact start command", async () => {
    const report = await reportWith({ fetchImpl: throwingFetch(), dockerImpl: NO_DOCKER });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("fail");
    expect(a.detail).toMatch(/ECONNREFUSED/);
    expect(a.remediation).toContain("cinatra instance wayflow start");
  });

  it("container down after a recorded --no-wayflow opt-out → SKIP that names the opt-out", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: { ...ENV, CINATRA_WAYFLOW_RUNTIME: "off" },
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("skip");
    expect(a.detail).toContain("--no-wayflow");
    expect(a.detail).toContain("intentional opt-out");
  });

  it("container down on an install that owns no local stack → SKIP that says so explicitly", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: { ...ENV, CINATRA_WAYFLOW_RUNTIME: "external" },
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("skip");
    expect(a.detail).toContain("owns no local compose stack");
  });

  it("an unrecognised recorded value reads as promised (default-on) → FAIL", async () => {
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: { ...ENV, CINATRA_WAYFLOW_RUNTIME: "banana" },
      repoRoot: process.cwd(),
      fetchImpl: throwingFetch(),
      dockerImpl: NO_DOCKER,
    });
    expect(byId(report, "wayflow-readiness").verdict).toBe("fail");
  });

  it("container up + /.health ok → PASS with the mounted agent count", async () => {
    const fetchImpl = makeFetch({
      "GET http://127.0.0.1:3010/.health": () => jsonResponse(200, { status: "ok", agents: 3 }),
      __default: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = WAYFLOW_UP;
    const report = await reportWith({ fetchImpl, dockerImpl });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("pass");
    expect(a.detail).toMatch(/ok/);
    expect(a.detail).toMatch(/3 agent\(s\) mounted/);
  });

  it("container up + /.health degraded → PASS (per-agent failures never condemn the runtime), detail names the failures", async () => {
    const fetchImpl = makeFetch({
      "GET http://127.0.0.1:3010/.health": () =>
        jsonResponse(200, { status: "degraded", agents: 2, failed_agents: ["@acme/broken"] }),
      __default: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = WAYFLOW_UP;
    const report = await reportWith({ fetchImpl, dockerImpl });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("pass");
    expect(a.detail).toMatch(/degraded/);
    expect(a.detail).toMatch(/1 agent\(s\) failed to load/);
  });

  it("container up but /.health not answering (loader booting) → SKIP, never PASS", async () => {
    const dockerImpl = WAYFLOW_UP;
    const report = await reportWith({ fetchImpl: throwingFetch(), dockerImpl });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("skip");
    expect(a.detail).toMatch(/booting/);
  });

  it("container up + /.health non-200 → FAIL with the restart remediation", async () => {
    const fetchImpl = makeFetch({
      "GET http://127.0.0.1:3010/.health": () => jsonResponse(500, { error: "boom" }),
      __default: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = WAYFLOW_UP;
    const report = await reportWith({ fetchImpl, dockerImpl });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("fail");
    expect(a.remediation).toContain("cinatra instance wayflow start");
  });

  it("a wayflow container under a DIFFERENT compose project is not ours → FAIL naming our project", async () => {
    const dockerImpl = makeDocker({
      composeRunning: [{ project: "someone-elses-stack", service: "wayflow", name: "someone-elses-stack-wayflow-1" }],
    });
    const report = await reportWith({ fetchImpl: throwingFetch(), dockerImpl });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("fail");
    expect(a.detail).toContain(`compose project "${PROJECT}"`);
    expect(a.remediation).toContain("cinatra instance wayflow start");
  });

  it("the probe follows the port THIS instance PUBLISHED, even when .env.local still names the default stack", async () => {
    // cinatra-cli#233 — the isolated/attached instance whose `.env.local` was
    // never re-pointed. The record says :3010 (the DEFAULT stack); the container
    // resolved by this project's labels publishes :13010. Trusting the record
    // would report the default stack's readiness as this instance's — and if
    // that one serves the same labels, PASS over an empty instance.
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(String(url));
      return jsonResponse(200, { status: "ok", agents: 1 });
    };
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: { ...ENV, WAYFLOW_BASE_URL: "http://localhost:3010" },
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: makeDocker({
        composeRunning: [{ project: PROJECT, service: "wayflow", name: `${PROJECT}-wayflow-1` }],
        published: "127.0.0.1:13010",
      }),
    });
    expect(byId(report, "wayflow-readiness").verdict).toBe("pass");
    expect(seen).toContain("http://127.0.0.1:13010/.health");
    expect(seen.some((u) => u.startsWith("http://localhost:3010"))).toBe(false);
  });

  it("nothing published falls back to the RECORDED endpoint (never a hardcoded :3010)", async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(String(url));
      return jsonResponse(200, { status: "ok", agents: 1 });
    };
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: { ...ENV, WAYFLOW_BASE_URL: "http://localhost:13010" },
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: makeDocker({
        composeRunning: [{ project: PROJECT, service: "wayflow", name: `${PROJECT}-wayflow-1` }],
        published: null,
      }),
    });
    expect(byId(report, "wayflow-readiness").verdict).toBe("pass");
    expect(seen).toContain("http://localhost:13010/.health");
  });

  it("container up, nothing published and nothing recorded → SKIP: it REFUSES to probe the default stack", async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(String(url));
      return jsonResponse(200, { status: "ok", agents: 1 });
    };
    const report = await gatherDoctorReport({
      client: createMetadataClient(baseStore()),
      schemaName: SCHEMA,
      env: ENV,
      repoRoot: process.cwd(),
      fetchImpl,
      dockerImpl: makeDocker({
        composeRunning: [{ project: PROJECT, service: "wayflow", name: `${PROJECT}-wayflow-1` }],
        published: null,
      }),
    });
    const a = byId(report, "wayflow-readiness");
    expect(a.verdict).toBe("skip");
    expect(a.detail).toContain("could not be determined");
    // The decisive part: no probe was sent ANYWHERE, least of all to :3010.
    expect(seen.some((u) => u.includes("/.health"))).toBe(false);
    expect(a.remediation).toContain("WAYFLOW_BASE_URL");
  });

  it("container up + 200 but an unknown status value → FAIL (only ok|degraded are healthy)", async () => {
    const fetchImpl = makeFetch({
      "GET http://127.0.0.1:3010/.health": () => jsonResponse(200, { status: "error" }),
      __default: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const dockerImpl = WAYFLOW_UP;
    const report = await reportWith({ fetchImpl, dockerImpl });
    expect(byId(report, "wayflow-readiness").verdict).toBe("fail");
  });
});

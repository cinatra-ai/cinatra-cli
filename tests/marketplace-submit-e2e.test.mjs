// REAL COMMAND end-to-end proof for the migrated marketplace MCP path
// (cinatra#2218, CLI leg).
//
// PROOF CLASS: real command, real library, loopback peer. This repo's discipline
// is that a CLI behaviour change is proven by RUNNING the command, not by
// importing its module — so this spawns the published entry point
// (`bin/cinatra.mjs extensions submit …`) as a real CHILD PROCESS, against a real
// `@modelcontextprotocol/server@2.0.0` peer over real loopback HTTP, with a real
// `npm pack`-shaped tarball on disk. Nothing is mocked and nothing is stubbed.
//
// LABELLED HONESTLY — the one leg that is NOT live: the PEER. The production
// marketplace is a WordPress plugin, it requires a vendor bearer token, and a
// submission MUTATES it, so a submit cannot be run against production from a
// test. The peer here is the reference server implementation standing in for it.
// The live evidence about the real peer's protocol behaviour is the separate
// (gated, anonymous, non-mutating) `marketplace-wire-negotiation.manual.test.mjs`.
// Together: this file proves the COMMAND works end to end over a real wire, that
// file proves the REAL PEER negotiates as this module expects.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { create as tarCreate } from "tar";

import { startMarketplacePeer } from "./helpers/marketplace-mcp-peer.mjs";

const BIN = resolve(fileURLToPath(new URL("../bin/cinatra.mjs", import.meta.url)));

let workDir;
let tarballPath;

/** Build a real .tgz with npm's `package/` prefix so pacote can read it. */
async function buildTarball(dir, dependencies) {
  const pkgDir = join(dir, "package");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(
    join(pkgDir, "package.json"),
    JSON.stringify(
      { name: "@acme/widget", version: "1.2.3", description: "e2e fixture", cinatra: { kind: "skill", dependencies } },
      null,
      2,
    ),
  );
  await writeFile(join(pkgDir, "README.md"), "# widget\n");
  const out = join(dir, "acme-widget-1.2.3.tgz");
  await tarCreate({ gzip: true, cwd: dir, file: out }, ["package"]);
  return out;
}

/**
 * Run the real CLI as a child process.
 *
 * ASYNC spawn, deliberately — NOT the `spawnSync` the rest of this suite's
 * child-process tests use. The MCP peer runs IN THIS PROCESS, so a synchronous
 * spawn would block the event loop that has to accept the child's connection:
 * the child would wait on a socket this process cannot answer until the child
 * exits, and both sides deadlock until the timeout. Sibling suites can use
 * `spawnSync` safely because nothing here has to serve the child while it runs.
 */
function runSubmit(extraEnv, args = [], tarball = tarballPath) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      [BIN, "extensions", "submit", tarball, ...args],
      {
        env: {
          ...process.env,
          // The base-URL override is honored only outside production — which is
          // itself part of what this exercises.
          NODE_ENV: "test",
          ...extraEnv,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolvePromise({ status, signal, stdout, stderr });
    });
  });
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "cinatra-submit-e2e-"));
  tarballPath = await buildTarball(workDir);
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("`cinatra extensions submit` — real command against a real MCP peer", () => {
  it("submits over the 2025-era wire and prints the marketplace's answer", async () => {
    const peer = await startMarketplacePeer({ era: "legacyOnly" });
    try {
      const res = await runSubmit({
        MARKETPLACE_BASE_URL: peer.baseUrl,
        CINATRA_MARKETPLACE_VENDOR_TOKEN: "vendor-token-1",
      });

      expect(res.status, `stdout: ${res.stdout}\nstderr: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("submission_id: sub_123");
      expect(res.stdout).toContain("target:        @acme/widget@1.2.3");
      expect(res.stdout).toContain("status:        pending");

      // The negotiation actually happened on the wire in the child process:
      // the probe was issued, this peer refused it, and the legacy handshake ran.
      const probe = peer.frames.find((f) => f.rpcMethod === "server/discover");
      expect(probe, "auto must issue the probe").toBeDefined();
      expect(probe.status).toBe(400);
      expect(peer.frames.some((f) => f.rpcMethod === "initialize")).toBe(true);

      // The vendor token reached the peer as a Bearer on the tool call.
      const call = peer.frames.find((f) => f.rpcMethod === "tools/call");
      expect(call.requestHeaders.authorization).toBe("Bearer vendor-token-1");

      // The tool name is the flattened `cinatra-<kebab>` wire form.
      expect(call.body).toContain("cinatra-extension-submit-for-review");
      // The identity the CLI derived FROM THE TARBALL reached the peer — read
      // off the recorded frame rather than echoed back by the peer, so this
      // asserts what the command actually sent.
      const sent = JSON.parse(call.body).params.arguments;
      expect(sent.namespace).toBe("@acme");
      expect(sent.extension_name).toBe("widget");
      expect(sent.version).toBe("1.2.3");
      // ...along with the digest/size/bytes the marketplace re-verifies.
      expect(sent.artifact_digest_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sent.artifact_size_bytes).toBeGreaterThan(0);
      expect(typeof sent.tarball_base64).toBe("string");
    } finally {
      await peer.close();
    }
  }, 90_000);

  it("submits over the MODERN 2026-07-28 wire against a peer that answers the probe", async () => {
    // The point of the migration: the v1 line could not reach this revision at all.
    const peer = await startMarketplacePeer({ era: "modern" });
    try {
      const res = await runSubmit({
        MARKETPLACE_BASE_URL: peer.baseUrl,
        CINATRA_MARKETPLACE_VENDOR_TOKEN: "vendor-token-2",
      });
      expect(res.status, `stdout: ${res.stdout}\nstderr: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("submission_id: sub_123");

      const call = peer.frames.find((f) => f.rpcMethod === "tools/call");
      expect(call.requestHeaders["mcp-protocol-version"]).toBe("2026-07-28");
      expect(call.requestHeaders["mcp-method"]).toBe("tools/call");
      expect(peer.frames.some((f) => f.rpcMethod === "initialize")).toBe(false);
    } finally {
      await peer.close();
    }
  }, 90_000);

  it("surfaces a marketplace tool error on stderr and exits non-zero", async () => {
    const peer = await startMarketplacePeer({ era: "legacyOnly", isError: true });
    try {
      const res = await runSubmit({
        MARKETPLACE_BASE_URL: peer.baseUrl,
        CINATRA_MARKETPLACE_VENDOR_TOKEN: "vendor-token-3",
      });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain(
        "Marketplace extension_submit_for_review returned an error: vendor not approved",
      );
    } finally {
      await peer.close();
    }
  }, 90_000);

  it("refuses to submit with no token, before opening any connection", async () => {
    const peer = await startMarketplacePeer({ era: "legacyOnly" });
    try {
      const res = await runSubmit({
        MARKETPLACE_BASE_URL: peer.baseUrl,
        CINATRA_MARKETPLACE_VENDOR_TOKEN: "",
        MARKETPLACE_INSTANCE_TOKEN: "",
      });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("No marketplace token set");
      expect(peer.frames, "no frames may reach the peer").toHaveLength(0);
    } finally {
      await peer.close();
    }
  }, 90_000);
});

/**
 * A loopback stand-in for the instance route `POST /api/cli/extensions/submit`
 * (cinatra#6600): it records each request and answers as the instance does
 * after it submitted with its own stored marketplace login.
 */
async function startInstanceStub(more = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          submission_id: "sub_via_instance",
          target_final_identity: "@acme/widget@1.2.3",
          status: "pending",
          idempotent_replay: false,
          ...more,
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    appUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}

describe("`cinatra extensions submit` through an attached instance (cinatra#6600)", () => {
  it("without a marketplace token in the shell, --app-url submits through the instance, which uses its stored login", async () => {
    const instance = await startInstanceStub();
    const peer = await startMarketplacePeer({ era: "legacyOnly" });
    try {
      const res = await runSubmit(
        {
          MARKETPLACE_BASE_URL: peer.baseUrl,
          CINATRA_MARKETPLACE_VENDOR_TOKEN: "",
          MARKETPLACE_INSTANCE_TOKEN: "",
        },
        ["--app-url", instance.appUrl, "--description", "via the instance"],
      );
      expect(res.status, `stdout: ${res.stdout}\nstderr: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("submission_id: sub_via_instance");
      expect(res.stdout).toContain("status:        pending");

      expect(instance.requests).toHaveLength(1);
      const [req] = instance.requests;
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/cli/extensions/submit");
      // Loopback: the instance's dev-admin bypass authorizes; no marketplace
      // credential travels from the CLI.
      expect(req.headers.authorization).toBeUndefined();
      const sent = JSON.parse(req.body);
      expect(sent).toMatchObject({
        namespace: "@acme",
        extension_name: "widget",
        version: "1.2.3",
        description: "via the instance",
      });
      expect(sent.artifact_digest_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sent.artifact_size_bytes).toBeGreaterThan(0);
      expect(typeof sent.tarball_base64).toBe("string");
      // The marketplace was not called by the CLI itself.
      expect(peer.frames).toHaveLength(0);
    } finally {
      await peer.close();
      await instance.close();
    }
  }, 90_000);

  async function submitNeedingThroughInstance(versionConstraint) {
    const dir = await mkdtemp(join(workDir, "instance-needs-"));
    const tarball = await buildTarball(dir, [
      { packageName: "@cinatra-ai/base-connector", edgeType: "runtime", requirement: "required", versionConstraint },
    ]);
    const instance = await startInstanceStub({ notices: [{ message: "A notice\nof the marketplace." }] });
    try {
      const env = { CINATRA_MARKETPLACE_VENDOR_TOKEN: "", MARKETPLACE_INSTANCE_TOKEN: "" };
      return { ...(await runSubmit(env, ["--app-url", instance.appUrl], tarball)), requests: instance.requests };
    } finally {
      await instance.close();
    }
  }

  it("sends the needed versions to the instance and prints the notices of its answer", async () => {
    const res = await submitNeedingThroughInstance({ kind: "exact", version: "1.2.0" });
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.requests[0].body).deps).toEqual(["@cinatra-ai/base-connector@1.2.0"]);
    expect(res.stdout).toContain("notice:        A notice\\u000aof the marketplace.\n");
  }, 90_000);

  it("refuses a version range through the instance, which the CLI cannot look up, and sends nothing", async () => {
    const res = await submitNeedingThroughInstance({ kind: "semver-range", range: "^1.2.0" });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("name an exact version of each one in package.json");
    expect(res.requests).toHaveLength(0);
  }, 90_000);

  // red-first-pin: a marketplace token in the shell still takes precedence over --app-url
  it("a marketplace token in the shell still takes precedence over --app-url", async () => {
    const instance = await startInstanceStub();
    const peer = await startMarketplacePeer({ era: "legacyOnly" });
    try {
      const res = await runSubmit(
        { MARKETPLACE_BASE_URL: peer.baseUrl, CINATRA_MARKETPLACE_VENDOR_TOKEN: "vendor-token-4" },
        ["--app-url", instance.appUrl],
      );
      expect(res.status, `stdout: ${res.stdout}\nstderr: ${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("submission_id: sub_123");
      const call = peer.frames.find((f) => f.rpcMethod === "tools/call");
      expect(call.requestHeaders.authorization).toBe("Bearer vendor-token-4");
      expect(instance.requests).toHaveLength(0);
    } finally {
      await peer.close();
      await instance.close();
    }
  }, 90_000);
});

describe("`cinatra extensions submit` with a needed extension", () => {
  const NAME = "@cinatra-ai/base-connector";
  const LIST = "cinatra-extension-submission-list-self";
  const GET = "cinatra-extension-get";
  const caret = { kind: "semver-range", range: "^1.2.0" };
  const exact = { kind: "exact", version: "1.2.0" };

  const ok = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
  const text = (value, isError = false) => ({ isError, content: [{ type: "text", text: value }] });
  const own = (over) => ok({ submissions: [{ namespace: "@cinatra-ai", extension_name: "base-connector", version: "1.2.4", status: "pending", ...over }] });
  const none = ok({ name: NAME, latest_version: null });

  async function submitNeeding(versionConstraint, { packageName = NAME, token = "vendor-token", ...peerOptions } = {}) {
    const dir = await mkdtemp(join(workDir, "needs-"));
    const tarball = await buildTarball(dir, [{ packageName, edgeType: "runtime", requirement: "required", versionConstraint }]);
    const peer = await startMarketplacePeer({ era: "legacyOnly", ...peerOptions });
    try {
      const env = { MARKETPLACE_BASE_URL: peer.baseUrl, CINATRA_REGISTRY_URL: peer.baseUrl, CINATRA_MARKETPLACE_VENDOR_TOKEN: token };
      const res = await runSubmit(env, [], tarball);
      const calls = peer.frames.filter((f) => f.rpcMethod === "tools/call").map((f) => JSON.parse(f.body).params);
      return { ...res, calls, submitted: calls.find((c) => c.name === "cinatra-extension-submit-for-review")?.arguments };
    } finally {
      await peer.close();
    }
  }

  it("submits one that waits for approval, without an extra option", async () => {
    const res = await submitNeeding(caret, { answers: { [LIST]: own(), [GET]: none } });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("submission_id: sub_123");
    expect(res.stderr).toContain(`Needed extensions: ${NAME}@1.2.4`);
    expect(res.submitted.deps).toEqual([`${NAME}@1.2.4`]);
    expect(res.calls.find((c) => c.name === GET).arguments).toEqual({ package_name: NAME });
  }, 90_000);

  it("submits an exact version without a lookup and shows the marketplace's refusal word for word", async () => {
    const errorText = `This extension cannot be submitted: the needed extension "${NAME}@1.2.0" is not published and does not wait for approval.`;
    const res = await submitNeeding(exact, { isError: true, errorText });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain(errorText);
    expect(res.submitted.deps).toEqual([`${NAME}@1.2.0`]);
    expect(res.calls).toHaveLength(1);
  }, 90_000);

  it("names one that is neither published nor submitted, and submits nothing", async () => {
    const res = await submitNeeding(caret, { answers: { [LIST]: ok({ submissions: [] }), [GET]: none } });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain(`for the needed extension "${NAME}" no version was found that fits "^1.2.0"`);
    expect(res.stderr).toContain("Submit the needed extensions first.");
    expect(res.submitted).toBeUndefined();
  }, 90_000);

  it("says that the token is missing when a lookup needs it", async () => {
    const res = await submitNeeding(caret, { token: "" });
    expect(res.stderr).toContain("CINATRA_MARKETPLACE_VENDOR_TOKEN");
  }, 90_000);

  // Every way from the marketplace to the terminal, each with an escape sequence and a line break.
  const FORGED = "\u001b[2K\nstatus: approved";
  const FAILED = `The needed extension "${NAME}" could not be looked up on the marketplace. Try again, or name its exact version.\n`;
  const NOT_FOUND = `This extension cannot be submitted: for the needed extension "${NAME}" no version was found that fits "^1.2.0"`;
  const PRINTED = "\\u001b[2K\\u000astatus: approved";
  it.each([
    ["the error of the list of submissions", { answers: { [LIST]: text(FORGED, true), [GET]: none } }, FAILED],
    ["a list that is no JSON", { answers: { [LIST]: text(FORGED), [GET]: none } }, FAILED],
    ["a list of another form", { answers: { [LIST]: ok({ submissions: FORGED }), [GET]: none } }, FAILED],
    ["entries of another form", { answers: { [LIST]: ok({ submissions: [null, FORGED, { [FORGED]: FORGED }] }), [GET]: none } }, NOT_FOUND],
    ["the name in the list", { answers: { [LIST]: own({ extension_name: `base-connector${FORGED}` }), [GET]: none } }, NOT_FOUND],
    ["the state in the list", { answers: { [LIST]: own({ status: `pending${FORGED}` }), [GET]: none } }, NOT_FOUND],
    ["the version in the list", { answers: { [LIST]: own({ version: `1.2.4${FORGED}` }), [GET]: none } }, NOT_FOUND],
    ["a version that ends in a line break", { answers: { [LIST]: own({ version: "1.2.4\n" }), [GET]: none } }, NOT_FOUND],
    ["the error of the latest version", { answers: { [LIST]: own(), [GET]: text(FORGED, true) } }, FAILED],
    ["a latest version that is no JSON", { answers: { [LIST]: own(), [GET]: text(FORGED) } }, FAILED],
    ["the latest version", { answers: { [LIST]: ok({ submissions: [] }), [GET]: ok({ name: FORGED, latest_version: `1.2.4${FORGED}` }) } }, NOT_FOUND],
    ["the refusal of the submission", { constraint: exact, isError: true, errorText: `Kind "skill${FORGED}".` }, `Kind "skill${PRINTED}".`],
  ])("prints nothing forged from %s", async (_where, { constraint = caret, ...peerOptions }, sentence) => {
    const res = await submitNeeding(constraint, peerOptions);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain(sentence);
    expect(res.stdout).toBe("");
    expect(res.stderr).not.toContain("\u001b");
    expect(res.stderr).not.toMatch(/^status: approved/m);
  }, 90_000);

  it("prints nothing forged from the answer to a submission", async () => {
    const res = await submitNeeding(exact, { toolResult: { submission_id: `a${FORGED}`, target_final_identity: `b${FORGED}`, status: `c${FORGED}` } });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toBe(`submission_id: a${PRINTED}\ntarget:        b${PRINTED}\nstatus:        c${PRINTED}\n`);
  }, 90_000);

  const answer = { submission_id: "sub_9", target_final_identity: "@acme/widget@1.2.3", status: "pending" };
  const PLAIN = "submission_id: sub_9\ntarget:        @acme/widget@1.2.3\nstatus:        pending\n";

  it("prints each notice of the answer on a line of its own, and exits as before", async () => {
    const notices = [
      { code: "lower_than_published", message: "Version 1.2.3 is lower than the published version 1.3.0." },
      { code: "too_large_for_zip", message: `Nobody can download${FORGED}` },
    ];
    const res = await submitNeeding(exact, { toolResult: { ...answer, notices } });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toBe(
      `${PLAIN}notice:        Version 1.2.3 is lower than the published version 1.3.0.\nnotice:        Nobody can download${PRINTED}\n`,
    );
  }, 90_000);

  it.each([
    ["no notices, as an older marketplace answers", {}],
    ["an empty list", { notices: [] }],
    ["notices of another form", { notices: [null, "text", { code: "x" }] }],
  ])("prints what it printed before for %s", async (_what, more) => {
    const res = await submitNeeding(exact, { toolResult: { ...answer, ...more } });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toBe(PLAIN);
  }, 90_000);

  it("refuses a needed extension without a valid name by its place, before anything is asked", async () => {
    const res = await submitNeeding(exact, { packageName: `${NAME}${FORGED}` });
    expect(res.stderr).toBe("This extension cannot be submitted: needed extension number 1 in its package.json has no valid name.\n");
    expect(res.calls).toEqual([]);
  }, 90_000);
});

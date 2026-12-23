// A new extension repository of every kind calls Cinatra's shared extension
// check, carries no copy of a check script, and passes that check (cinatra#3828).
// The check is fetched at the commit the generated caller pins.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EXTENSION_KINDS, KIND_SCOPE_POLICY } from "../src/authoring/kinds.mjs";
import { scaffold } from "../src/authoring/scaffold.mjs";
import {
  fetchPackagingVerdict, fetchSharedCheck, nonSkillPackageViolations, readCaller, runSharedCheck,
} from "./helpers/shared-check.mjs";

const CALLER = ".github/workflows/extension-conformance-gate.yml";
const OLD_COPY = "extension-kind-gate";

// Every kind, and every option that changes what a kind's repository holds.
const CASES = [
  ...EXTENSION_KINDS.map((kind) => [kind, { kind, name: "plain" }]),
  ["agent --assistant", { kind: "agent", name: "helper", assistant: true }],
  ["artifact --with-ui", { kind: "artifact", name: "drawn", withUi: true }],
  ["artifact --with-registry-items", { kind: "artifact", name: "tiled", withUi: true, withRegistryItems: true }],
];

function listFiles(dir, prefix = "") {
  return readdirSync(dir).flatMap((name) => {
    const rel = prefix ? `${prefix}/${name}` : name;
    return statSync(join(dir, name)).isDirectory() ? listFiles(join(dir, name), rel) : [rel];
  });
}

// An author's own scope where the kind allows one, else the default scope.
const scopeOf = (kind) => (KIND_SCOPE_POLICY[kind] === "any-scope" ? "example-org" : undefined);

let root;
let checkDir;
let problem = "no repository has a caller"; // why there is no check to run
const repos = new Map();

beforeAll(() => {
  // The real path: the check does not start from a path with a link in it.
  root = realpathSync(mkdtempSync(join(tmpdir(), "cinatra-shared-check-")));
  for (const [label, options] of CASES) {
    repos.set(label, scaffold({ ...options, scope: scopeOf(options.kind), targetParent: root }).targetDir);
  }
  const caller = join(repos.get(CASES[0][0]), CALLER);
  if (!existsSync(caller)) return; // the tests below say so
  const dir = join(root, "shared-check");
  mkdirSync(dir);
  try {
    fetchSharedCheck(readCaller(readFileSync(caller, "utf8")), dir);
    checkDir = dir;
  } catch (error) {
    problem = error.message;
  }
}, 300_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.each(CASES.map(([label]) => [label]))("a new repository: %s", (label) => {
  it("calls the shared check, enforcing, with both pins on one commit", () => {
    const file = join(repos.get(label), CALLER);
    expect(existsSync(file), `${CALLER} is written`).toBe(true);
    const caller = readCaller(readFileSync(file, "utf8"));
    expect(caller.repository).toBe("cinatra-ai/cinatra");
    expect(caller.workflow).toBe(".github/workflows/extension-conformance-gate-reusable.yml");
    expect(caller.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(caller.ref).toBe(caller.commit);
    expect(caller.enforce).toBe("true");
  });

  it("carries no copy of the old check script and nothing that runs one", () => {
    const dir = repos.get(label);
    const naming = listFiles(dir).filter(
      (rel) => rel.includes(OLD_COPY) || readFileSync(join(dir, rel), "utf8").includes(OLD_COPY),
    );
    expect(naming).toEqual([]);
  });

  it("passes the shared check", () => {
    expect(checkDir, problem).toBeDefined();
    const { status, output } = runSharedCheck(checkDir, repos.get(label));
    expect(status, output).toBe(0);
    expect(output).toMatch(/^ *conform$/m);
  }, 60_000);
});

// An instance refuses an artifact package that carries a SKILL.md, and registers
// only the types its manifest declares (cinatra#5580).
const ARTIFACTS = CASES.filter(([, { kind }]) => kind === "artifact").map(([label]) => [label]);
describe.each(ARTIFACTS)("what an instance reads of a new repository: %s", (label) => {
  const manifest = () => JSON.parse(readFileSync(join(repos.get(label), "package.json"), "utf8"));

  it("passes core's packaging verdict", async () => {
    expect(checkDir, problem).toBeDefined();
    const core = await fetchPackagingVerdict(checkDir);
    const { name: packageName, cinatra } = manifest();
    const files = listFiles(repos.get(label));
    const violations = (paths) => nonSkillPackageViolations(core, { packageName, kind: cinatra.kind, files: paths });
    expect(violations(files)).toEqual([]);
    // The verdict was really asked: one SKILL.md more and it refuses.
    expect(violations([...files, "skills/extra/SKILL.md"]).map((v) => v.code)).toEqual(["skill-md-in-non-skill-package"]);
  }, 60_000);

  it("declares one type of its own and names no skill", () => {
    const { name: packageName, cinatra } = manifest();
    expect(cinatra.artifact.skills).toBeUndefined();
    expect(cinatra.artifact.objectTypes).toHaveLength(1);
    const [{ type, claim, schema }] = cinatra.artifact.objectTypes;
    // Core registers a type only for the package its id names.
    expect(type).toMatch(/^@[\w-]+\/[\w-]+:[\w-]+$/);
    expect(type.split(":")[0]).toBe(packageName);
    expect(claim).toBe("dedicated");
    expect(schema.type).toBe("object");
  });
});

it("the shared check refuses a new repository that breaks a rule", () => {
  expect(checkDir, problem).toBeDefined();
  const { targetDir } = scaffold({ kind: "artifact", name: "broken", scope: "example-org", targetParent: root });
  const file = join(targetDir, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.cinatra.sdkAbiRange = "^2";
  writeFileSync(file, JSON.stringify(pkg, null, 2));
  const { status, output } = runSharedCheck(checkDir, targetDir);
  expect(status, output).toBe(1);
  expect(output).toContain("manifest.artifact-sdk-abi-range-present");
}, 60_000);

// An instance refuses a package that is not a skill and carries a SKILL.md
// (cinatra#5580). The artifact template still carries its matcher's skill.
describe.each([["agent"], ["agent --assistant"]])("core's packaging verdict: %s", (label) => {
  it("accepts the new repository, whose prompt is in the flow", async () => {
    expect(checkDir, problem).toBeDefined();
    const core = await fetchPackagingVerdict(checkDir);
    const dir = repos.get(label);
    const { name: packageName, cinatra } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const files = listFiles(dir);
    const violations = (paths) => nonSkillPackageViolations(core, { packageName, kind: cinatra.kind, files: paths });
    expect(violations(files)).toEqual([]);
    // The verdict was really asked: one SKILL.md more and it refuses.
    expect(violations([...files, "skills/extra/SKILL.md"]).map((v) => v.code)).toEqual(["skill-md-in-non-skill-package"]);

    const oas = readFileSync(join(dir, "cinatra/oas.json"), "utf8");
    expect(oas).not.toContain("SKILL.md");
    expect(JSON.parse(oas).$referenced_components.run.data.system).toContain("## Step-by-step recipe");
  }, 60_000);
});

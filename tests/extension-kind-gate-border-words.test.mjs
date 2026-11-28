// `cinatra.borderWords` (cinatra#4848, cinatra#4896): the declaration of the
// words an extension owns, which the cinatra monorepo's two border checks read
// over the pinned extensions. The monorepo's validator is
// `borderWordsIssues` in packages/sdk-extensions/src/border-words.ts; this gate
// must accept exactly what it accepts and refuse exactly what it refuses, with
// the key named in every message.
//
//   - a manifest that does NOT declare the key still passes (requiring it comes
//     later, when every pinned extension declares it);
//   - a declared value is validated for EVERY kind;
//   - the artifact kind admits the key (its manifest allowlist is closed).
//
// The expected messages below are the SDK validator's own, so a drift in either
// side's wording reddens here. The rule data (pattern, kind words, host port
// names) is pinned as literals because this repository cannot read the SDK.
//
// Fixtures use the scope `@example-org`. The artifact kind is the one exception:
// its package name must be `@cinatra-ai/<slug>-artifact` (ARTIFACT_NAME_RE), so
// its fixture is a scaffolded repo, run through the COPIED gate exactly as an
// author's CI runs it.

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { scaffold } from "../src/authoring/scaffold.mjs";
import {
  BORDER_WORD_PATTERN,
  BORDER_WORD_RESERVED_WORDS,
  HOST_PORT_NAMES,
  borderWordsIssues,
  runGate,
} from "../templates/_shared/extension-kind-gate.mjs";

const NO_WORD = { vendor: [], domain: [], reason: "this pack owns no word of its own" };
const OBJECT_SHAPE = "cinatra.borderWords must be an object { vendor: string[], domain: string[], reason?: string }";
const TOKEN = (list, word) =>
  `cinatra.borderWords.${list}: ${JSON.stringify(word)} is not one lower-case token (^[a-z0-9]{2,}$)`;

// [declaration, the exact problems the SDK validator reports for it]
const ACCEPTED = [
  [{ vendor: ["acme"], domain: ["ticket"] }],
  [{ vendor: ["acme"], domain: [] }], // one list may be empty beside a word in the other
  [{ vendor: [], domain: ["ticket"] }],
  [{ vendor: ["wp", "3m", "acme2"], domain: [] }], // two characters is enough; digits are allowed
  [NO_WORD], // the form the product accepts for an empty declaration: two empty lists and a reason
  [{ vendor: [], domain: [], reason: "  padded reason  " }], // only a blank reason is refused
];
const REFUSED = [
  // not an object
  [null, [OBJECT_SHAPE]],
  [["acme"], [OBJECT_SHAPE]],
  ["acme", [OBJECT_SHAPE]],
  [7, [OBJECT_SHAPE]],
  // both lists are required, and must be arrays
  [{ vendor: ["acme"] }, ["cinatra.borderWords.domain must be an array of words"]],
  [{ domain: ["ticket"] }, ["cinatra.borderWords.vendor must be an array of words"]],
  [{ vendor: "acme", domain: [] }, ["cinatra.borderWords.vendor must be an array of words"]],
  [{ vendor: [], domain: null, reason: "x" }, ["cinatra.borderWords.domain must be an array of words"]],
  // an empty declaration must say why, and only an empty declaration may
  [{ vendor: [], domain: [] }, ["cinatra.borderWords declares no word: say why in cinatra.borderWords.reason"]],
  [{ vendor: ["acme"], domain: [], reason: "x" }, ["cinatra.borderWords.reason is only for a pack that declares no word"]],
  [{ vendor: [], domain: [], reason: "" }, ["cinatra.borderWords.reason must be a non-empty string"]],
  [{ vendor: [], domain: [], reason: " " }, ["cinatra.borderWords.reason must be a non-empty string"]],
  [{ vendor: [], domain: [], reason: 5 }, ["cinatra.borderWords.reason must be a non-empty string"]],
  // no other key
  [{ vendor: ["acme"], domain: [], extra: 1 }, ['cinatra.borderWords has an unknown key "extra"']],
  // a word is one lower-case token of at least two letters or digits
  [{ vendor: ["Acme"], domain: [] }, [TOKEN("vendor", "Acme")]],
  [{ vendor: [], domain: ["TICKET"] }, [TOKEN("domain", "TICKET")]],
  [{ vendor: ["acme-crm"], domain: [] }, [TOKEN("vendor", "acme-crm")]],
  [{ vendor: ["acme_crm"], domain: [] }, [TOKEN("vendor", "acme_crm")]],
  [{ vendor: ["acme crm"], domain: [] }, [TOKEN("vendor", "acme crm")]],
  [{ vendor: ["a"], domain: [] }, [TOKEN("vendor", "a")]],
  [{ vendor: [""], domain: [] }, [TOKEN("vendor", "")]],
  [{ vendor: [7], domain: [] }, [TOKEN("vendor", 7)]],
  [{ vendor: [null], domain: [] }, [TOKEN("vendor", null)]],
  // not a kind word, not a host port name (lower-cased)
  [{ vendor: ["connector"], domain: [] }, ['cinatra.borderWords.vendor: "connector" is a kind word every extension shares']],
  [{ vendor: [], domain: ["agents"] }, ['cinatra.borderWords.domain: "agents" is a kind word every extension shares']],
  [{ vendor: ["cinatra"], domain: [] }, ['cinatra.borderWords.vendor: "cinatra" is a kind word every extension shares']],
  [{ vendor: [], domain: ["authsession"] }, ['cinatra.borderWords.domain: "authsession" is a host port name']],
  [{ vendor: ["db"], domain: [] }, ['cinatra.borderWords.vendor: "db" is a host port name']],
  // a word is neither repeated nor in both lists
  [{ vendor: ["acme", "acme"], domain: [] }, ['cinatra.borderWords.vendor: "acme" is repeated']],
  [{ vendor: ["acme"], domain: ["acme"] }, ['cinatra.borderWords: "acme" is in both vendor and domain']],
];

describe("borderWordsIssues mirrors the SDK validator", () => {
  it("pins the rule data it cannot read from the SDK", () => {
    expect(BORDER_WORD_PATTERN).toBe("^[a-z0-9]{2,}$");
    expect([...BORDER_WORD_RESERVED_WORDS]).toEqual([
      "agent", "agents", "artifact", "artifacts", "cinatra", "connector", "connectors",
      "extension", "extensions", "skill", "skills",
    ]);
    expect([...HOST_PORT_NAMES]).toEqual([
      "db", "settings", "secrets", "nango", "authSession", "mcp", "objects",
      "jobs", "notifications", "ui", "logger", "runtime", "capabilities", "telemetry",
    ]);
  });

  it.each(ACCEPTED)("accepts %j", (decl) => {
    expect(borderWordsIssues(decl)).toEqual([]);
  });

  it.each(REFUSED)("refuses %j with the SDK's own message", (decl, issues) => {
    expect(borderWordsIssues(decl)).toEqual(issues);
  });

  it("reports an absent key as one problem, as the SDK does (the gate never asks for it)", () => {
    expect(borderWordsIssues(undefined)).toEqual(["cinatra.borderWords is absent"]);
  });

  it("every refusal names the key", () => {
    for (const [decl] of REFUSED) {
      for (const issue of borderWordsIssues(decl)) expect(issue).toContain("cinatra.borderWords");
    }
  });
});

// ---------------------------------------------------------------------------
// The gate over a whole package, for the kinds whose name rule admits @example-org.
// ---------------------------------------------------------------------------
const GOOD_README = `# Example Extension

This extension does a useful, value-forward thing for the workspace. It is a
faithful fixture that satisfies the marketplace README contract so the validator
accepts it as a valid example for the test suite.

## Capabilities

- Does the first useful thing for the user
- Does a second useful thing as well
`;

const NAMES = {
  agent: "@example-org/example-agent",
  connector: "@example-org/example-connector",
  skill: "@example-org/example-skill",
};

let root;
let counter = 0;

/** A minimal package of `kind` whose cinatra block takes `extra`. */
function makePackage(kind, extra) {
  const dir = join(root, `${kind}-${counter++}`);
  mkdirSync(dir, { recursive: true });
  const cinatra = { apiVersion: "cinatra.ai/v1", kind, dependencies: [], ...extra };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: NAMES[kind], license: "Apache-2.0", cinatra }, null, 2));
  writeFileSync(join(dir, "README.md"), GOOD_README);
  return dir;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "cli4896-border-words-"));
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe.each(Object.keys(NAMES))("a %s package", (kind) => {
  it("without cinatra.borderWords still passes", () => {
    const { errors } = runGate(makePackage(kind, {}));
    expect(errors).toEqual([]);
  });

  it("with a valid declaration passes", () => {
    const { errors } = runGate(makePackage(kind, { borderWords: { vendor: ["acme"], domain: ["ticket"] } }));
    expect(errors).toEqual([]);
  });

  it("with the empty declaration the product accepts (two empty lists and a reason) passes", () => {
    const { errors } = runGate(makePackage(kind, { borderWords: NO_WORD }));
    expect(errors).toEqual([]);
  });

  it.each([
    ["an empty declaration without a reason", { vendor: [], domain: [] }],
    ["a reason beside a word", { vendor: ["acme"], domain: [], reason: "x" }],
    ["a word with a capital", { vendor: ["Acme"], domain: [] }],
    ["a word with a hyphen", { vendor: ["acme-crm"], domain: [] }],
    ["a word of one character", { vendor: ["a"], domain: [] }],
    ["a kind word", { vendor: ["connector"], domain: [] }],
    ["a host port name", { vendor: [], domain: ["authsession"] }],
    ["a repeated word", { vendor: ["acme", "acme"], domain: [] }],
    ["a word in both lists", { vendor: ["acme"], domain: ["acme"] }],
    ["a missing list", { vendor: ["acme"] }],
    ["an unknown key", { vendor: ["acme"], domain: [], extra: 1 }],
    ["a list that is not an array", { vendor: "acme", domain: [] }],
    ["a value that is not an object", ["acme"]],
    ["null", null],
  ])("with %s fails, naming the key", (_label, decl) => {
    const { errors } = runGate(makePackage(kind, { borderWords: decl }));
    expect(errors).toEqual(borderWordsIssues(decl));
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e).toContain("cinatra.borderWords");
  });
});

// ---------------------------------------------------------------------------
// The artifact kind: its cinatra block is a closed allowlist, so the key must be
// admitted there too. Run through the COPIED gate, the byte an author's CI runs.
// ---------------------------------------------------------------------------
describe("a scaffolded artifact package, through the copied gate", () => {
  let parent;
  let targetDir;
  let pkgPath;
  let pristinePkg;
  let runCopiedGate;

  beforeAll(async () => {
    parent = mkdtempSync(join(tmpdir(), "cli4896-artifact-"));
    const res = scaffold({ kind: "artifact", name: "blog-post", targetParent: parent });
    expect(res.written).toContain("extension-kind-gate.mjs");
    targetDir = res.targetDir;
    pkgPath = join(targetDir, "package.json");
    pristinePkg = readFileSync(pkgPath, "utf8");
    ({ runGate: runCopiedGate } = await import(pathToFileURL(join(targetDir, "extension-kind-gate.mjs")).href));
  });
  afterAll(() => {
    if (parent) rmSync(parent, { recursive: true, force: true });
  });

  function runWithCinatra(mutate) {
    const pkg = JSON.parse(pristinePkg);
    mutate(pkg.cinatra);
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    return runCopiedGate(targetDir);
  }

  it("without cinatra.borderWords passes", () => {
    const { kind, errors } = runWithCinatra(() => {});
    expect(kind).toBe("artifact");
    expect(errors).toEqual([]);
  });

  it("with a valid declaration passes (the key is admitted by the allowlist)", () => {
    const { errors } = runWithCinatra((c) => {
      c.borderWords = { vendor: [], domain: ["blog"] };
    });
    expect(errors).toEqual([]);
  });

  it("with the empty declaration the product accepts passes", () => {
    const { errors } = runWithCinatra((c) => {
      c.borderWords = NO_WORD;
    });
    expect(errors).toEqual([]);
  });

  it("with a refused shape fails, naming the key, and only for that reason", () => {
    const decl = { vendor: ["Acme"], domain: [] };
    const { errors } = runWithCinatra((c) => {
      c.borderWords = decl;
    });
    expect(errors).toEqual(borderWordsIssues(decl));
  });
});

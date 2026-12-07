// `cinatra create-extension` — end-to-end command behavior through the bin
// (cinatra#402 fold). Drives the published entry point (bin/cinatra.mjs) so the
// dispatch wiring (command-table descriptor → HANDLERS["create-extension"] →
// ./authoring/cli.mjs), the mode/rest reconstruction, the typed exit codes, and
// the --help footgun guard are all exercised exactly as a user would hit them.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, "..", "bin", "cinatra.mjs");

let workdir;
const created = [];

beforeEach(() => {
  workdir = mkdtempSync(path.join(tmpdir(), "cinatra-create-ext-cli-"));
  created.push(workdir);
});

afterAll(() => {
  for (const dir of created) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

function run(args, opts = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    cwd: workdir,
    timeout: 30_000,
    env: { ...process.env, CI: "1" },
    ...opts,
  });
}

describe("cinatra create-extension <kind> [name] --yes scaffolds on disk", () => {
  it.each(["agent", "connector", "artifact", "skill"])(
    "scaffolds a %s into the cwd and exits 0",
    (kind) => {
      const name = `cli-${kind === "skill" ? "tools" : "thing"}`;
      const res = run(["create-extension", kind, name, "--yes"]);
      expect(res.status, `stderr: ${res.stderr}`).toBe(0);
      const slug = kind === "skill" ? `${name}-skills` : `${name}-${kind}`;
      const dir = path.join(workdir, slug);
      expect(existsSync(dir), `scaffold dir ${slug} should exist`).toBe(true);
      const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
      expect(pkg.cinatra.kind).toBe(kind);
      // Restored dotfiles present (the publish trap).
      expect(existsSync(path.join(dir, ".gitignore"))).toBe(true);
      expect(existsSync(path.join(dir, ".npmrc"))).toBe(true);
      expect(res.stdout).toContain(`Scaffolded ${pkg.name} (kind: ${kind})`);
    },
  );
});

describe("cinatra create-extension argument routing (the kind token in `mode`)", () => {
  it("`create-extension agent foo` routes the kind + name to the scaffolder", () => {
    // `create-extension` is a command-only descriptor; argv[1] (`agent`) lands
    // in the dispatcher's `mode` slot and must be re-prepended to `rest`.
    const res = run(["create-extension", "agent", "routed-thing", "--yes"]);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    expect(existsSync(path.join(workdir, "routed-thing-agent"))).toBe(true);
  });

  it("`create-extension agent foo --assistant` ships the cinatra/config.json assistant declaration", () => {
    const res = run(["create-extension", "agent", "support-bot", "--assistant", "--yes"]);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const dir = path.join(workdir, "support-bot-agent");
    expect(existsSync(path.join(dir, "cinatra", "config.json")), "assistant flavor must ship cinatra/config.json").toBe(true);
    const cfg = JSON.parse(readFileSync(path.join(dir, "cinatra", "config.json"), "utf8"));
    expect(cfg.formatVersion).toBe(1);
    expect(cfg.assistant.abiVersion).toBe(1);
    expect(cfg.assistant.preferredTag).toBe("support-bot");
    expect(res.stdout).toContain("assistant flavor");
  });

  it("rejects --assistant for a non-agent kind with a typed usage error (exit 2), scaffolds nothing", () => {
    const res = run(["create-extension", "connector", "stripe", "--assistant", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/--assistant is only valid for kind "agent"/);
    expect(existsSync(path.join(workdir, "stripe-connector"))).toBe(false);
  });

  it("honors --scope for a connector (any-scope kind)", () => {
    const res = run(["create-extension", "connector", "stripe", "--scope", "acme", "--yes"]);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const pkg = JSON.parse(readFileSync(path.join(workdir, "stripe-connector", "package.json"), "utf8"));
    expect(pkg.name).toBe("@acme/stripe-connector");
  });
});

// cinatra#5561: an instance installs an agent and an artifact of any vendor
// scope, so the scaffold does not lock these kinds to `@cinatra-ai`, and the
// check it ships into the generated repo passes on what it generates. Each case
// runs the COPIED `extension-kind-gate.mjs` inside the generated repo, as that
// repo's own CI does. Fixtures use the made-up scope `@example-org`.
describe("cinatra create-extension in the author's own scope", () => {
  it.each([
    ["agent", "@example-org/notes-agent"],
    ["artifact", "@example-org/notes-artifact"],
  ])("scaffolds a %s under --scope example-org and its shipped check passes", (kind, want) => {
    const res = run(["create-extension", kind, "notes", "--scope", "example-org", "--yes"]);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const dir = path.join(workdir, `notes-${kind}`);
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    expect(pkg.name).toBe(want);
    expect(pkg.cinatra.kind).toBe(kind);

    const gate = spawnSync(process.execPath, ["extension-kind-gate.mjs", "--package-root", "."], {
      encoding: "utf8",
      cwd: dir,
      timeout: 30_000,
    });
    expect(gate.status, `stdout: ${gate.stdout}\nstderr: ${gate.stderr}`).toBe(0);
  });

  it("refuses a scope that is not a lowercase npm scope and scaffolds nothing", () => {
    const res = run(["create-extension", "artifact", "notes", "--scope", "Example_Org", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/must be a lowercase npm scope/);
    expect(readdirSync(workdir)).toEqual([]);
  });

  async function copiedGate() {
    const res = run(["create-extension", "artifact", "notes", "--yes"]);
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const file = path.join(workdir, "notes-artifact", "extension-kind-gate.mjs");
    expect(existsSync(file)).toBe(true);
    return import(pathToFileURL(file).href);
  }
  const nameErrors = (gate, name) =>
    gate
      .validateArtifactPackageShape({ name, cinatra: { kind: "artifact" } })
      .filter((e) => e.startsWith("package name"));

  it("the shipped check accepts an artifact of any vendor scope, singular or plural ending", async () => {
    const gate = await copiedGate();
    for (const name of ["@example-org/notes-artifact", "@example-org/notes-artifacts", "@cinatra-ai/notes-artifact"]) {
      expect(nameErrors(gate, name), name).toEqual([]);
    }
  });

  it("the shipped check refuses an artifact name that is not a well-formed scoped name", async () => {
    const gate = await copiedGate();
    for (const name of ["notes-artifact", "@Example-Org/notes-artifact", "@example-org/a/b-artifact", "@example-org/-artifact"]) {
      expect(nameErrors(gate, name), name).toEqual([
        `package name "${name}" does not match the kind-at-end convention @<vendor>/<slug>-artifact or @<vendor>/<slug>-artifacts`,
      ]);
    }
  });
});

describe("cinatra create-extension typed exit codes", () => {
  it("exits 2 on an unknown kind (usage error), not 1", () => {
    const res = run(["create-extension", "bogus", "x", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/kind must be one of/i);
    // No directory was created.
    expect(readdirSync(workdir)).toEqual([]);
  });

  it("rejects the retired `workflow` kind with a clear usage error and scaffolds nothing", () => {
    // The workflow extension kind is retired: it is no longer a create-extension
    // target, so `workflow` is now an unknown kind and must be rejected exactly
    // like any other bad kind — exit 2, a clear message, and no scaffold on disk.
    const res = run(["create-extension", "workflow", "x", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/kind must be one of/i);
    // The allowed-kinds list surfaced in the error must NOT re-admit workflow.
    expect(res.stderr).toMatch(/agent, connector, artifact, skill/);
    expect(res.stderr).not.toMatch(/one of:[^(]*workflow/);
    expect(readdirSync(workdir)).toEqual([]);
  });

  it("exits 2 on a missing name in non-interactive mode", () => {
    const res = run(["create-extension", "agent", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/name is required/i);
  });

  it("exits 2 on an unknown option", () => {
    const res = run(["create-extension", "agent", "x", "--nope", "--yes"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/Unknown option/i);
  });
});

describe("cinatra create-extension --help (footgun guard)", () => {
  it("prints usage, exits 0, and scaffolds NOTHING", () => {
    const res = run(["create-extension", "--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("cinatra create-extension");
    expect(res.stdout).toMatch(/Usage:/i);
    // The central help guard short-circuits before the handler — no scaffold.
    expect(readdirSync(workdir)).toEqual([]);
  });

  it("enumerates the kinds and at least one option (the docs promise this)", () => {
    // README + AUTHORING.md tell users to run `--help` for the kinds and
    // options; this asserts that promise holds (the COMMAND_HELP_DETAILS block).
    const res = run(["create-extension", "--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Kinds:");
    for (const kind of ["agent", "connector", "artifact", "skill"]) {
      expect(res.stdout, `--help should list the "${kind}" kind`).toContain(kind);
    }
    // The retired `workflow` kind must NOT appear in the kinds surface.
    expect(res.stdout, "--help must not list the retired workflow kind").not.toContain("workflow");
    expect(res.stdout).toContain("--scope");
  });

  it("`-h` is also honored with no side effect", () => {
    const res = run(["create-extension", "-h"]);
    expect(res.status).toBe(0);
    expect(readdirSync(workdir)).toEqual([]);
  });
});

describe("cinatra create-extension is advertised in the help surface", () => {
  it("appears in the global `cinatra --help` banner", () => {
    const res = run(["--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("cinatra create-extension");
  });
});

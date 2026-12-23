// Fetches Cinatra's shared extension check at the commit a caller workflow pins,
// and runs it over a package as the reusable workflow does. The files to check
// out and the parser's version are read from the pinned workflow itself, so this
// follows the pin and lists nothing of its own. Needs git, npm and the network.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CALL = /^\s*uses:\s*([\w.-]+\/[\w.-]+)\/(\.github\/workflows\/[\w.-]+)@([0-9a-f]{40})\b/m;

/** `{ repository, workflow, commit, ref, enforce }` of a caller workflow's text. */
export function readCaller(text) {
  const [, repository, workflow, commit] = text.match(CALL) ?? [];
  return {
    repository,
    workflow,
    commit,
    ref: text.match(/^\s*ref:\s*(\S+)\s*$/m)?.[1],
    enforce: text.match(/^\s*enforce:\s*(\S+)\s*$/m)?.[1],
  };
}

/** Check the shared check out into `dir` (an empty directory). */
export function fetchSharedCheck({ repository, workflow, commit }, dir) {
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  git("init", "-q");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  git("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", commit);
  const text = git("show", `${commit}:${workflow}`);
  const block = text.match(/^( *)sparse-checkout: \|\n((?:\1 +\S.*\n)+)/m);
  const parser = text.match(/\btypescript@\d+\.\d+\.\d+\b/);
  if (!block || !parser) throw new Error(`${workflow} at ${commit} names no files or no parser version`);
  git("sparse-checkout", "set", "--no-cone", ...block[2].trim().split(/\s+/));
  git("checkout", "-q", commit);
  execFileSync(
    "npm",
    [
      "install", "--prefix", join(dir, "scripts", "extensions"), "--no-save", "--no-package-lock",
      "--ignore-scripts", "--no-audit", "--no-fund", parser[0],
    ],
    { encoding: "utf8", stdio: "pipe" },
  );
}

const VERDICT = "scripts/audit/_lib/skill-packaging-verdict.mjs";
const ALLOWLIST = "config/skill-fixture-allowlist.json";

/**
 * Core's packaging verdict at the commit checked out in `checkDir`: the module
 * and the policy file core's install gate reads. The shared check does not run
 * this verdict, so its two files are added to the checkout here.
 */
export async function fetchPackagingVerdict(checkDir) {
  execFileSync("git", ["-C", checkDir, "sparse-checkout", "add", `/${VERDICT}`, `/${ALLOWLIST}`], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const verdict = await import(pathToFileURL(join(checkDir, VERDICT)).href);
  const policy = JSON.parse(readFileSync(join(checkDir, ALLOWLIST), "utf8"));
  return { verdict, policy };
}

/** The verdict on a package that is not a skill, as the install gate asks for it. */
export function nonSkillPackageViolations({ verdict, policy }, { packageName, kind, files }) {
  return verdict.validateNonSkillExtensionPackage({
    packageName,
    kind,
    skillMdPaths: files.filter((f) => f.split("/").pop() === verdict.SKILL_ROUTER_FILENAME),
    allowlist: verdict.resolveFixtureAllowlist(policy, "__extension-repo__"),
  });
}

/** Run the shared check in `checkDir` over `packageDir`: `{ status, output }`. */
export function runSharedCheck(checkDir, packageDir) {
  const res = spawnSync(
    process.execPath,
    [join(checkDir, "scripts", "extensions", "conformance-gate.mjs"), "--package", packageDir, "--sdk-root", checkDir],
    { encoding: "utf8" },
  );
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

// `cinatra extensions submit <tarball.tgz>` — submit a built extension
// tarball to the Cinatra Marketplace for review.
//
// Flow:
//   1. Read the tarball bytes from disk.
//   2. Extract `package.json` via pacote to derive `name` + `version`.
//      `name` MUST be of the form `@<namespace>/<extension-stem>`.
//   3. Compute sha256(bytes) + size; base64-encode.
//   4. Call `cinatra/extension-submit-for-review` over MCP. The marketplace
//      verifies digest + size, stages the tarball into the hidden scope,
//      and records a `pending` submission.
//
// Credential (cinatra#6600): a marketplace token in the shell environment
// (`CINATRA_MARKETPLACE_VENDOR_TOKEN`, then `MARKETPLACE_INSTANCE_TOKEN`) takes
// precedence and submits directly. Without one, `--app-url <instance>` or
// `--profile <name>` submits THROUGH that instance
// (`POST /api/cli/extensions/submit`): the instance sends the submission with
// its own marketplace login (an env token on the instance, else the stored
// login of an attached instance). The login never leaves the instance.
//
// Vendor surface intentionally minimal: no flags for `--namespace` etc. The
// tarball's own `package.json` is the source of truth — that matches the
// invariant we want to enforce at promotion time (reviewed bytes == installed
// bytes from the same package.json).

import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { createHash } from "node:crypto";

import pacote from "pacote";

import { callMarketplaceTool } from "./marketplace-mcp.mjs";
import {
  assertDependencyOrdering,
  DEFAULT_REGISTRY_URL,
} from "./extensions-dependency-gate.mjs";

const USAGE =
  "Usage: cinatra extensions submit <tarball.tgz> [--description \"<short text>\"] " +
  "[--app-url <url>|--profile <name>] [--skip-dependency-check]";

/** The instance route that submits with the instance's own marketplace login. */
export const INSTANCE_SUBMIT_PATH = "/api/cli/extensions/submit";

const VALUE_FLAGS = ["--description", "--app-url", "--profile"];

/**
 * Parse the args AFTER `cinatra extensions submit`. A value flag takes the next
 * arg (or `--flag=value`), so its value is never read as the tarball path.
 *
 * @param {string[]} args
 * @returns {{ tarballPathArg: string|undefined, description: string|undefined,
 *   appUrl: string|undefined, profile: string|undefined }}
 */
export function parseSubmitArgs(args) {
  const values = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const flag = VALUE_FLAGS.find((f) => a === f || a.startsWith(`${f}=`));
    if (flag) {
      const v = a === flag ? args[++i] : a.slice(flag.length + 1);
      // An empty `--description ""` stays allowed: it is omitted, as before.
      const emptyAllowed = flag === "--description" && v === "";
      if (v === undefined || (v === "" && !emptyAllowed) || (a === flag && v.startsWith("--"))) {
        throw new Error(`Missing value for ${flag}.\n${USAGE}`);
      }
      values[flag] = v;
      continue;
    }
    if (!a.startsWith("--")) positional.push(a);
  }
  return {
    tarballPathArg: positional[0],
    description: values["--description"],
    appUrl: values["--app-url"],
    profile: values["--profile"],
  };
}

/**
 * What the progress message names for the instance: the origin of `--app-url`
 * only, never its user info, path or query (they may carry a secret), or the
 * profile name.
 */
export function describeSubmitTarget({ appUrl, profile }) {
  if (appUrl) {
    try {
      const origin = new URL(appUrl).origin;
      return origin && origin !== "null" ? `the instance ${origin}` : "the instance of --app-url";
    } catch {
      return "the instance of --app-url";
    }
  }
  return `the instance of profile ${profile}`;
}

/** The marketplace token in the shell environment, or undefined (blank = unset). */
function shellMarketplaceToken() {
  for (const key of ["CINATRA_MARKETPLACE_VENDOR_TOKEN", "MARKETPLACE_INSTANCE_TOKEN"]) {
    const v = process.env[key]?.trim();
    if (v) return v;
  }
  return undefined;
}

/**
 * Submit through the instance: it sends the submission to the marketplace with
 * its own marketplace login. Lazy import so the direct path never loads the
 * OAuth client.
 */
async function submitThroughInstance(submission, { appUrl, profile }) {
  const { cliApiPostJson } = await import("./login.mjs");
  return await cliApiPostJson(INSTANCE_SUBMIT_PATH, submission, { appUrl, profile });
}

/**
 * @param {string[]} args  the args AFTER `cinatra extensions submit`
 */
export async function runExtensionsSubmit(args) {
  const { tarballPathArg, description, appUrl, profile } = parseSubmitArgs(args);
  if (!tarballPathArg) {
    throw new Error(USAGE);
  }
  const tarballPath = resolvePath(process.cwd(), tarballPathArg);

  // Decide the road before any work: a shell token wins (direct submit); else a
  // selected instance submits with its stored login; else nothing can submit.
  const shellToken = shellMarketplaceToken();
  const throughInstance = !shellToken && Boolean(appUrl || profile);
  if (!shellToken && !throughInstance) {
    throw new Error(
      "No marketplace token set. Pass --app-url <instance> or --profile <name> to submit through " +
        "an attached instance with its stored marketplace login, or export " +
        "CINATRA_MARKETPLACE_VENDOR_TOKEN (CI vendor token) or MARKETPLACE_INSTANCE_TOKEN (local).",
    );
  }
  if (shellToken && (appUrl || profile)) {
    process.stderr.write(
      "A marketplace token is set in the shell environment; it takes precedence, so the " +
        "submission goes directly to the marketplace, not through the instance.\n",
    );
  }

  // Read tarball bytes from disk (the marketplace caps at 50 MiB — let the
  // server reject oversize rather than duplicating the constant here).
  let tarballBytes;
  try {
    tarballBytes = await readFile(tarballPath);
  } catch (err) {
    throw new Error(`Could not read tarball at ${tarballPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  // pacote.manifest('file:<path>') reads the package.json out of the .tgz
  // without unpacking the whole tarball. The vendor doesn't need to pass the
  // name/version flags — the tarball is the source of truth.
  let manifest;
  try {
    manifest = await pacote.manifest(`file:${tarballPath}`);
  } catch (err) {
    throw new Error(`Could not parse the tarball's package.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof manifest.name !== "string" || !manifest.name.startsWith("@")) {
    throw new Error(
      `Tarball package name "${manifest.name}" is not scoped — extensions submitted to the marketplace MUST be scoped (@namespace/name).`,
    );
  }
  const [namespace, extensionName] = (() => {
    const idx = manifest.name.indexOf("/");
    if (idx < 0) {
      throw new Error(`Tarball package name "${manifest.name}" is missing the /<extension> suffix.`);
    }
    return [manifest.name.slice(0, idx), manifest.name.slice(idx + 1)];
  })();
  const version = String(manifest.version ?? "");
  if (!version) {
    throw new Error("Tarball package.json is missing a `version` field.");
  }

  // Dependency-ordering preflight: every @cinatra-ai/* EXTENSION EDGE this package
  // declares in its canonical `cinatra.dependencies` MUST already be published on
  // the registry (these extension packages live ONLY there). Host-internal SDK/app
  // peers (sdk-extensions, sdk-ui, mcp-client, …) are NOT edges — they are
  // host-provided under model-B and intentionally never on the registry, so the
  // gate skips them. Fail BEFORE submit if a real edge is missing — submitting
  // would produce a public repo that can't install a sibling extension it needs.
  // The marketplace re-validates at approval; this is the fast local preflight. A
  // zero-dep / host-internal-only package passes trivially (no probes).
  const skipDependencyCheck = args.includes("--skip-dependency-check");
  if (skipDependencyCheck) {
    process.stderr.write(
      "⚠ --skip-dependency-check: bypassing the @cinatra-ai/* dependency-ordering gate. " +
        "Only safe if you have independently confirmed the closure is published.\n",
    );
  } else {
    const registryUrl = (process.env.CINATRA_REGISTRY_URL || DEFAULT_REGISTRY_URL).trim();
    // A read-scope registry token (distinct from the marketplace submit token);
    // not required once the registry's public-read flip is live.
    const registryToken = process.env.CINATRA_REGISTRY_TOKEN;
    const report = await assertDependencyOrdering({ manifest, registryUrl, token: registryToken });
    if (report.deps.length > 0) {
      process.stderr.write(
        `Dependency-ordering gate OK — ${report.satisfied.length}/${report.deps.length} @cinatra-ai/* dependency(ies) present on ${registryUrl}.\n`,
      );
    }
  }

  // Digest the raw bytes (the marketplace recomputes + verifies).
  const artifactDigestSha256 = createHash("sha256").update(tarballBytes).digest("hex");
  const artifactSizeBytes = tarballBytes.byteLength;
  const tarballBase64 = tarballBytes.toString("base64");

  process.stderr.write(
    `Submitting ${manifest.name}@${version} (${artifactSizeBytes.toLocaleString()} bytes) to the Cinatra Marketplace` +
      (throughInstance ? ` through ${describeSubmitTarget({ appUrl, profile })}` : "") +
      "…\n",
  );

  const submission = {
    namespace,
    extension_name: extensionName,
    version,
    artifact_digest_sha256: artifactDigestSha256,
    artifact_size_bytes: artifactSizeBytes,
    tarball_base64: tarballBase64,
    ...(description ? { description } : {}),
  };
  const result = throughInstance
    ? await submitThroughInstance(submission, { appUrl, profile })
    : await callMarketplaceTool("extension_submit_for_review", submission, { token: shellToken });

  process.stdout.write(
    `submission_id: ${result.submission_id}\n` +
      `target:        ${result.target_final_identity}\n` +
      `status:        ${result.status}\n` +
      (result.idempotent_replay ? "(idempotent replay — same digest was already pending)\n" : ""),
  );
}

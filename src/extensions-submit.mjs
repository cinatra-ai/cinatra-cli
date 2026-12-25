// `cinatra extensions submit <tarball.tgz>` — submit a built extension
// tarball to the Cinatra Marketplace for review.
//
// Flow:
//   1. Read the tarball bytes from disk.
//   2. Extract `package.json` via pacote to derive `name` + `version`.
//      `name` MUST be of the form `@<namespace>/<extension-stem>`.
//   3. List the extensions it needs as exact versions.
//   4. Compute sha256(bytes) + size; base64-encode.
//   5. Call `cinatra/extension-submit-for-review` over MCP. The marketplace
//      verifies digest + size and the needed versions, stages the tarball into
//      the hidden scope, and records a `pending` submission.
//
// Vendor surface intentionally minimal: no flags for `--namespace` etc. The
// tarball's own `package.json` is the source of truth — that matches the
// invariant we want to enforce at promotion time (reviewed bytes == installed
// bytes from the same package.json).

import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { createHash } from "node:crypto";

import pacote from "pacote";
import semver from "semver";

import { callMarketplaceTool } from "./marketplace-mcp.mjs";

const PAGE_SIZE = 100;

// Everything in a tarball is text of its author. A name or a version is printed
// only when it is made of these characters, so that it cannot move the cursor or
// forge a line in the terminal.
const SCOPED_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;
const VERSION_TEXT = /^[\w.+-]+$/;

const isScopedName = (value) => typeof value === "string" && SCOPED_NAME.test(value);

/** A foreign message, which can repeat text of the tarball, with its control characters spelled out. */
function printable(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The needed extensions of a manifest as [name, constraint] pairs, as the
 * marketplace reads them: the required runtime and install-time entries of
 * `cinatra.dependencies`, or else every entry of the older
 * `cinatra.agentDependencies`. A name that is not valid is refused by its place.
 */
function neededExtensions(manifest) {
  const cinatra = manifest?.cinatra ?? {};
  const older = cinatra.dependencies === undefined;
  const entries = older
    ? Object.entries(cinatra.agentDependencies ?? {}).map(([name, range]) => [name, { kind: "semver-range", range }])
    : (Array.isArray(cinatra.dependencies) ? cinatra.dependencies : []).map((e) =>
        e?.requirement === "required" && ["runtime", "install-time"].includes(e.edgeType) ? [e.packageName, e.versionConstraint] : null,
      );
  entries.forEach((entry, index) => {
    if (entry && !isScopedName(entry[0])) {
      throw new Error(
        `This extension cannot be submitted: entry ${index + 1} of cinatra.${older ? "agentDependencies" : "dependencies"} ` +
          'in its package.json has no valid package name such as "@namespace/name".',
      );
    }
  });
  return entries.filter(Boolean);
}

/**
 * The needed extensions as exact versions, `@scope/name@1.2.3`. An exact version
 * is taken as it stands. For a range the marketplace is asked which versions
 * there are: a published one that fits comes first, because the submission can
 * then be approved at once; else one of this vendor that waits for approval.
 *
 * @param {object} manifest  the tarball's package.json
 * @param {(ability: string, args: object) => Promise<any>} [ask]
 * @returns {Promise<string[]>}
 */
export async function readNeededVersions(manifest, ask = callMarketplaceTool) {
  const needed = [];
  let own;
  for (const [name, constraint] of neededExtensions(manifest)) {
    const wanted = constraint?.kind === "exact" ? constraint.version : constraint?.range;
    if (isExactVersion(wanted)) {
      needed.push(`${name}@${wanted}`);
      continue;
    }
    if (wanted !== "*" && !/^\^\d+\.\d+\.\d+$/.test(wanted ?? "")) {
      throw new Error(
        `This extension cannot be submitted: the version of the needed extension "${name}" must be an exact one ` +
          `such as "1.2.3", or a range such as "^1.2.3" or "*".`,
      );
    }
    own ??= await readOwnSubmissions(ask);
    const { latest_version: latest } = await ask("extension_get", { package_name: name });
    const versions = (...states) =>
      own.filter((s) => `${s.namespace}/${s.extension_name}` === name && states.includes(s.status)).map((s) => s.version);
    const published = versions("promoted");
    // A vendor also gets an approved version here that is not published yet.
    if (latest && !versions("approved").includes(latest)) published.push(latest);
    const version = semver.maxSatisfying(published, wanted) ?? semver.maxSatisfying(versions("pending", "approved"), wanted);
    if (!version) {
      throw new Error(
        `This extension cannot be submitted: for the needed extension "${name}" no version was found that fits "${wanted}" ` +
          `and is published or waits for approval${published.length > 0 ? ` (published: ${published.join(", ")})` : ""}. ` +
          "Submit the needed extensions first. If another vendor submitted it, name the exact version.",
      );
    }
    needed.push(`${name}@${version}`);
  }
  return needed;
}

/** An exact version in its plain spelling; build data such as `1.2.3+build.7` belongs to it. */
function isExactVersion(value) {
  const parsed = semver.parse(value);
  if (parsed === null) return false;
  const build = parsed.build.length > 0 ? `+${parsed.build.join(".")}` : "";
  return `${parsed.version}${build}` === value;
}

async function readOwnSubmissions(ask) {
  const all = [];
  for (;;) {
    const { submissions } = await ask("extension_submission_list_self", { limit: PAGE_SIZE, offset: all.length });
    all.push(...submissions);
    if (submissions.length < PAGE_SIZE) return all;
  }
}

/**
 * @param {string[]} args  the args AFTER `cinatra extensions submit`
 */
export async function runExtensionsSubmit(args) {
  const positional = args.filter((a) => !a.startsWith("--"));
  const tarballPathArg = positional[0];
  if (!tarballPathArg) {
    throw new Error(
      "Usage: cinatra extensions submit <tarball.tgz> [--description \"<short text>\"]",
    );
  }
  const tarballPath = resolvePath(process.cwd(), tarballPathArg);

  const descriptionFlagIndex = args.indexOf("--description");
  const description =
    descriptionFlagIndex >= 0 && descriptionFlagIndex + 1 < args.length
      ? args[descriptionFlagIndex + 1]
      : undefined;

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
    throw new Error(`Could not parse the tarball's package.json: ${printable(err)}`);
  }
  if (!isScopedName(manifest.name)) {
    throw new Error("The package name in the tarball's package.json is not a valid scoped name such as \"@namespace/name\".");
  }
  const [namespace, extensionName] = manifest.name.split("/");
  const { version } = manifest;
  if (typeof version !== "string" || !VERSION_TEXT.test(version)) {
    throw new Error("The version in the tarball's package.json is not a valid version such as \"1.2.3\".");
  }

  // The marketplace checks the needed extensions: each one must be published or
  // waiting for approval, and its refusal names every one that is neither. It
  // wants them as exact versions beside the tarball.
  if (args.includes("--skip-dependency-check")) {
    process.stderr.write("--skip-dependency-check has no effect: the marketplace checks the needed extensions.\n");
  }
  const deps = await readNeededVersions(manifest);
  if (deps.length > 0) {
    process.stderr.write(`Needed extensions: ${deps.join(", ")}\n`);
  }

  // Digest the raw bytes (the marketplace recomputes + verifies).
  const artifactDigestSha256 = createHash("sha256").update(tarballBytes).digest("hex");
  const artifactSizeBytes = tarballBytes.byteLength;
  const tarballBase64 = tarballBytes.toString("base64");

  process.stderr.write(
    `Submitting ${manifest.name}@${version} (${artifactSizeBytes.toLocaleString()} bytes) to the Cinatra Marketplace…\n`,
  );

  const result = await callMarketplaceTool("extension_submit_for_review", {
    namespace,
    extension_name: extensionName,
    version,
    artifact_digest_sha256: artifactDigestSha256,
    artifact_size_bytes: artifactSizeBytes,
    tarball_base64: tarballBase64,
    ...(description ? { description } : {}),
    ...(deps.length > 0 ? { deps } : {}),
  }).catch((err) => {
    throw new Error(printable(err));
  });

  process.stdout.write(
    `submission_id: ${result.submission_id}\n` +
      `target:        ${result.target_final_identity}\n` +
      `status:        ${result.status}\n` +
      (result.idempotent_replay ? "(idempotent replay — same digest was already pending)\n" : ""),
  );
}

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
import semver from "semver";

import { callMarketplaceTool, MarketplaceTokenError } from "./marketplace-mcp.mjs";

const PAGE_SIZE = 100;
const SCOPED_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;
/** The longest range the marketplace reads, in bytes. */
const MAX_RANGE_BYTES = 1024;

/** An exact version in its plain spelling; build data such as `1.2.3+build.7` belongs to it. */
function isExactVersion(value) {
  const parsed = semver.parse(value);
  if (parsed === null) return false;
  const build = parsed.build.length > 0 ? `+${parsed.build.join(".")}` : "";
  return `${parsed.version}${build}` === value;
}

/** A version range that the marketplace accepts: what `semver` reads with pre-releases included, as the application does. */
function isAcceptedRange(value) {
  return typeof value === "string" && value !== "" && Buffer.byteLength(value) <= MAX_RANGE_BYTES && semver.validRange(value, { includePrerelease: true }) !== null;
}

/** The marketplace's answer to a submission, with control characters spelled out: it can repeat text of the tarball. */
function printable(text) {
  return String(text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The needed extensions of a manifest as [name, version or range, kind] entries, as the
 * marketplace reads them: the required runtime and install-time entries of
 * `cinatra.dependencies`, or else every entry of the older
 * `cinatra.agentDependencies`. A name that is not valid is refused by its place.
 */
function neededExtensions(manifest) {
  const { dependencies, agentDependencies } = manifest?.cinatra ?? {};
  const entries =
    dependencies === undefined
      ? Object.entries(agentDependencies ?? {})
      : (Array.isArray(dependencies) ? dependencies : []).map((e) => {
          if (e?.requirement !== "required" || !["runtime", "install-time"].includes(e.edgeType)) return null;
          const constraint = e.versionConstraint;
          const kind = constraint?.kind;
          const wanted = kind === "exact" ? constraint.version : kind === "semver-range" ? constraint.range : undefined;
          return [e.packageName, wanted, kind];
        });
  entries.forEach((entry, index) => {
    if (entry && !(typeof entry[0] === "string" && SCOPED_NAME.test(entry[0]))) {
      throw new Error(`This extension cannot be submitted: needed extension number ${index + 1} in its package.json has no valid name.`);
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
 * Nothing the marketplace answers here is shown as it stands: names and versions
 * only after a check of their form, and of an error only its code.
 *
 * @param {object} manifest  the tarball's package.json
 * @param {(ability: string, args: object) => Promise<any>} [ask]
 * @returns {Promise<string[]>}
 */
export async function readNeededVersions(manifest, ask = callMarketplaceTool) {
  const needed = [];
  let own;
  for (const [name, wanted, kind] of neededExtensions(manifest)) {
    if (isExactVersion(wanted)) {
      needed.push(`${name}@${wanted}`);
      continue;
    }
    if (kind === "exact" || !isAcceptedRange(wanted)) {
      throw new Error(
        `This extension cannot be submitted: the version of the needed extension "${name}" must be an exact one ` +
          `such as "1.2.3", or a version range such as "^1.2.3", "1.x" or ">=1.2.0 <2.0.0".`,
      );
    }
    let latest;
    try {
      own ??= await readOwnSubmissions(ask);
      latest = (await ask("extension_get", { package_name: name }))?.latest_version;
    } catch (err) {
      if (err instanceof MarketplaceTokenError) throw err;
      const code = typeof err?.code === "string" && /^[A-Za-z0-9._]{1,64}$/.test(err.code) ? ` (${err.code})` : "";
      throw new Error(`The needed extension "${name}" could not be looked up on the marketplace${code}. Try again, or name its exact version.`);
    }
    const versions = (...states) =>
      own.filter((s) => `${s?.namespace}/${s?.extension_name}` === name && states.includes(s.status)).map((s) => s.version);
    const highest = (list) => semver.maxSatisfying(list.filter(isExactVersion), wanted);
    // A vendor also gets an approved version as the latest that is not published yet.
    const published = versions("approved").includes(latest) ? versions("promoted") : [...versions("promoted"), latest];
    const version = highest(published) ?? highest(versions("pending", "approved"));
    if (!version) {
      throw new Error(
        `This extension cannot be submitted: for the needed extension "${name}" no version was found that fits "${printable(wanted)}" ` +
          "and is published or waits for approval. Submit the needed extensions first. " +
          "If another vendor submitted it, name the exact version.",
      );
    }
    needed.push(`${name}@${version}`);
  }
  return needed;
}

async function readOwnSubmissions(ask) {
  const all = [];
  for (;;) {
    const page = (await ask("extension_submission_list_self", { limit: PAGE_SIZE, offset: all.length }))?.submissions;
    if (!Array.isArray(page)) throw new Error("not a list of submissions");
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

const USAGE =
  "Usage: cinatra extensions submit <tarball.tgz> [--description \"<short text>\"] " +
  "[--app-url <url>|--profile <name>]";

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

/** Through an instance the CLI holds no marketplace login, so it cannot look up which versions there are. */
async function refuseLookup() {
  throw new MarketplaceTokenError(
    "Submitting through an instance cannot look up the versions of needed extensions: name an exact version " +
      "of each one in package.json, or export a marketplace token to submit directly.",
  );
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

  // The marketplace checks the needed extensions: each one must be published or
  // waiting for approval, and its refusal names every one that is neither. It
  // wants them as exact versions beside the tarball.
  // A lookup calls the marketplace from here, so it needs a token in the shell.
  const deps = await readNeededVersions(
    manifest,
    throughInstance ? refuseLookup : (ability, args) => callMarketplaceTool(ability, args, { token: shellToken }),
  );
  if (deps.length > 0) {
    process.stderr.write(`Needed extensions: ${deps.join(", ")}\n`);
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
    ...(deps.length > 0 ? { deps } : {}),
  };
  const result = await (throughInstance
    ? submitThroughInstance(submission, { appUrl, profile })
    : callMarketplaceTool("extension_submit_for_review", submission, { token: shellToken })
  ).catch((err) => {
    throw new Error(printable(err instanceof Error ? err.message : err));
  });

  // Notices refuse nothing; an older marketplace sends none.
  const notices = (Array.isArray(result.notices) ? result.notices : []).filter((n) => typeof n?.message === "string");

  process.stdout.write(
    `submission_id: ${printable(result.submission_id)}\n` +
      `target:        ${printable(result.target_final_identity)}\n` +
      `status:        ${printable(result.status)}\n` +
      (result.idempotent_replay ? "(idempotent replay — same digest was already pending)\n" : "") +
      notices.map((n) => `notice:        ${printable(n.message)}\n`).join(""),
  );
}

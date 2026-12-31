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
//   6. Print the version, the status, the date and the link; never the reason
//      of a rejection, which stands on the marketplace.
//
// Exit code: 0 the submission was received; 3 the answer states that the
// marketplace rejected it; 4 nothing arrived there; 1 everything else, also a
// refusal that states no status.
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

import { callMarketplaceTool, MarketplaceTokenError, resolveMarketplaceBaseUrl } from "./marketplace-mcp.mjs";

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

const EXIT_NOT_ACCEPTED = 3;
const EXIT_NOT_SUBMITTED = 4;

/** The marketplace's states of a submission, in the words a vendor reads. */
const STATUS_WORDS = {
  submitted: "Submitted",
  rejected: "Rejected",
  changes_needed: "Changes needed",
  pending_review: "Pending review",
  declined: "Declined",
  draft: "Draft",
  online: "Online",
};

const statusWord = (state) => (typeof state === "string" && Object.hasOwn(STATUS_WORDS, state) ? STATUS_WORDS[state] : null);

/** A date, or a time with or without a zone. */
const DATE_OR_TIME = /^(\d{4}-\d{2}-\d{2})(?:[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

/**
 * The UTC day of a date or time of the marketplace as `YYYY-MM-DD`, or null when
 * it is none. A time without a zone is UTC.
 */
function dayOf(since) {
  const parts = typeof since === "string" ? DATE_OR_TIME.exec(since) : null;
  if (!parts) return null;
  const [, day, time = "00:00", zone = "Z"] = parts;
  // The parser moves a day that does not exist to another one.
  const written = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(written.getTime()) || !written.toISOString().startsWith(day)) return null;
  const moment = new Date(`${day}T${time}${zone.replace(/^([+-]\d{2}):?/, "$1:")}`).toISOString();
  // An offset can move the first or last day of the years out of the four digits.
  return /^\d{4}-/.test(moment) ? moment.slice(0, 10) : null;
}

/** The link, only when it is an https address on the configured marketplace. */
function marketplaceLink(url) {
  if (typeof url !== "string" || /[\s\p{Cc}\p{Cf}]/u.test(url)) return null;
  try {
    const link = new URL(url);
    const home = new URL(resolveMarketplaceBaseUrl());
    return link.protocol === "https:" && link.host === home.host && !link.username && !link.password ? link.href : null;
  } catch {
    return null;
  }
}

/** Where an answer lists a submission, each field read for itself: what is missing or bad is null. */
function readListing({ state, since, url } = {}) {
  return { status: statusWord(state), date: dayOf(since), link: marketplaceLink(url) };
}

/** A failed connection that no server answered, or that it answered with a fault of its own. */
function isUnreachable(err) {
  if (!err?.beforeCall) return false;
  if (typeof err.status === "number") return err.status >= 500;
  return err.code === "REQUEST_TIMEOUT" || /fetch failed|timed out/i.test(String(err.message));
}

/**
 * Print the outcome of a submission: as text, one line per fact that there is,
 * or with `--json` as one object that always has the same fields.
 */
function printOutcome(json, outcome) {
  const { message, submissionId, target, version, status, date, link, idempotentReplay, notices } = {
    message: null, submissionId: null, target: null, status: null, date: null, link: null, idempotentReplay: false, notices: [],
    ...outcome,
  };
  if (json) {
    process.stdout.write(
      `${JSON.stringify({ submission_id: submissionId, target, version, status, date, link, message, idempotent_replay: idempotentReplay, notices })}\n`,
    );
    return;
  }
  const inWords =
    date && new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const line = (label, value) => (value === null ? "" : `${`${label}:`.padEnd(15)}${value}\n`);
  process.stdout.write(
    (message ? `${message}\n` : "") +
      line("submission_id", submissionId) +
      line("target", target) +
      line("version", version) +
      line("status", status) +
      line("date", inWords) +
      line("link", link) +
      (idempotentReplay ? "(idempotent replay — same digest was already pending)\n" : "") +
      notices.map((n) => line("notice", n)).join(""),
  );
}

/** Nothing arrived at the marketplace: its page for that is its start page. */
function notSubmitted(json, version, why) {
  printOutcome(json, {
    message: `Not submitted. ${why}`,
    version,
    status: "Not submitted",
    date: new Date().toISOString().slice(0, 10),
    link: `${resolveMarketplaceBaseUrl()}/`,
  });
  return EXIT_NOT_SUBMITTED;
}

const UNREACHABLE = "The marketplace cannot be reached.";
const TOO_LARGE = "The package is too large.";
/** The instance's codes for a submission of which nothing arrived at the marketplace. */
const NOTHING_ARRIVED = new Map([
  ["marketplace-unreachable", UNREACHABLE],
  ["marketplace-too-large", TOO_LARGE],
]);

/**
 * A failed call of the submission: print the outcome where one is known, else
 * throw what can be said. A refused attempt carries its state, and then the
 * marketplace's text, its reason, is not shown. The marketplace sends a state
 * with a refusal only for a rejection, so no other state's text is dropped here.
 * Of an instance the text is its own sentence: it is printed, with what the
 * answer lists under it. A code of the instance that says nothing arrived is
 * printed as on the direct road.
 */
function submitFailed(json, version, err, throughInstance) {
  const asItStands = () => new Error(printable(err instanceof Error ? err.message : err));
  // The instance's HTTP client puts the answer's status on the error too.
  if (err?.status === 413) return notSubmitted(json, version, TOO_LARGE);
  if (throughInstance) {
    const nothingArrived = NOTHING_ARRIVED.get(err?.code);
    if (nothingArrived) return notSubmitted(json, version, nothingArrived);
    const listing = readListing(err?.listing);
    if (Object.values(listing).every((value) => value === null)) throw asItStands();
    printOutcome(json, { message: printable(err.message), version, ...listing });
    return listing.status === STATUS_WORDS.rejected ? EXIT_NOT_ACCEPTED : 1;
  }
  if (err?.toolError) {
    const refusal = err.refusal ?? {};
    if (typeof refusal.state !== "string") throw asItStands();
    const listing = readListing(refusal);
    printOutcome(json, {
      ...(listing.status ? {} : { message: "The marketplace did not accept the submission. The answer states no known status; see the marketplace." }),
      version,
      ...listing,
    });
    return EXIT_NOT_ACCEPTED;
  }
  if (isUnreachable(err)) return notSubmitted(json, version, UNREACHABLE);
  if (err?.beforeCall) throw asItStands();
  // A JSON-RPC error has a number as its code: the server answered and said why.
  const refused = typeof err?.code === "number" || (err?.status >= 400 && err?.status < 500);
  if (err?.status === 401 || err?.status === 403) {
    throw new Error(`The marketplace refused the marketplace token (HTTP ${err.status}).`);
  }
  if (refused) throw asItStands();
  throw new Error("The marketplace gave no readable answer. Check on the marketplace whether it received the submission.");
}

const printableOrNull = (value) => (value === undefined || value === null ? null : printable(value));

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
      if (err instanceof MarketplaceTokenError || isUnreachable(err)) throw err;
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
  "[--app-url <url>|--profile <name>] [--json]";

/** The instance route that submits with the instance's own marketplace login. */
export const INSTANCE_SUBMIT_PATH = "/api/cli/extensions/submit";

const VALUE_FLAGS = ["--description", "--app-url", "--profile"];

/**
 * Parse the args AFTER `cinatra extensions submit`. A value flag takes the next
 * arg (or `--flag=value`), so its value is never read as the tarball path.
 *
 * @param {string[]} args
 * @returns {{ tarballPathArg: string|undefined, description: string|undefined,
 *   appUrl: string|undefined, profile: string|undefined, json?: true }}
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
    ...(args.includes("--json") ? { json: true } : {}),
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
 * @returns {Promise<number>} the exit code of an outcome that was printed
 */
export async function runExtensionsSubmit(args) {
  const { tarballPathArg, description, appUrl, profile, json = false } = parseSubmitArgs(args);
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
  let deps;
  try {
    deps = await readNeededVersions(
      manifest,
      throughInstance ? refuseLookup : (ability, args) => callMarketplaceTool(ability, args, { token: shellToken }),
    );
  } catch (err) {
    if (isUnreachable(err)) return notSubmitted(json, printable(version), UNREACHABLE);
    throw err;
  }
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
  let result;
  try {
    result = await (throughInstance
      ? submitThroughInstance(submission, { appUrl, profile })
      : callMarketplaceTool("extension_submit_for_review", submission, { token: shellToken }));
  } catch (err) {
    return submitFailed(json, printable(version), err, throughInstance);
  }

  // Notices refuse nothing; an older marketplace sends none.
  const notices = (Array.isArray(result.notices) ? result.notices : []).filter((n) => typeof n?.message === "string");
  const { status, date, link } = readListing(result);

  printOutcome(json, {
    ...(status ? {} : { message: "The submission was received. The answer states no status; see the marketplace." }),
    submissionId: printableOrNull(result.submission_id),
    target: printableOrNull(result.target_final_identity),
    version: printable(version),
    status,
    date,
    link,
    idempotentReplay: Boolean(result.idempotent_replay),
    notices: notices.map((n) => printable(n.message)),
  });
  return status === STATUS_WORDS.rejected ? EXIT_NOT_ACCEPTED : 0;
}

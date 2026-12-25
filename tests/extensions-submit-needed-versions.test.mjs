// Which exact versions `cinatra extensions submit` names for the needed extensions.
import { describe, it, expect } from "vitest";

import { readNeededVersions } from "../src/extensions-submit.mjs";

const edge = (range, over = {}) => ({
  packageName: "@acme/base",
  edgeType: "runtime",
  requirement: "required",
  versionConstraint: { kind: "semver-range", range },
  ...over,
});
const own = (version, status, extension_name = "base") => ({ namespace: "@acme", extension_name, version, status });

/** Answers as the marketplace does: a page of the vendor's submissions, and the latest published version. */
function marketplace(submissions, latest = null) {
  const asked = [];
  const ask = async (ability, args) => {
    asked.push([ability, args]);
    if (ability === "extension_get") return { latest_version: args.package_name === "@acme/base" ? latest : null };
    return { submissions: submissions.slice(args.offset, args.offset + args.limit) };
  };
  return { ask, asked };
}
const read = (dependencies, { ask } = marketplace([])) => readNeededVersions({ cinatra: { dependencies } }, ask);

describe("readNeededVersions", () => {
  it("takes a published version before a waiting one, and the highest that fits", async () => {
    const shop = marketplace([own("1.3.0", "pending"), own("1.2.0", "promoted"), own("1.2.5", "promoted"), own("2.0.0", "promoted")]);
    expect(await read([edge("^1.2.0")], shop)).toEqual(["@acme/base@1.2.5"]);
    expect(await read([edge("*")], shop)).toEqual(["@acme/base@2.0.0"]);
  });

  it("takes a waiting or an approved version when no published one fits", async () => {
    expect(await read([edge("^1.0.0")], marketplace([own("0.9.0", "promoted"), own("1.0.1", "pending")]))).toEqual(["@acme/base@1.0.1"]);
    expect(await read([edge("^1.0.0")], marketplace([own("1.0.1", "approved")], "1.0.1"))).toEqual(["@acme/base@1.0.1"]);
  });

  it("takes a lower published version before a higher one that is approved but not published yet", async () => {
    const shop = marketplace([own("1.0.1", "approved"), own("1.0.0", "promoted")], "1.0.1");
    expect(await read([edge("^1.0.0")], shop)).toEqual(["@acme/base@1.0.0"]);
  });

  it("takes the published version of another vendor", async () => {
    expect(await read([edge("^1.0.0")], marketplace([], "1.4.0"))).toEqual(["@acme/base@1.4.0"]);
  });

  it("never takes a rejected, withdrawn or replaced version, or one of another extension", async () => {
    const shop = marketplace([
      own("1.0.1", "rejected"), own("1.0.2", "withdrawn"), own("1.0.3", "superseded"), own("1.0.4", "promoted", "base-2"), own("1.1.0-rc.1", "pending"),
    ], "2.0.0");
    await expect(read([edge("^1.0.0")], shop)).rejects.toThrow(
      'for the needed extension "@acme/base" no version was found that fits "^1.0.0" and is published or waits for approval (published: 2.0.0).',
    );
  });

  it("reads every page of the submissions, once for all needed extensions", async () => {
    const shop = marketplace([...Array.from({ length: 100 }, (_, i) => own(`0.0.${i}`, "superseded")), own("1.0.0", "pending"), own("3.0.0", "pending", "other")]);
    expect(await read([edge("^1.0.0"), edge("*", { packageName: "@acme/other" })], shop)).toEqual(["@acme/base@1.0.0", "@acme/other@3.0.0"]);
    expect(shop.asked.filter(([ability]) => ability === "extension_submission_list_self").map(([, args]) => args.offset)).toEqual([0, 100]);
  });

  it("names only what the marketplace requires, and asks nothing for exact versions", async () => {
    const shop = marketplace([]);
    const exact = (version) => ({ versionConstraint: { kind: "exact", version } });
    expect(await read([
      edge("*", { packageName: "@acme/wish", requirement: "optional" }),
      edge("*", { packageName: "@acme/peer", edgeType: "peer" }),
      edge("1.0.0"),
      edge("", { packageName: "@acme/other", edgeType: "install-time", ...exact("2.0.0-rc.1") }),
    ], shop)).toEqual(["@acme/base@1.0.0", "@acme/other@2.0.0-rc.1"]);
    expect(await readNeededVersions({ cinatra: { agentDependencies: { "@acme/base": "1.0.0" } } }, shop.ask)).toEqual(["@acme/base@1.0.0"]);
    expect(await readNeededVersions({ cinatra: {} }, shop.ask)).toEqual([]);
    expect(await readNeededVersions({}, shop.ask)).toEqual([]);
    expect(shop.asked).toEqual([]);
  });

  // The same bad name for an exact version, a version that does not fit, and a range without a version.
  it.each(["1.0.0", "~1.2.0", "^1.0.0"])("refuses a needed extension with a bad name by its place, for %s", async (range) => {
    const shop = marketplace([]);
    for (const packageName of ["@acme/base\u001b[2K", "@acme/base\nforged", "@acme/base\n", "base", "", undefined, ["@acme/base"]]) {
      const refused = await read([edge("^1.0.0"), edge("*", { requirement: "optional" }), edge(range, { packageName })], shop).catch((e) => e);
      expect(refused.message).toBe(
        "This extension cannot be submitted: entry 3 of cinatra.dependencies in its package.json has no valid package name " +
          'such as "@namespace/name".',
      );
    }
    const older = await readNeededVersions({ cinatra: { agentDependencies: { "@acme/base\u001b[2K": range } } }, shop.ask).catch((e) => e);
    expect(older.message).toContain("entry 1 of cinatra.agentDependencies");
    expect(shop.asked).toEqual([]);
  });

  it.each(["1.2.3+build.7", "1.2.3-rc.1+build.7"])("sends the exact version %s in its own spelling", async (version) => {
    expect(await read([edge("", { versionConstraint: { kind: "exact", version } })])).toEqual([`@acme/base@${version}`]);
    expect(await read([edge(version)])).toEqual([`@acme/base@${version}`]);
  });

  it.each(["~1.2.0", ">=1.0.0", "^1.2", "1.2", "=1.2.3", " 1.2.3", ""])("refuses the range %j by the name of the extension", async (range) => {
    await expect(read([edge(range)])).rejects.toThrow('the version of the needed extension "@acme/base" must be an exact one');
  });
});

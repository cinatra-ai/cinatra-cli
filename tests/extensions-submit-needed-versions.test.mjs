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
      'for the needed extension "@acme/base" no version was found that fits "^1.0.0" and is published or waits for approval.',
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

  it("shows of a failed lookup only a code that has the form of one", async () => {
    const failing = (code) => read([edge("^1.0.0")], { ask: async () => { throw Object.assign(new Error("free text"), { code }); } }).catch((e) => e.message);
    expect(await failing("ERA_NEGOTIATION_FAILED")).toContain("on the marketplace (ERA_NEGOTIATION_FAILED).");
    for (const code of ["A\u001b[2K", "A\n", "two words", -32602, "", "a".repeat(65), undefined]) {
      expect(await failing(code)).toBe('The needed extension "@acme/base" could not be looked up on the marketplace. Try again, or name its exact version.');
    }
  });

  it.each(["1.2.3+build.7", "1.2.3-rc.1+build.7"])("sends the exact version %s in its own spelling", async (version) => {
    expect(await read([edge("", { versionConstraint: { kind: "exact", version } })])).toEqual([`@acme/base@${version}`]);
    expect(await read([edge(version)])).toEqual([`@acme/base@${version}`]);
  });

  it.each(["1.x", ">=1.2.0 <2.0.0"])("chooses the highest version that fits %j", async (range) => {
    const shop = marketplace([own("1.1.0", "promoted"), own("1.3.0", "promoted"), own("2.0.0", "promoted")]);
    expect(await read([edge(range)], shop)).toEqual(["@acme/base@1.3.0"]);
  });

  // The same list as the marketplace judges (its AppVersionRange answers as the
  // application does): each range here gets the same yes or no on both sides.
  const REFUSED = "the version of the needed extension \"@acme/base\" must be an exact one";
  const V_PREFIXED_VERSION = "v1.2.3";
  // Each with a version that fits it.
  const YES = [
    ["*", "1.2.3"], ["x", "1.2.3"], ["X", "1.2.3"], ["1", "1.2.3"], ["1.x", "1.2.3"], ["1.X.X", "1.2.3"], ["1.*", "1.2.3"],
    ["1.2", "1.2.3"], ["1.2.x", "1.2.3"], ["^1.2.3", "1.4.0"], ["^1.2", "1.2.3"], ["^0", "0.4.0"], ["~1.2.0", "1.2.3"],
    ["~>1.2", "1.2.3"], ["=1.2.3", "1.2.3"], ["= 1.2.3", "1.2.3"], [" 1.2.3", "1.2.3"], [V_PREFIXED_VERSION, "1.2.3"],
    [">=1.0.0", "2.1.0"], [">=1.2.0 <2.0.0", "1.9.9"], [">= 1.2.0 < 2.0.0", "1.2.0"], ["1.2.3 - 2.3.4", "2.3.4"],
    ["1.0.0 || ^2.0.0", "2.1.0"], ["1.0.0 || ", "3.0.0"], ["^1.0.0-rc.1", "1.0.0"], ["\u00a0", "1.2.3"], ["\ufeff^1.2.3", "1.2.3"],
  ];
  const NO = [
    "", "==1.2.3", "01.2.3", "1.2.3-01", "1.2.3.4", "1.2.3 -", "^", ">=1.2.0,<2.0.0", "latest", "not a range", "workspace:*",
    "file:../base", "\u0000*", "1.0.0 ||\u0000", "\u0085^1.2.3", "\u200b^1.2.3", `${"1.0.0 || ".repeat(113)}1.0.0 || 1.0.0`,
  ];
  it.each(YES)("takes the range %j and names the version that fits it", async (range, version) => {
    expect(await read([edge(range)], marketplace([own(version, "promoted")]))).toEqual([`@acme/base@${version}`]);
  });

  it.each(["^9.0.0", ">=3.0.0 <4.0.0", "~0.9.0", "2.x || 4.x"])("takes the range %j and says when no version fits", async (range) => {
    const shop = marketplace([own("1.2.3", "promoted"), own("5.0.0", "pending")]);
    await expect(read([edge(range)], shop)).rejects.toThrow(
      new Error(
        `This extension cannot be submitted: for the needed extension "@acme/base" no version was found that fits "${range}" ` +
          "and is published or waits for approval. Submit the needed extensions first. " +
          "If another vendor submitted it, name the exact version.",
      ),
    );
  });

  it.each(NO)("refuses the range %j by the name of the extension", async (range) => {
    await expect(read([edge(range)])).rejects.toThrow(REFUSED);
  });

  it("refuses what the marketplace never installs: a range given as an exact version, and another kind", async () => {
    for (const versionConstraint of [
      { kind: "exact", version: "1.x" },
      { kind: "exact", version: "^1.0.0" },
      { kind: "git-ref", ref: "main" },
      { kind: "git-ref", range: "1.x" },
    ]) {
      await expect(read([edge("", { versionConstraint })])).rejects.toThrow(REFUSED);
    }
  });

  it("spells out control characters of a range it repeats", async () => {
    await expect(read([edge(">=3.0.0\t<4")])).rejects.toThrow('no version was found that fits ">=3.0.0\\u0009<4"');
  });
});

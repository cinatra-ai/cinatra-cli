// cinatra#6600: argument parsing and the progress target of
// `cinatra extensions submit` (pure helpers; no network).
import { describe, it, expect } from "vitest";

import { describeSubmitTarget, parseSubmitArgs } from "../src/extensions-submit.mjs";

describe("parseSubmitArgs", () => {
  it("keeps an empty --description and omits nothing else", () => {
    expect(parseSubmitArgs(["x.tgz", "--description", ""])).toEqual({
      tarballPathArg: "x.tgz",
      description: "",
      appUrl: undefined,
      profile: undefined,
    });
    expect(parseSubmitArgs(["x.tgz", "--description="]).description).toBe("");
  });

  it("never reads a value flag's value as the tarball path", () => {
    expect(
      parseSubmitArgs(["--app-url", "https://inst.example.test", "--profile", "p", "x.tgz"]),
    ).toMatchObject({ tarballPathArg: "x.tgz", appUrl: "https://inst.example.test", profile: "p" });
  });

  it("still refuses a missing --app-url value", () => {
    expect(() => parseSubmitArgs(["x.tgz", "--app-url"])).toThrow("Missing value for --app-url.");
    expect(() => parseSubmitArgs(["x.tgz", "--app-url", ""])).toThrow("Missing value for --app-url.");
  });
});

describe("describeSubmitTarget", () => {
  it("names only the origin of --app-url, never its user info, path or query", () => {
    // Built from parts at run time, so the file holds no credential-bearing URL.
    const url = new URL("https://inst.example.test/some/path");
    url.username = "fake-user";
    url.password = "fake-pass";
    url.searchParams.set("secret", "fake-value");
    expect(url.href).toContain("fake-pass");
    const text = describeSubmitTarget({ appUrl: url.href });
    expect(text).toBe("the instance https://inst.example.test");
    expect(text).not.toContain("fake-pass");
    expect(text).not.toContain("fake-value");
  });

  it("does not echo an unparsable --app-url", () => {
    expect(describeSubmitTarget({ appUrl: "not a url fake-secret" })).toBe("the instance of --app-url");
  });

  it("names a profile", () => {
    expect(describeSubmitTarget({ profile: "work" })).toBe("the instance of profile work");
  });
});

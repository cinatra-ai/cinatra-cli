// cinatra#5320: a required-lock entry may pin ONE skill folder of a third
// party's repository at a commit (`skillFolder`). Only that folder is acquired,
// into `skills/<slug>/` of the package slot, with a package manifest derived
// from the lock entry alone. Covers the production acquisition, the dev sync of
// a `cinatra.devExtensions` entry naming a skillFolder, and `verify-prod` on an
// acquired skill folder slot.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import * as tar from "tar";
import { afterAll, describe, expect, it } from "vitest";

import { syncCinatraDevExtensions } from "../src/cinatra-dev-extensions.mjs";
import {
  ACQUISITION_MARKER_FILENAME,
  LOCK_FILENAME,
  acquireProdRequiredExtensions,
  foldTreeHash,
  readRequiredExtensionsLock,
} from "../src/prod-extension-acquisition.mjs";
import { verifyProdRequiredExtensions } from "../src/prod-extension-verify.mjs";

const tmpDirs = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});
function scratch(prefix = "acq-skill-folder-") {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
function writeLock(dir, doc) {
  const p = path.join(dir, LOCK_FILENAME);
  writeFileSync(p, JSON.stringify(doc, null, 2));
  return p;
}
function packArchive(entries) {
  const pack = new tar.Pack({ gzip: false });
  const chunks = [];
  pack.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve) => pack.on("end", resolve));
  for (const e of entries) {
    const body = e.body ?? "";
    const header = new tar.Header({
      path: e.path,
      mode: e.mode ?? (e.type === "Directory" ? 0o755 : 0o644),
      type: e.type ?? "File",
      size: e.type === "File" || e.type === undefined ? Buffer.byteLength(body) : 0,
      linkpath: e.linkpath,
      mtime: new Date(0),
      uid: 0,
      gid: 0,
    });
    header.encode();
    const entry = new tar.ReadEntry(header);
    pack.add(entry);
    if (header.size > 0) entry.write(Buffer.from(body));
    entry.end();
  }
  pack.end();
  return done.then(() => gzipSync(Buffer.concat(chunks)));
}
function fetchFor(gzBuffer) {
  return async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: () => null },
    body: (async function* () {
      yield gzBuffer;
    })(),
  });
}

const SHA_A = "a".repeat(40);
const PKG = "@example-org/sample-guide-skill";
const ROOT = `example-skills-${SHA_A}`;
const FOLDER = "skills/sample-guide";
const SKILL_BODY = "---\nname: sample-guide\n---\nGuide body.\n";
const NOTE_BODY = "a note\n";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
// The digest of exactly the folder's files, computed here by hand.
const FOLDER_TREE = foldTreeHash([
  { relPath: "SKILL.md", executable: false, sha256: sha256(SKILL_BODY) },
  { relPath: "notes/a.md", executable: false, sha256: sha256(NOTE_BODY) },
]);
const folderEntry = (over = {}) => ({
  packageName: PKG,
  repo: "example-org/example-skills",
  resolvedSha: SHA_A,
  packageVersion: "1.0.0",
  skillFolder: FOLDER,
  treeSha256: FOLDER_TREE,
  ...over,
});
// A third-party repository: no manifest of ours, other folders beside the
// pinned one (one holding a symlink, which is outside the folder and ignored).
const repoArchive = (extra = [], { folder = true } = {}) =>
  packArchive([
    { path: `${ROOT}/`, type: "Directory" },
    { path: `${ROOT}/package.json`, body: JSON.stringify({ name: "example-skills", private: true }) },
    { path: `${ROOT}/README.md`, body: "# skills\n" },
    { path: `${ROOT}/skills/`, type: "Directory" },
    { path: `${ROOT}/skills/other/`, type: "Directory" },
    { path: `${ROOT}/skills/other/SKILL.md`, body: "other\n" },
    { path: `${ROOT}/skills/other/link`, type: "SymbolicLink", linkpath: "../../README.md" },
    ...(folder
      ? [
          { path: `${ROOT}/${FOLDER}/`, type: "Directory" },
          { path: `${ROOT}/${FOLDER}/SKILL.md`, body: SKILL_BODY },
          { path: `${ROOT}/${FOLDER}/notes/`, type: "Directory" },
          { path: `${ROOT}/${FOLDER}/notes/a.md`, body: NOTE_BODY },
        ]
      : []),
    ...extra,
  ]);
function folderWorkspace(entry = folderEntry()) {
  const root = scratch();
  writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
  writeLock(root, { schemaVersion: 1, packages: [entry] });
  return root;
}
const acquire = (root, gz) => acquireProdRequiredExtensions({ repoRoot: root, fetchImpl: fetchFor(gz), log: () => {} });
const dest = (root) => path.join(root, "extensions/example-org/sample-guide-skill");

describe("a skillFolder lock entry (cinatra#5320)", () => {
  it("acquires only the folder into skills/<slug>/ with a manifest derived from the lock entry; a re-run verifies in place", async () => {
    const gz = await repoArchive();
    const root = folderWorkspace();
    await expect(acquire(root, gz)).resolves.toMatchObject({
      results: [{ pkgName: PKG, action: "downloaded", changed: true }],
    });
    const d = dest(root);
    expect(readdirSync(d).sort()).toEqual([ACQUISITION_MARKER_FILENAME, "package.json", "skills"]);
    expect(readdirSync(path.join(d, "skills"))).toEqual(["sample-guide"]);
    expect(readFileSync(path.join(d, "skills/sample-guide/SKILL.md"), "utf8")).toBe(SKILL_BODY);
    expect(readFileSync(path.join(d, "skills/sample-guide/notes/a.md"), "utf8")).toBe(NOTE_BODY);
    expect(JSON.parse(readFileSync(path.join(d, "package.json"), "utf8"))).toEqual({
      name: PKG,
      version: "1.0.0",
      cinatra: { apiVersion: "cinatra.ai/v1", kind: "skill", dependencies: [] },
    });
    await expect(acquire(root, gz)).resolves.toMatchObject({ results: [{ action: "verified-existing", changed: false }] });
  });

  it.each([
    ["a `..` segment", "skills/../outside"],
    ["an absolute path", "/etc/sample"],
    ["a leading-dot segment", ".github/sample"],
    ["an empty string", ""],
  ])("the lock reader refuses a skillFolder with %s", (_label, skillFolder) => {
    const p = writeLock(scratch(), { schemaVersion: 1, packages: [folderEntry({ skillFolder })] });
    expect(() => readRequiredExtensionsLock(p)).toThrow(/skillFolder must/);
  });

  it("refuses a folder that is missing from the repository", async () => {
    const root = folderWorkspace();
    await expect(acquire(root, await repoArchive([], { folder: false }))).rejects.toThrow(
      /skill folder "skills\/sample-guide" is missing/,
    );
    expect(existsSync(dest(root))).toBe(false);
  });

  it("refuses a folder without SKILL.md", async () => {
    const root = folderWorkspace();
    const gz = await packArchive([
      { path: `${ROOT}/`, type: "Directory" },
      { path: `${ROOT}/${FOLDER}/notes/a.md`, body: NOTE_BODY },
    ]);
    await expect(acquire(root, gz)).rejects.toThrow(/carries no SKILL\.md/);
    expect(existsSync(dest(root))).toBe(false);
  });

  it("refuses when the folder path itself is a symlink out of the repository", async () => {
    const root = folderWorkspace();
    const gz = await packArchive([
      { path: `${ROOT}/`, type: "Directory" },
      { path: `${ROOT}/skills/`, type: "Directory" },
      { path: `${ROOT}/${FOLDER}`, type: "SymbolicLink", linkpath: "/etc" },
    ]);
    await expect(acquire(root, gz)).rejects.toThrow(/skill folder path must be plain directories/);
    expect(existsSync(dest(root))).toBe(false);
  });

  it("refuses a symlink inside the folder", async () => {
    const root = folderWorkspace();
    const gz = await repoArchive([{ path: `${ROOT}/${FOLDER}/escape`, type: "SymbolicLink", linkpath: "../../../.." }]);
    await expect(acquire(root, gz)).rejects.toThrow(
      /:skills\/sample-guide\): unsafe archive[^]*sample-guide\/escape: forbidden entry type "SymbolicLink"/,
    );
    expect(existsSync(dest(root))).toBe(false);
  });

  it("refuses a digest mismatch of the folder", async () => {
    const root = folderWorkspace();
    const gz = await repoArchive([{ path: `${ROOT}/${FOLDER}/smuggled.md`, body: "extra\n" }]);
    await expect(acquire(root, gz)).rejects.toThrow(
      /\(example-org\/example-skills#aaaaaaaaaaaa:skills\/sample-guide\): tree hash mismatch/,
    );
    expect(existsSync(dest(root))).toBe(false);
  });

  it("refuses a repository that carries a package manifest of ours", async () => {
    const root = folderWorkspace();
    const gz = await packArchive([
      { path: `${ROOT}/`, type: "Directory" },
      { path: `${ROOT}/package.json`, body: JSON.stringify({ name: "@example-org/x", cinatra: { kind: "connector" } }) },
      { path: `${ROOT}/${FOLDER}/SKILL.md`, body: SKILL_BODY },
      { path: `${ROOT}/${FOLDER}/notes/a.md`, body: NOTE_BODY },
    ]);
    await expect(acquire(root, gz)).rejects.toThrow(/carries a package manifest of ours/);
  });

  it("refuses an acquired slot that holds more than the pinned folder", async () => {
    const gz = await repoArchive();
    const root = folderWorkspace();
    await expect(acquire(root, gz)).resolves.toBeTruthy();
    writeFileSync(path.join(dest(root), "index.js"), "export default 1;\n");
    await expect(acquire(root, gz)).rejects.toThrow(/holds more than the pinned skill folder/);
  });
});

describe("verify-prod on an acquired skill folder slot (cinatra#5320)", () => {
  // A whole-repository package beside the skill folder, as a control.
  const REPO_PKG = "@example-org/sample-connector";
  const SHA_B = "b".repeat(40);
  const REPO_ROOT = `sample-connector-${SHA_B}`;
  const REPO_MANIFEST = JSON.stringify({ name: REPO_PKG, version: "0.2.0", cinatra: { kind: "connector" } });
  const REPO_INDEX = "export default 1;\n";
  const repoEntry = {
    packageName: REPO_PKG,
    repo: "example-org/sample-connector",
    resolvedSha: SHA_B,
    packageVersion: "0.2.0",
    treeSha256: foldTreeHash([
      { relPath: "index.js", executable: false, sha256: sha256(REPO_INDEX) },
      { relPath: "package.json", executable: false, sha256: sha256(REPO_MANIFEST) },
    ]),
  };
  const row = (packageName, version) => ({
    package_name: packageName,
    status: "locked",
    source: { type: "verdaccio", version },
    required_in_prod: true,
  });
  const dbClient = {
    async query() {
      return { rows: [row(PKG, "1.0.0"), row(REPO_PKG, "0.2.0")] };
    },
    async end() {},
  };
  async function acquiredWorkspace() {
    const root = folderWorkspace();
    writeLock(root, { schemaVersion: 1, packages: [folderEntry(), repoEntry] });
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "cinatra-workspace", cinatra: { extensions: [`${PKG}@1.0.0`, `${REPO_PKG}@0.2.0`] } }),
    );
    const skillGz = await repoArchive();
    const repoGz = await packArchive([
      { path: `${REPO_ROOT}/`, type: "Directory" },
      { path: `${REPO_ROOT}/package.json`, body: REPO_MANIFEST },
      { path: `${REPO_ROOT}/index.js`, body: REPO_INDEX },
    ]);
    const fetchImpl = async (url, init) => fetchFor(url.includes("sample-connector") ? repoGz : skillGz)(url, init);
    await acquireProdRequiredExtensions({ repoRoot: root, fetchImpl, log: () => {} });
    return root;
  }
  const verify = (root) => verifyProdRequiredExtensions({ repoRoot: root, installDir: scratch(), dbClient });
  const lockMismatches = (report) => report.findings.filter((f) => f.class === "lock-mismatch");
  const details = (report) =>
    lockMismatches(report)
      .map((f) => `${f.packageName}: ${f.detail}`)
      .join("\n");

  it("an untouched skill slot and an untouched whole-repository package carry no lock mismatch", async () => {
    const root = await acquiredWorkspace();
    expect(lockMismatches(await verify(root))).toEqual([]);
  });

  it("still reports a changed file inside the skill folder", async () => {
    const root = await acquiredWorkspace();
    writeFileSync(path.join(dest(root), "skills/sample-guide/SKILL.md"), "changed\n");
    expect(details(await verify(root))).toMatch(/does not match the locked treeSha256/);
  });

  it("reports a second folder under skills/", async () => {
    const root = await acquiredWorkspace();
    mkdirSync(path.join(dest(root), "skills/other"));
    writeFileSync(path.join(dest(root), "skills/other/SKILL.md"), "other\n");
    expect(details(await verify(root))).toMatch(
      /sample-guide-skill: on-disk directory \S+ holds more than the pinned skill folder \(skills\/ must hold exactly "sample-guide" \(found "other", "sample-guide"\)\)/,
    );
  });

  it("reports an extra top-level file in the slot", async () => {
    const root = await acquiredWorkspace();
    writeFileSync(path.join(dest(root), "index.js"), "export default 1;\n");
    expect(details(await verify(root))).toMatch(/holds more than the pinned skill folder \(unexpected entry "index\.js"\)/);
  });

  it.each([
    ["a changed cinatra.kind", (m) => ({ ...m, cinatra: { ...m.cinatra, kind: "connector" } })],
    ["an added dependency", (m) => ({ ...m, cinatra: { ...m.cinatra, dependencies: ["@example-org/other"] } })],
    ["an added entry point", (m) => ({ ...m, main: "index.js" })],
  ])("reports a derived manifest with %s", async (_label, change) => {
    const root = await acquiredWorkspace();
    const manifestPath = path.join(dest(root), "package.json");
    writeFileSync(manifestPath, `${JSON.stringify(change(JSON.parse(readFileSync(manifestPath, "utf8"))), null, 2)}\n`);
    expect(details(await verify(root))).toMatch(
      /sample-guide-skill: on-disk package\.json differs from the manifest derived from the lock entry/,
    );
  });

  it("reports a symlinked skills/ directory and does not follow it", async () => {
    const root = await acquiredWorkspace();
    const moved = path.join(scratch(), "skills");
    renameSync(path.join(dest(root), "skills"), moved);
    symlinkSync(moved, path.join(dest(root), "skills"), "dir");
    expect(details(await verify(root))).toMatch(/holds more than the pinned skill folder \(skills is not a plain directory\)/);
  });

  it("reports a symlinked package.json even when it points at the derived bytes", async () => {
    const root = await acquiredWorkspace();
    const manifestPath = path.join(dest(root), "package.json");
    const elsewhere = path.join(scratch(), "package.json");
    writeFileSync(elsewhere, readFileSync(manifestPath));
    rmSync(manifestPath);
    symlinkSync(elsewhere, manifestPath);
    expect(details(await verify(root))).toMatch(/holds more than the pinned skill folder \(package\.json is not a regular file\)/);
  });

  it("acquisition's re-verify refuses a symlinked skills/ directory too", async () => {
    const root = await acquiredWorkspace();
    const moved = path.join(scratch(), "skills");
    renameSync(path.join(dest(root), "skills"), moved);
    symlinkSync(moved, path.join(dest(root), "skills"), "dir");
    const skillGz = await repoArchive();
    await expect(
      acquireProdRequiredExtensions({ repoRoot: root, fetchImpl: fetchFor(skillGz), log: () => {} }),
    ).rejects.toThrow(/holds more than the pinned skill folder \(skills is not a plain directory\)/);
  });
});

describe("syncCinatraDevExtensions — a devExtensions entry naming a skillFolder (cinatra#5320)", () => {
  async function workspace(lockFolder) {
    const gz = await repoArchive();
    const root = scratch("devext-skill-folder-");
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        cinatra: {
          devExtensions: {
            [PKG]: { url: "https://github.com/example-org/example-skills.git", skillFolder: FOLDER },
          },
        },
      }),
    );
    writeLock(root, { schemaVersion: 1, packages: [folderEntry({ skillFolder: lockFolder })] });
    writeFileSync(path.join(root, "cinatra-dev-extensions.lock.json"), JSON.stringify({ schemaVersion: 1, packages: [] }));
    const deps = {
      fetchImpl: fetchFor(gz),
      git: () => {
        throw new Error("git must not run for a skill folder");
      },
    };
    return { root, deps };
  }

  it("acquires the folder from the required-lock entry, never cloning the repository", async () => {
    const { root, deps } = await workspace(FOLDER);
    await expect(
      syncCinatraDevExtensions({ repoRoot: root, targetRoot: root, argv: ["--pinned"], log: () => {}, deps }),
    ).resolves.toMatchObject({ results: [{ pkgName: PKG, action: "downloaded", kind: "skill" }] });
    const d = dest(root);
    expect(JSON.parse(readFileSync(path.join(d, "package.json"), "utf8"))).toMatchObject({ name: PKG, cinatra: { kind: "skill" } });
    expect(existsSync(path.join(d, "skills", "sample-guide", "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(d, "README.md"))).toBe(false);
  });

  it("refuses when the required lock pins another folder for the package", async () => {
    const { root, deps } = await workspace("skills/other-guide");
    await expect(
      syncCinatraDevExtensions({ repoRoot: root, targetRoot: root, argv: [], log: () => {}, deps }),
    ).rejects.toThrow(/names skillFolder "skills\/sample-guide" but .* pins skillFolder "skills\/other-guide"/);
  });
});

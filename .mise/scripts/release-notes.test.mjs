import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { extractReleaseNotes } from "./release-notes.mjs";

const SAMPLE = [
  "# Changelog",
  "",
  "## [1.2.0](https://example.test/compare/v1.1.0...v1.2.0) (2026-01-02)",
  "",
  "",
  "### Features",
  "",
  "* add a thing ([abc1234](https://example.test/commit/abc1234))",
  "",
  "## [1.1.0](https://example.test/compare/v1.0.0...v1.1.0) (2026-01-01)",
  "",
  "### Bug Fixes",
  "",
  "* fix a thing",
  "",
].join("\n");

test("cuts the release's section out of the changelog", () => {
  const notes = extractReleaseNotes(SAMPLE, "v1.2.0");
  assert.equal(
    notes,
    "### Features\n\n* add a thing ([abc1234](https://example.test/commit/abc1234))\n",
  );
  assert.ok(!notes.includes("fix a thing"));
});

test("refuses a missing section, an empty section and a malformed tag", () => {
  assert.throws(() => extractReleaseNotes(SAMPLE, "v9.9.9"), /has no "## \[9\.9\.9\]" section/);
  assert.throws(() => extractReleaseNotes(SAMPLE, "1.2.0"), /must start with "v"/);
  const empty = "# Changelog\n\n## [2.0.0] (2026-01-01)\n\n## [1.0.0] (2025-01-01)\n";
  assert.throws(() => extractReleaseNotes(empty, "v2.0.0"), /section is empty/);
});

test("the repository's current version has release notes", () => {
  const read = (name) => fs.readFileSync(new URL("../../" + name, import.meta.url), "utf8");
  const version = JSON.parse(read("nsh.json")).version;
  const notes = extractReleaseNotes(read("CHANGELOG.md"), "v" + version);
  assert.match(notes, /^### /);
});

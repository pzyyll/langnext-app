import fs from "node:fs";
import path from "node:path";

function fail(message) {
  throw new Error(message);
}

/**
 * Release Please writes one "## [<version>](compare)" section per release. The update dialog
 * shows that section as the release notes, so cut it out for nsh update-manifest --notes,
 * which embeds the text in latest.json for every app that checks for an update.
 */
export function extractReleaseNotes(changelog, tag) {
  if (typeof tag !== "string" || !tag.startsWith("v") || tag.length < 2) {
    fail('Release tag must start with "v", got ' + JSON.stringify(tag) + ".");
  }
  const version = tag.slice(1);
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(function (line) {
    return line.startsWith("## [" + version + "]");
  });
  if (start === -1) {
    fail('CHANGELOG.md has no "## [' + version + ']" section.');
  }
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) {
    end += 1;
  }
  const notes = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  if (notes.length === 0) {
    fail("CHANGELOG.md's " + version + " section is empty.");
  }
  return notes + "\n";
}

function parseArgs(argv) {
  const options = { tag: "", changelog: "CHANGELOG.md", out: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tag") {
      options.tag = argv[++i] ?? "";
    } else if (arg === "--changelog") {
      options.changelog = argv[++i] ?? "";
    } else if (arg === "--out") {
      options.out = argv[++i] ?? "";
    } else {
      fail("Unknown argument: " + arg);
    }
  }
  return options;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.tag.length === 0) {
      fail("Expected --tag v<version>.");
    }
    let changelog;
    try {
      changelog = fs.readFileSync(options.changelog, "utf8");
    } catch (error) {
      fail("Could not read " + options.changelog + ": " + error.message);
    }
    const notes = extractReleaseNotes(changelog, options.tag);
    if (options.out.length === 0) {
      process.stdout.write(notes);
    } else {
      fs.mkdirSync(path.dirname(options.out), { recursive: true });
      fs.writeFileSync(options.out, notes);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

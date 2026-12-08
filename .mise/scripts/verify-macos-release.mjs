import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const EXPECTED_GITHUB_REPO = "pzyyll/langnext-app";

function fail(message) {
  throw new Error(message);
}

function readJson(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    fail(`Could not read ${filePath}: ${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail(`Could not parse JSON in ${filePath}: ${error.message}`);
  }
}

function requireDirectory(target, label) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    fail(`Missing ${label} at ${target}.`);
  }
  if (!stat.isDirectory()) fail(`Expected a directory for ${label} at ${target}.`);
}

function requireFile(target, label) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    fail(`Missing ${label} at ${target}.`);
  }
  if (!stat.isFile() || stat.size <= 0) fail(`Expected a nonempty file for ${label} at ${target}.`);
}

/** The tag release-please writes for this version, so an asset cannot land on the wrong release. */
export function validateMetadata({ entryDir, tag }) {
  const config = readJson(path.join(entryDir, "nsh.json"));
  const version = config.version;
  if (typeof version !== "string" || version.length === 0) {
    fail("nsh.json version is missing.");
  }
  if (config.id !== "com.langnext") {
    fail(`Unexpected nsh.json id ${JSON.stringify(config.id)}.`);
  }
  if (tag !== `v${version}`) {
    fail(`nsh.json is ${version} but the release tag is ${tag}; expected v${version}.`);
  }
  return { version, tag };
}

export function archiveName(version) {
  return `langnext-macos-x86_64-${version}.zip`;
}

/**
 * The Intel `.app` the macOS job uploads: it must be x86_64, carry the pinned ONNX
 * Runtime beside its executable, and keep a valid ad hoc signature afterwards.
 */
export function validateArtifacts({ entryDir, outDir = path.join(entryDir, ".nsh", "out") }) {
  const config = readJson(path.join(entryDir, "nsh.json"));
  const appPath = path.join(outDir, "Langnext.app");
  requireDirectory(appPath, "the packaged app");

  const executable = path.join(appPath, "Contents", "MacOS", "Langnext");
  requireFile(executable, "the app executable");

  const dylib = path.join(appPath, "Contents", "MacOS", "libonnxruntime.dylib");
  requireFile(dylib, "the bundled ONNX Runtime");

  const architectures = execFileSync("lipo", ["-archs", executable], { encoding: "utf8" }).trim();
  if (!architectures.split(/\s+/).includes("x86_64")) {
    fail(`Expected an x86_64 executable, got ${JSON.stringify(architectures)}.`);
  }

  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "pipe" });

  return { appPath, executable, dylib, archiveName: archiveName(config.version) };
}

function parseArgs(argv) {
  const options = { entryDir: ".", outDir: undefined, tag: "", stage: "", printArchive: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--stage") options.stage = argv[++index] ?? "";
    else if (arg === "--tag") options.tag = argv[++index] ?? "";
    else if (arg === "--entry") options.entryDir = argv[++index] ?? ".";
    else if (arg === "--out") options.outDir = argv[++index] ?? ".nsh/out";
    else if (arg === "--print-archive") options.printArchive = true;
    else fail(`Unknown argument: ${arg}`);
  }
  if (options.outDir !== undefined && !path.isAbsolute(options.outDir)) {
    options.outDir = path.join(options.entryDir, options.outDir);
  }
  return options;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.stage === "metadata") {
      validateMetadata(options);
    } else if (options.stage === "artifacts") {
      const result = validateArtifacts(options);
      if (options.printArchive) process.stdout.write(result.archiveName);
    } else if (options.stage === "upload") {
      const result = validateArtifacts(options);
      process.stdout.write(
        [
          `repo=${EXPECTED_GITHUB_REPO}`,
          `tag=${options.tag}`,
          `app=${result.appPath}`,
          `archive=${result.archiveName}`,
        ].join("\n") + "\n",
      );
    } else {
      fail(`Expected --stage metadata|artifacts|upload, got ${JSON.stringify(options.stage)}.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

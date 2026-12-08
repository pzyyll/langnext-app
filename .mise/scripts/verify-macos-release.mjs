import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXPECTED_GITHUB_REPO = "pzyyll/langnext-app";
const ARCHITECTURES = ["x86_64", "arm64"];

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

function checkArchitecture({ executable, arch, label }) {
  const architectures = execFileSync("lipo", ["-archs", executable], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  if (!architectures.includes(arch)) {
    fail(`${label} is ${JSON.stringify(architectures.join(" "))}, expected ${arch}.`);
  }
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

export function dmgName(version, arch) {
  return `langnext-macos-${arch}-${version}.dmg`;
}

/**
 * The `.dmg` a macOS job uploads: one architecture, the app inside it signed, and for Intel
 * the pinned ONNX Runtime beside the executable. Apple Silicon links the runtime statically,
 * so that build carries no shared library and must not ship the Intel one.
 */
export function validateArtifacts({ entryDir, outDir = path.join(entryDir, ".nsh", "out"), arch }) {
  if (!ARCHITECTURES.includes(arch)) {
    fail(`Expected --arch x86_64|arm64, got ${JSON.stringify(arch)}.`);
  }
  const config = readJson(path.join(entryDir, "nsh.json"));

  const appPath = path.join(outDir, "Langnext.app");
  requireDirectory(appPath, "the packaged app");

  const executable = path.join(appPath, "Contents", "MacOS", "Langnext");
  requireFile(executable, "the app executable");
  checkArchitecture({ executable, arch, label: "the app executable" });

  const dylib = path.join(appPath, "Contents", "MacOS", "libonnxruntime.dylib");
  if (arch === "x86_64") {
    requireFile(dylib, "the bundled ONNX Runtime");
  } else if (fs.existsSync(dylib)) {
    fail("An arm64 build links ONNX Runtime statically and must not carry libonnxruntime.dylib.");
  }

  execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "pipe" });

  const dmgPath = path.join(outDir, dmgName(config.version, arch));
  requireFile(dmgPath, "the disk image");

  // The image is what users download, so check the app through it rather than only on disk.
  const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), "langnext-dmg-"));
  try {
    execFileSync(
      "hdiutil",
      ["attach", "-nobrowse", "-readonly", "-mountpoint", mountPoint, dmgPath],
      {
        stdio: "pipe",
      },
    );
    const mounted = path.join(mountPoint, "Langnext.app");
    requireDirectory(mounted, "the app inside the disk image");
    checkArchitecture({
      executable: path.join(mounted, "Contents", "MacOS", "Langnext"),
      arch,
      label: "the app in the disk image",
    });
    execFileSync("codesign", ["--verify", "--deep", "--strict", mounted], { stdio: "pipe" });
  } finally {
    try {
      execFileSync("hdiutil", ["detach", mountPoint, "-quiet"], { stdio: "pipe" });
    } catch {
      // A detach that fails must not hide the check's own result.
    }
    fs.rmSync(mountPoint, { recursive: true, force: true });
  }

  return { appPath, executable, dylib, dmgPath, dmgName: path.basename(dmgPath) };
}

function parseArgs(argv) {
  const options = {
    entryDir: ".",
    outDir: undefined,
    tag: "",
    stage: "",
    arch: "",
    printDmg: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--stage") options.stage = argv[++index] ?? "";
    else if (arg === "--tag") options.tag = argv[++index] ?? "";
    else if (arg === "--entry") options.entryDir = argv[++index] ?? ".";
    else if (arg === "--out") options.outDir = argv[++index] ?? ".nsh/out";
    else if (arg === "--arch") options.arch = argv[++index] ?? "";
    else if (arg === "--print-dmg") options.printDmg = true;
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
      if (options.printDmg) process.stdout.write(result.dmgName);
    } else if (options.stage === "upload") {
      const result = validateArtifacts(options);
      process.stdout.write(
        [
          `repo=${EXPECTED_GITHUB_REPO}`,
          `tag=${options.tag}`,
          `app=${result.appPath}`,
          `dmg=${result.dmgName}`,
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

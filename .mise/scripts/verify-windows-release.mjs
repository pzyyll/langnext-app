import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const EXPECTED_GITHUB_REPO = "pzyyll/langnext-app";
const MANIFEST_SIGNING_CONTEXT = Buffer.from("nsh-updater-manifest\0");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const WINDOWS_ASSETS = {
  portable: (version) => `langnext-windows-portable-${version}.zip`,
  setup: (version) => `langnext-windows-setup-${version}.exe`,
};

function fail(message) {
  throw new Error(message);
}

/**
 * The file a Windows release publishes for `kind`. The version is part of the name because a
 * release page lists every release's assets side by side, and `langnext-portable.zip` alone
 * cannot say which release someone downloaded. `nsh package` names its output after the app,
 * so `.mise/tasks/package` asks for this name before it renames.
 */
export function windowsAssetName(version, kind) {
  const build = WINDOWS_ASSETS[kind];
  if (!build) {
    fail(`Expected asset kind "portable" or "setup", got ${JSON.stringify(kind)}.`);
  }
  if (typeof version !== "string" || version.trim().length === 0) {
    fail("nsh.json.version must be a nonempty string.");
  }
  return build(version.trim());
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

function assertNonEmptyFile(filePath, label) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    fail(`Missing ${label} at ${filePath}.`);
  }
  if (!stat.isFile() || stat.size <= 0) {
    fail(`Expected nonempty file for ${label} at ${filePath}.`);
  }
  return stat;
}

function decodePublicKey(publicKeyText) {
  if (typeof publicKeyText !== "string" || publicKeyText.trim().length === 0) {
    fail("nsh.json updater.publicKey is missing.");
  }
  const raw = Buffer.from(publicKeyText.trim(), "base64");
  if (raw.length !== 32) {
    fail(`nsh.json updater.publicKey must decode to 32 bytes, got ${raw.length}.`);
  }
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
}

export function validateMetadata({ entryDir, tag, expectedGithub = EXPECTED_GITHUB_REPO }) {
  const manifestPath = path.join(entryDir, "nsh.json");
  const cfg = readJson(manifestPath);

  for (const field of ["name", "id", "version"]) {
    if (typeof cfg[field] !== "string" || cfg[field].trim().length === 0) {
      fail(`nsh.json.${field} must be a nonempty string.`);
    }
  }

  if (typeof tag !== "string" || !tag.startsWith("v")) {
    fail(`Release tag must start with "v", got ${JSON.stringify(tag)}.`);
  }
  const tagVersion = tag.slice(1);
  if (tagVersion !== cfg.version) {
    fail(`Tag version "${tagVersion}" does not match nsh.json.version "${cfg.version}".`);
  }

  const updater = cfg.updater;
  if (!updater || typeof updater !== "object") {
    fail("nsh.json updater configuration is missing.");
  }
  if (expectedGithub !== null && updater.github !== expectedGithub) {
    fail(
      `nsh.json updater.github must be "${expectedGithub}", got ${JSON.stringify(updater.github)}.`,
    );
  }
  const publicKey = decodePublicKey(updater.publicKey);
  return { cfg, publicKey };
}

export function validateArtifacts({
  entryDir,
  outDir,
  tag,
  expectedGithub = EXPECTED_GITHUB_REPO,
}) {
  const { cfg, publicKey } = validateMetadata({ entryDir, tag, expectedGithub });

  assertNonEmptyFile(
    path.join(outDir, windowsAssetName(cfg.version, "portable")),
    "portable archive",
  );
  assertNonEmptyFile(
    path.join(outDir, windowsAssetName(cfg.version, "setup")),
    "Windows installer",
  );

  const pattern = new RegExp(
    `^${escapeRegExp(cfg.name)}-${escapeRegExp(cfg.version)}-windows-([^/\\\\]+)\\.zip$`,
  );
  const matches = fs
    .readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const match = pattern.exec(entry.name);
      return match ? { fileName: entry.name, arch: match[1] } : null;
    })
    .filter(Boolean);

  if (matches.length !== 1) {
    fail(
      `Expected exactly one Windows update archive matching ${cfg.name}-${cfg.version}-windows-<arch>.zip in ${outDir}, found ${matches.length}.`,
    );
  }

  const archiveName = matches[0].fileName;
  const archivePath = path.join(outDir, archiveName);
  const archiveStat = assertNonEmptyFile(archivePath, "Windows update archive");
  return {
    cfg,
    publicKey,
    archiveName,
    archivePath,
    archiveStat,
    platformKey: `windows-${matches[0].arch}`,
  };
}

export function validateManifest({
  entryDir,
  outDir,
  tag,
  baseUrl,
  expectedGithub = EXPECTED_GITHUB_REPO,
}) {
  const artifacts = validateArtifacts({ entryDir, outDir, tag, expectedGithub });
  // The release publishes one zip: the portable archive the manifest names. nsh package
  // still writes the updater archive, but only as nsh update-manifest's input, so the
  // manifest's URL, size and SHA-256 must describe the portable file.
  const portableName = windowsAssetName(artifacts.cfg.version, "portable");
  const portablePath = path.join(outDir, portableName);
  const portableStat = assertNonEmptyFile(portablePath, "portable archive");
  const manifestPath = path.join(outDir, "latest.json");
  const sigPath = path.join(outDir, "latest.json.sig");

  assertNonEmptyFile(manifestPath, "update manifest");
  assertNonEmptyFile(sigPath, "update manifest signature");

  const manifestBytes = fs.readFileSync(manifestPath);
  const sigText = fs.readFileSync(sigPath, "utf8").trim();
  const sigBytes = Buffer.from(sigText, "base64");
  if (sigBytes.length !== 64) {
    fail(`latest.json.sig must decode to 64 bytes, got ${sigBytes.length}.`);
  }

  const signatureValid = crypto.verify(
    null,
    Buffer.concat([MANIFEST_SIGNING_CONTEXT, manifestBytes]),
    artifacts.publicKey,
    sigBytes,
  );
  if (!signatureValid) {
    fail("latest.json.sig does not match nsh.json updater.publicKey.");
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (error) {
    fail(`latest.json is not valid JSON: ${error.message}`);
  }

  if (manifest.id !== artifacts.cfg.id) {
    fail(`Manifest id "${manifest.id}" does not match nsh.json.id "${artifacts.cfg.id}".`);
  }
  if (manifest.version !== artifacts.cfg.version) {
    fail(
      `Manifest version "${manifest.version}" does not match nsh.json.version "${artifacts.cfg.version}".`,
    );
  }

  const asset = manifest.platforms?.[artifacts.platformKey];
  if (!asset || typeof asset !== "object") {
    fail(`Manifest is missing platform entry "${artifacts.platformKey}".`);
  }

  const expectedBaseUrl =
    baseUrl ?? `https://github.com/${artifacts.cfg.updater.github}/releases/download/${tag}`;
  const expectedAssetUrl = `${expectedBaseUrl.replace(/\/+$/, "")}/${portableName}`;
  if (asset.url !== expectedAssetUrl) {
    fail(`Manifest asset URL "${asset.url}" does not match expected "${expectedAssetUrl}".`);
  }

  if (asset.size !== portableStat.size) {
    fail(
      `Manifest asset size ${asset.size} does not match portable archive size ${portableStat.size}.`,
    );
  }

  const portableBytes = fs.readFileSync(portablePath);
  const actualSha256 = crypto.createHash("sha256").update(portableBytes).digest("hex");
  if (asset.sha256 !== actualSha256) {
    fail(
      `Manifest asset sha256 "${asset.sha256}" does not match portable archive sha256 "${actualSha256}".`,
    );
  }

  return { ...artifacts, manifest, actualSha256 };
}

function parseArgs(argv) {
  const options = {
    stage: "",
    tag: "",
    entryDir: ".",
    outDir: ".nsh/out",
    baseUrl: undefined,
    printArchive: false,
    printAsset: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--stage") {
      options.stage = argv[++i] ?? "";
    } else if (arg === "--tag") {
      options.tag = argv[++i] ?? "";
    } else if (arg === "--entry") {
      options.entryDir = argv[++i] ?? ".";
    } else if (arg === "--out") {
      options.outDir = argv[++i] ?? ".nsh/out";
    } else if (arg === "--base-url") {
      options.baseUrl = argv[++i];
    } else if (arg === "--print-archive") {
      options.printArchive = true;
    } else if (arg === "--print-asset") {
      options.printAsset = argv[++i] ?? "";
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.printAsset) {
      const cfg = readJson(path.join(opts.entryDir, "nsh.json"));
      process.stdout.write(
        path.join(opts.outDir, windowsAssetName(cfg.version, opts.printAsset)).replace(/\\/g, "/"),
      );
    } else if (opts.stage === "metadata") {
      validateMetadata(opts);
    } else if (opts.stage === "artifacts") {
      const result = validateArtifacts(opts);
      if (opts.printArchive) {
        process.stdout.write(result.archivePath.replace(/\\/g, "/"));
      }
    } else if (opts.stage === "manifest") {
      const result = validateManifest(opts);
      if (opts.printArchive) {
        process.stdout.write(result.archivePath.replace(/\\/g, "/"));
      }
    } else {
      fail(`Expected --stage metadata|artifacts|manifest, got ${JSON.stringify(opts.stage)}.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

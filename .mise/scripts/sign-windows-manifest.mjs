import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MANIFEST_SIGNING_CONTEXT = Buffer.from("nsh-updater-manifest\0");
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PLATFORM_KEY = "windows-x86_64";

function fail(message) {
  throw new Error(message);
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function readJson(filePath, label) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    fail("Could not read " + label + " at " + filePath + ": " + error.message);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail(label + " at " + filePath + " is not valid JSON: " + error.message);
  }
}

/**
 * nsh update-manifest names the archive it was given, which is the archive nsh package
 * builds for the updater. A release publishes the portable zip instead, so point the
 * platform entry at that file and describe the bytes the release actually carries.
 */
export function pointAtAsset(manifest, options) {
  const platform = manifest.platforms?.[PLATFORM_KEY];
  if (!platform || typeof platform !== "object") {
    fail('The update manifest has no "' + PLATFORM_KEY + '" entry.');
  }
  const baseUrl = String(options.baseUrl ?? "").replace(/\/+$/, "");
  if (baseUrl.length === 0) {
    fail("A base URL is required for the archive's address.");
  }
  manifest.platforms[PLATFORM_KEY] = {
    ...platform,
    url: baseUrl + "/" + options.assetName,
    sha256: sha256(options.assetBytes),
    size: options.assetBytes.length,
  };
  return manifest;
}

/** Signs manifest bytes as NSH's updater expects: the context, then the manifest, Ed25519. */
export function signManifest(manifestBytes, secretText) {
  const seed = Buffer.from(String(secretText).trim(), "base64");
  if (seed.length !== 32) {
    fail("The signing key must decode to 32 bytes, got " + seed.length + ".");
  }
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  return crypto.sign(null, Buffer.concat([MANIFEST_SIGNING_CONTEXT, manifestBytes]), privateKey);
}

export function verifyManifest(manifestBytes, signature, publicKeyText) {
  const raw = Buffer.from(String(publicKeyText).trim(), "base64");
  if (raw.length !== 32) {
    fail("nsh.json updater.publicKey must decode to 32 bytes, got " + raw.length + ".");
  }
  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
  return crypto.verify(
    null,
    Buffer.concat([MANIFEST_SIGNING_CONTEXT, manifestBytes]),
    publicKey,
    signature,
  );
}

function parseArgs(argv) {
  const options = { manifest: "", asset: "", baseUrl: "", key: "", entry: "." };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--manifest") {
      options.manifest = argv[++i] ?? "";
    } else if (arg === "--asset") {
      options.asset = argv[++i] ?? "";
    } else if (arg === "--base-url") {
      options.baseUrl = argv[++i] ?? "";
    } else if (arg === "--key") {
      options.key = argv[++i] ?? "";
    } else if (arg === "--entry") {
      options.entry = argv[++i] ?? ".";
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
    if (!options.manifest || !options.asset || !options.baseUrl || !options.key) {
      fail("Expected --manifest, --asset, --base-url and --key.");
    }
    const manifest = readJson(options.manifest, "update manifest");
    const assetBytes = fs.readFileSync(options.asset);
    pointAtAsset(manifest, {
      assetName: path.basename(options.asset),
      assetBytes,
      baseUrl: options.baseUrl,
    });
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
    const signature = signManifest(manifestBytes, fs.readFileSync(options.key, "utf8"));
    const cfg = readJson(path.join(options.entry, "nsh.json"), "nsh.json");
    if (!verifyManifest(manifestBytes, signature, cfg?.updater?.publicKey)) {
      fail("The signing key does not match nsh.json updater.publicKey.");
    }
    fs.writeFileSync(options.manifest, manifestBytes);
    fs.writeFileSync(options.manifest + ".sig", signature.toString("base64") + "\n");
    process.stdout.write(manifest.platforms[PLATFORM_KEY].url + "\n");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

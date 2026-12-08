import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  validateArtifacts,
  validateManifest,
  validateMetadata,
  windowsAssetName,
} from "./verify-windows-release.mjs";

function makeTempFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "langnext-release-check-"));
  const outDir = path.join(dir, ".nsh", "out");
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = spki.subarray(-32).toString("base64");
  return { dir, outDir, rawPublicKey, privateKey };
}

function writeValidFixture({ dir, outDir, rawPublicKey, privateKey }) {
  const cfg = {
    name: "Langnext",
    id: "com.langnext",
    version: "0.2.0",
    updater: {
      github: "pzyyll/langnext-app",
      publicKey: rawPublicKey,
    },
  };
  fs.writeFileSync(path.join(dir, "nsh.json"), JSON.stringify(cfg, null, 2));
  const portableName = windowsAssetName("0.2.0", "portable");
  const portableBytes = Buffer.from("portable");
  fs.writeFileSync(path.join(outDir, portableName), portableBytes);
  fs.writeFileSync(path.join(outDir, windowsAssetName("0.2.0", "setup")), "setup");
  const archiveName = "Langnext-0.2.0-windows-x86_64.zip";
  const archiveBytes = Buffer.from("update-archive-bytes");
  const archivePath = path.join(outDir, archiveName);
  fs.writeFileSync(archivePath, archiveBytes);

  const sha256 = crypto.createHash("sha256").update(portableBytes).digest("hex");
  const manifest = {
    id: "com.langnext",
    version: "0.2.0",
    platforms: {
      "windows-x86_64": {
        url: `https://github.com/pzyyll/langnext-app/releases/download/v0.2.0/${portableName}`,
        sha256,
        size: portableBytes.length,
      },
    },
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(outDir, "latest.json"), manifestBytes);
  const sig = crypto.sign(
    null,
    Buffer.concat([Buffer.from("nsh-updater-manifest\0"), manifestBytes]),
    privateKey,
  );
  fs.writeFileSync(path.join(outDir, "latest.json.sig"), sig.toString("base64"));
}

test("names the portable archive and installer after the release version", () => {
  assert.equal(windowsAssetName("0.2.0", "portable"), "langnext-windows-portable-0.2.0.zip");
  assert.equal(windowsAssetName("0.2.0", "setup"), "langnext-windows-setup-0.2.0.exe");
  assert.throws(() => windowsAssetName("0.2.0", "dmg"), /Expected asset kind/);
  assert.throws(() => windowsAssetName("", "portable"), /version must be a nonempty string/);
});

test("rejects the unversioned portable and setup names", () => {
  const fixture = makeTempFixture();
  try {
    writeValidFixture(fixture);
    fs.renameSync(
      path.join(fixture.outDir, windowsAssetName("0.2.0", "portable")),
      path.join(fixture.outDir, "langnext-portable.zip"),
    );
    assert.throws(
      () => validateArtifacts({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" }),
      /Missing portable archive/,
    );
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("rejects portable and setup artifacts alone without the versioned update archive", () => {
  const fixture = makeTempFixture();
  try {
    writeValidFixture(fixture);
    fs.unlinkSync(path.join(fixture.outDir, "Langnext-0.2.0-windows-x86_64.zip"));
    assert.throws(
      () => validateArtifacts({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" }),
      /Expected exactly one Windows update archive/,
    );
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("rejects tag mismatch and missing updater public key", () => {
  const fixture = makeTempFixture();
  try {
    writeValidFixture(fixture);
    assert.throws(
      () => validateMetadata({ entryDir: fixture.dir, tag: "v0.2.1" }),
      /does not match nsh\.json\.version/,
    );
    const cfg = JSON.parse(fs.readFileSync(path.join(fixture.dir, "nsh.json"), "utf8"));
    delete cfg.updater.publicKey;
    fs.writeFileSync(path.join(fixture.dir, "nsh.json"), JSON.stringify(cfg));
    assert.throws(
      () => validateMetadata({ entryDir: fixture.dir, tag: "v0.2.0" }),
      /updater\.publicKey is missing/,
    );
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("accepts valid signed manifest and rejects tampered archive, url, or signature", () => {
  const fixture = makeTempFixture();
  try {
    writeValidFixture(fixture);
    const ok = validateManifest({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" });
    assert.equal(ok.manifest.version, "0.2.0");

    // Tampered portable bytes fail hash/size verification.
    const portablePath = path.join(fixture.outDir, windowsAssetName("0.2.0", "portable"));
    const original = fs.readFileSync(portablePath);
    fs.writeFileSync(portablePath, Buffer.from("modified-bytes-of-diff"));
    assert.throws(
      () => validateManifest({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" }),
      /does not match portable archive/,
    );
    fs.writeFileSync(portablePath, original);

    // Bad signature fails fail-closed.
    const sigPath = path.join(fixture.outDir, "latest.json.sig");
    const validSig = fs.readFileSync(sigPath, "utf8");
    const flipped = Buffer.from(validSig, "base64");
    flipped[0] ^= 0xff;
    fs.writeFileSync(sigPath, flipped.toString("base64"));
    assert.throws(
      () => validateManifest({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" }),
      /does not match nsh\.json updater\.publicKey/,
    );
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("rejects a manifest that names the updater archive instead of the portable zip", () => {
  const fixture = makeTempFixture();
  try {
    writeValidFixture(fixture);
    const manifestPath = path.join(fixture.outDir, "latest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.platforms["windows-x86_64"].url =
      "https://github.com/pzyyll/langnext-app/releases/download/v0.2.0/Langnext-0.2.0-windows-x86_64.zip";
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
    fs.writeFileSync(manifestPath, manifestBytes);
    const sig = crypto.sign(
      null,
      Buffer.concat([Buffer.from("nsh-updater-manifest\0"), manifestBytes]),
      fixture.privateKey,
    );
    fs.writeFileSync(path.join(fixture.outDir, "latest.json.sig"), sig.toString("base64"));
    assert.throws(
      () => validateManifest({ entryDir: fixture.dir, outDir: fixture.outDir, tag: "v0.2.0" }),
      /does not match expected/,
    );
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});

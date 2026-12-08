import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { pointAtAsset, signManifest, verifyManifest } from "./sign-windows-manifest.mjs";

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64");
  const publicKeyText = publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  return { seed, publicKeyText };
}

test("points the platform entry at the portable zip", () => {
  const manifest = {
    id: "com.langnext",
    version: "1.2.0",
    platforms: {
      "windows-x86_64": { url: "https://example.test/old.zip", sha256: "00", size: 1 },
    },
  };
  const assetBytes = Buffer.from("portable bytes");
  pointAtAsset(manifest, {
    assetName: "langnext-windows-portable-1.2.0.zip",
    assetBytes,
    baseUrl: "https://example.test/releases/download/v1.2.0/",
  });
  const entry = manifest.platforms["windows-x86_64"];
  assert.equal(
    entry.url,
    "https://example.test/releases/download/v1.2.0/langnext-windows-portable-1.2.0.zip",
  );
  assert.equal(entry.sha256, crypto.createHash("sha256").update(assetBytes).digest("hex"));
  assert.equal(entry.size, assetBytes.length);
});

test("signs and verifies with the release key", () => {
  const { seed, publicKeyText } = makeKeyPair();
  const bytes = Buffer.from('{\n  "version": "1.2.0"\n}\n');
  const signature = signManifest(bytes, seed);
  assert.equal(signature.length, 64);
  assert.equal(verifyManifest(bytes, signature, publicKeyText), true);
  assert.equal(verifyManifest(Buffer.from("other bytes"), signature, publicKeyText), false);
  const other = makeKeyPair();
  assert.equal(verifyManifest(bytes, signature, other.publicKeyText), false);
});

test("refuses a manifest without the Windows platform entry", () => {
  assert.throws(
    () =>
      pointAtAsset(
        { platforms: {} },
        { assetName: "a.zip", assetBytes: Buffer.from("x"), baseUrl: "https://example.test" },
      ),
    /has no "windows-x86_64" entry/,
  );
});

test("refuses a key that is not 32 bytes", () => {
  assert.throws(
    () => signManifest(Buffer.from("x"), Buffer.from("short").toString("base64")),
    /must decode to 32 bytes/,
  );
});

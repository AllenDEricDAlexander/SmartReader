import { createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileDigests, fileSize, releaseAssets } from './release-assets.mjs';

const releaseBase = 'https://github.com/AllenDEricDAlexander/SmartReader/releases/download';

function decodeBase64(value, label, expectedSize) {
  const bytes = Buffer.from(value, 'base64');
  if (!value || bytes.toString('base64') !== value ||
      (expectedSize !== undefined && bytes.length !== expectedSize)) {
    throw new Error(`Invalid base64 ${label}`);
  }
  return bytes;
}

function decodePublicKey(value) {
  // Tauri base64-wraps the minisign public key text. Its binary record is
  // the Ed25519 algorithm marker (2 bytes), key ID (8), and public key (32).
  const [comment, encoded, ...rest] = decodeBase64(value, 'updater public key')
    .toString('utf8').trimEnd().split('\n');
  if (!comment.startsWith('untrusted comment: ') || !encoded || rest.length) {
    throw new Error('Invalid minisign public key');
  }
  const bytes = decodeBase64(encoded, 'minisign public key', 42);
  if (bytes.subarray(0, 2).toString('ascii') !== 'Ed') {
    throw new Error('Expected an Ed25519 minisign public key');
  }
  return {
    key: createPublicKey({
      format: 'jwk',
      key: { kty: 'OKP', crv: 'Ed25519', x: bytes.subarray(10).toString('base64url') },
    }),
    keyId: bytes.subarray(2, 10),
  };
}

function verifySignature(assetPath, signatureText, publicKey, version, prehash) {
  // minisign's prehashed signature authenticates the BLAKE2b-512 digest.
  // Its global signature authenticates the raw 64-byte signature and the
  // trusted comment, which Tauri >= 2.12 uses to bind the app version.
  const value = signatureText.replace(/\s/g, '');
  const [untrusted, encoded, trusted, encodedGlobal, ...rest] = decodeBase64(value, 'signature')
    .toString('utf8').trimEnd().split('\n');
  const prefix = 'trusted comment: ';
  if (!untrusted.startsWith('untrusted comment: ') || !encoded ||
      !trusted?.startsWith(prefix) || !encodedGlobal || rest.length) {
    throw new Error(`Invalid minisign signature: ${basename(assetPath)}`);
  }

  const record = decodeBase64(encoded, 'minisign signature', 74);
  const globalSignature = decodeBase64(encodedGlobal, 'minisign global signature', 64);
  const rawSignature = record.subarray(10);
  const trustedComment = trusted.slice(prefix.length);
  if (record.subarray(0, 2).toString('ascii') !== 'ED' ||
      !record.subarray(2, 10).equals(publicKey.keyId) ||
      !verify(null, prehash, publicKey.key, rawSignature) ||
      !verify(null, Buffer.concat([rawSignature, Buffer.from(trustedComment)]), publicKey.key, globalSignature)) {
    throw new Error(`Updater signature verification failed: ${basename(assetPath)}`);
  }

  const [timestamp, file, signedVersion, ...extra] = trustedComment.split('\t');
  if (!/^timestamp:\d+$/.test(timestamp) || file !== `file:${basename(assetPath)}` ||
      signedVersion !== `version:${version}` || extra.length) {
    throw new Error(`Signature file or app version mismatch: ${basename(assetPath)}`);
  }
  return value;
}

export async function prepareManifest({ tag, assetDir, root = process.cwd(), pubDate = new Date() }) {
  const assets = Object.values(releaseAssets(tag)).flat();
  const version = tag.slice(1);
  const config = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  if (config.version !== version || typeof config.plugins?.updater?.pubkey !== 'string') {
    throw new Error('Tauri updater public key or version is missing or does not match the release tag');
  }
  const publicKey = decodePublicKey(config.plugins.updater.pubkey);
  const notes = readFileSync(join(root, 'RELEASE_NOTES.md'), 'utf8');
  if (!notes.trim()) throw new Error('RELEASE_NOTES.md must contain release notes');
  if (Array.from(notes).length > 4096) throw new Error('Release notes exceed the 4096 character display limit');
  const manifest = { version, notes, pub_date: pubDate.toISOString(), platforms: {} };
  const sums = new Map();

  for (const { name, platform } of assets) {
    const path = join(assetDir, name);
    const size = fileSize(path);
    // Match the native updater's in-memory download limit before reading the asset.
    if (platform && size > 256 * 1024 * 1024) throw new Error(`Updater package exceeds 256 MiB: ${name}`);
    const { sha256, prehash } = await fileDigests(path, Boolean(platform));
    sums.set(name, sha256);
    if (platform) {
      const signaturePath = `${path}.sig`;
      fileSize(signaturePath);
      const signature = verifySignature(path, readFileSync(signaturePath, 'utf8'), publicKey, version, prehash);
      manifest.platforms[platform] = { url: `${releaseBase}/${tag}/${name}`, signature, size, sha256 };
    }
  }

  const orderedSums = [...sums.keys()].sort().map((name) => `${sums.get(name)}  ${name}`);
  writeFileSync(join(assetDir, 'SHA256SUMS'), `${orderedSums.join('\n')}\n`);
  writeFileSync(join(assetDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, assetDir] = process.argv.slice(2);
  if (!tag || !assetDir) {
    throw new Error('Usage: bun scripts/release/prepare-manifest.mjs <tag> <asset-dir>');
  }
  await prepareManifest({ tag, assetDir });
  console.log('Verified seven release packages and five updater signatures; wrote SHA256SUMS and latest.json');
}

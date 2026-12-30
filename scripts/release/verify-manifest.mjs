import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareManifest } from './prepare-manifest.mjs';
import { releaseAssets } from './release-assets.mjs';

const tag = 'v9.8.7';
const version = tag.slice(1);
const assets = Object.values(releaseAssets(tag)).flat();
const signedPackage = assets.find(({ platform }) => platform).name;
const encode = (bytes) => Buffer.from(bytes).toString('base64');

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'smartreader-release-'));
  const assetDir = join(root, 'publish-assets');
  mkdirSync(assetDir);
  mkdirSync(join(root, 'src-tauri'));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('fixture1');
  const publicRecord = Buffer.concat([
    Buffer.from('Ed'), keyId, Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url'),
  ]);
  const pubkey = encode(`untrusted comment: fixture key\n${encode(publicRecord)}\n`);
  const configPath = join(root, 'src-tauri/tauri.conf.json');
  writeFileSync(configPath, JSON.stringify({ version, plugins: { updater: { pubkey } } }));
  const notes = 'Fixture release notes\n';
  writeFileSync(join(root, 'RELEASE_NOTES.md'), notes);

  function fixtureSignature(name, signingVersion = version) {
    const data = readFileSync(join(assetDir, name));
    const artifactSignature = sign(null, createHash('blake2b512').update(data).digest(), privateKey);
    const record = Buffer.concat([Buffer.from('ED'), keyId, artifactSignature]);
    const comment = `timestamp:1700000000\tfile:${name}\tversion:${signingVersion}`;
    const commentSignature = sign(null, Buffer.concat([artifactSignature, Buffer.from(comment)]), privateKey);
    return encode(`untrusted comment: fixture signature\n${encode(record)}\ntrusted comment: ${comment}\n${encode(commentSignature)}\n`);
  }

  for (const { name, platform } of assets) {
    writeFileSync(join(assetDir, name), `Test package ${name}\n`);
    if (platform) writeFileSync(join(assetDir, `${name}.sig`), `${fixtureSignature(name)}\n`);
  }
  return { root, assetDir, configPath, notes, fixtureSignature, pubDate: new Date('2026-06-01T00:00:00Z'), tag };
}

async function verifyCase(description, verify) {
  await verify();
  console.log(`PASS ${description}`);
}

await verifyCase('generates the five verified updater targets and checksums for all seven release packages', async () => {
  const fixture = makeFixture();
  try {
    const manifest = await prepareManifest(fixture);
    assert.equal(manifest.version, version);
    assert.equal(manifest.notes, fixture.notes);
    assert.equal(manifest.pub_date, fixture.pubDate.toISOString());
    assert.deepEqual(Object.keys(manifest.platforms).sort(), [
      'darwin-aarch64', 'darwin-x86_64', 'linux-x86_64-deb', 'linux-x86_64-rpm', 'windows-x86_64',
    ]);
    for (const { name, platform } of assets.filter(({ platform }) => platform)) {
      const data = readFileSync(join(fixture.assetDir, name));
      assert.deepEqual(manifest.platforms[platform], {
        url: `https://github.com/AllenDEricDAlexander/SmartReader/releases/download/${tag}/${name}`,
        signature: readFileSync(join(fixture.assetDir, `${name}.sig`), 'utf8').trim(),
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      });
    }
    assert.deepEqual(JSON.parse(readFileSync(join(fixture.assetDir, 'latest.json'), 'utf8')), manifest);
    assert.deepEqual(readFileSync(join(fixture.assetDir, 'SHA256SUMS'), 'utf8').trim().split('\n').map((line) => line.split('  ')[1]),
      assets.map(({ name }) => name).sort());
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

const failures = [
  ['oversized package', ({ assetDir }) => truncateSync(join(assetDir, signedPackage), 256 * 1024 * 1024 + 1), /exceeds 256 MiB/],
  ['oversized release notes', ({ root }) => writeFileSync(join(root, 'RELEASE_NOTES.md'), '书'.repeat(4097)), /4096 character/],
  ['tampered package', ({ assetDir }) => writeFileSync(join(assetDir, signedPackage), 'tampered'), /signature verification failed/],
  ['missing package', ({ assetDir }) => unlinkSync(join(assetDir, signedPackage)), /ENOENT/],
  ['malformed outer signature', ({ assetDir }) => writeFileSync(join(assetDir, `${signedPackage}.sig`), 'not base64!'), /Invalid base64/],
  ['valid signature for another version', ({ assetDir, fixtureSignature }) => {
    writeFileSync(join(assetDir, `${signedPackage}.sig`), fixtureSignature(signedPackage, '9.8.6'));
  }, /Signature file or app version mismatch/],
  ['tampered trusted comment', ({ assetDir, fixtureSignature }) => {
    const signature = Buffer.from(fixtureSignature(signedPackage), 'base64').toString('utf8');
    writeFileSync(join(assetDir, `${signedPackage}.sig`), encode(signature.replace('timestamp:1700000000', 'timestamp:1700000001')));
  }, /signature verification failed/],
  ['wrong public key', ({ configPath }) => {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const key = Buffer.from(config.plugins.updater.pubkey, 'base64').toString('utf8').trimEnd().split('\n');
    const record = Buffer.from(key[1], 'base64');
    const { publicKey } = generateKeyPairSync('ed25519');
    Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').copy(record, 10);
    config.plugins.updater.pubkey = encode(`${key[0]}\n${encode(record)}\n`);
    writeFileSync(configPath, JSON.stringify(config));
  }, /signature verification failed/],
  ['invalid tag', (fixture) => { fixture.tag = 'v09.8.7'; }, /Expected a release tag/],
];

for (const [description, corrupt, expected] of failures) {
  await verifyCase(`rejects ${description} before creating a manifest`, async () => {
    const fixture = makeFixture();
    try {
      corrupt(fixture);
      await assert.rejects(prepareManifest(fixture), expected);
      assert.throws(() => readFileSync(join(fixture.assetDir, 'latest.json')), /ENOENT/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
}

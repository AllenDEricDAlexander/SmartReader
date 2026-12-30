import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { join } from 'node:path';

export function releaseAssets(tag) {
  if (typeof tag !== 'string' || tag !== tag.trim() ||
      !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag)) {
    throw new Error('Expected a release tag of the form vMAJOR.MINOR.PATCH');
  }
  const prefix = `SmartReader_${tag}`;
  return {
    'macos-arm64': [
      { name: `${prefix}_aarch64.dmg` },
      { name: `${prefix}_aarch64.app.tar.gz`, platform: 'darwin-aarch64' },
    ],
    'macos-intel': [
      { name: `${prefix}_x86_64.dmg` },
      { name: `${prefix}_x86_64.app.tar.gz`, platform: 'darwin-x86_64' },
    ],
    'windows-x64': [{ name: `${prefix}_windows_x64-setup.exe`, platform: 'windows-x86_64' }],
    'linux-x64': [
      { name: `${prefix}_linux_amd64.deb`, platform: 'linux-x86_64-deb' },
      { name: `${prefix}_linux_x86_64.rpm`, platform: 'linux-x86_64-rpm' },
    ],
  };
}

export function fileSize(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error(`Expected a non-empty regular file: ${path}`);
  }
  return stat.size;
}

export async function fileDigests(path, signed = false) {
  const sha256 = createHash('sha256');
  const blake2b = signed ? createHash('blake2b512') : undefined;
  for await (const chunk of createReadStream(path)) {
    sha256.update(chunk);
    blake2b?.update(chunk);
  }
  return { sha256: sha256.digest('hex'), prehash: blake2b?.digest() };
}

export async function checksums(dir, files) {
  const lines = [];
  for (const name of [...files].sort()) {
    const path = join(dir, name);
    fileSize(path);
    const { sha256 } = await fileDigests(path);
    lines.push(`${sha256}  ${name}`);
  }
  return `${lines.join('\n')}\n`;
}

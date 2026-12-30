import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { checksums, releaseAssets } from './release-assets.mjs';

const [tag, artifactDir, outputDir] = process.argv.slice(2);
if (!tag || !artifactDir || !outputDir) {
  throw new Error('Usage: bun scripts/release/collect-assets.mjs <tag> <artifact-dir> <output-dir>');
}

const groups = releaseAssets(tag);
const expectedFiles = Object.entries(groups).flatMap(([platform, assets]) => [
  `SHA256SUMS.${platform}`,
  ...assets.map(({ name }) => name),
]);
const actualFiles = readdirSync(artifactDir).sort();
if (actualFiles.join('\n') !== expectedFiles.sort().join('\n')) {
  throw new Error('Downloaded artifact inventory does not match the release matrix');
}

for (const [platform, assets] of Object.entries(groups)) {
  const actual = readFileSync(join(artifactDir, `SHA256SUMS.${platform}`), 'utf8');
  if (actual !== await checksums(artifactDir, assets.map(({ name }) => name))) {
    throw new Error(`Artifact checksums do not match the ${platform} build`);
  }
}

mkdirSync(outputDir);
for (const { name } of Object.values(groups).flat()) {
  copyFileSync(join(artifactDir, name), join(outputDir, name), constants.COPYFILE_EXCL);
}

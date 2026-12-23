import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import versionTools from '../electron/version.js';

const { compareVersions, normalizeTag, parseVersion } = versionTools;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function decideRelease(version, releases, force = false) {
  if (!parseVersion(version)) throw new Error(`Invalid package version: ${version}`);
  const published = releases.filter((release) => !release.draft && !release.prerelease);
  const normalized = published.map((release) => ({ ...release, version: normalizeTag(release.tag_name || release.tagName) }))
    .filter((release) => release.version).sort((a, b) => compareVersions(b.version, a.version));
  const latest = normalized[0]?.version || null;
  const exact = normalized.find((release) => release.version === version);
  if (force) return { shouldBuild: true, latest, reason: exact ? 'forced-existing-release' : 'forced' };
  if (exact) return { shouldBuild: false, latest, reason: 'already-published' };
  if (latest && compareVersions(version, latest) < 0) return { shouldBuild: false, latest, reason: 'older-than-latest' };
  return { shouldBuild: true, latest, reason: latest ? 'newer-than-latest' : 'no-published-release' };
}

function getReleases(repository) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const raw = execFileSync('gh', ['api', '--paginate', '--jq', '.[] | [.tag_name, .draft, .prerelease] | @tsv', `repos/${repository}/releases?per_page=100`], { encoding: 'utf8' });
  return raw.trim() ? raw.trim().split('\n').map((line) => {
    const [tag_name, draft, prerelease] = line.split('\t');
    return { tag_name, draft: draft === 'true', prerelease: prerelease === 'true' };
  }) : [];
}

function main() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Windows releases require a stable x.y.z version');
  const repository = process.env.GITHUB_REPOSITORY || 'karoangus/Taghvim';
  const force = process.env.FORCE === 'true';
  const result = decideRelease(version, getReleases(repository), force);
  const outputs = { version, tag: `v${version}`, should_build: String(result.shouldBuild), latest: result.latest || 'none', reason: result.reason };
  for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

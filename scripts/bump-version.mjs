import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import updateTools from '../electron/update.js';
import versionTools from '../electron/version.js';

const { downloadUrl } = updateTools;
const { compareVersions } = versionTools;
const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const knownFiles = ['package.json', 'package-lock.json', 'README.md', 'update-manifest.json', 'app/index.html', 'index.html', 'offline.html', 'app-version.json', 'sw.js', 'manifest.json', 'manifest.webmanifest', 'icon.svg'];

function list(directory, root) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? list(path, root) : entry.isFile() ? [relative(root, path).split('\\').join('/')] : [];
  });
}

function snapshot(root) {
  const paths = [...new Set([...knownFiles, ...['assets', 'css', 'js'].flatMap((entry) => list(join(root, entry), root))])];
  return new Map(paths.filter((file) => existsSync(join(root, file))).map((file) => [file, readFileSync(join(root, file)).toString('base64')]));
}

function changes(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).sort();
}

function read(root, file) { return readFileSync(join(root, file), 'utf8'); }
function write(root, file, value) {
  if (read(root, file) !== value) writeFileSync(join(root, file), value);
}
function json(root, file, mutate) {
  const value = JSON.parse(read(root, file));
  const original = JSON.stringify(value);
  mutate(value);
  if (JSON.stringify(value) !== original) write(root, file, `${JSON.stringify(value, null, 2)}\n`);
}

function historyLine(readme, version, cacheName) {
  const lines = readme.split('\n');
  const index = lines.findIndex((line) => line.startsWith(`- **${version}**`));
  if (index < 0) return readme;
  const base = lines[index].replace(/\s*`CACHE_NAME`: `[^`]+`\.?$/, '').replace(/\s+$/, '');
  lines[index] = cacheName ? `${base} \`CACHE_NAME\`: \`${cacheName}\`.` : base;
  return lines.join('\n');
}

function updateReadme(readme, version, notes) {
  let value = readme.replace(/(badge\/version-)[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(-282549)/, `$1${version}$2`);
  if (!value.split('\n').some((line) => line.startsWith(`- **${version}**`))) {
    const heading = '## تاریخچه نسخه‌ها';
    if (!value.includes(heading)) throw new Error('README version history heading is missing');
    const description = notes || 'به‌روزرسانی تقویم.';
    value = value.replace(heading, `${heading}\n\n- **${version}** — ${description}`);
  }
  return value;
}

export function bumpVersion(root, target, { build = true, notes, notesEn } = {}) {
  if (!versionPattern.test(target)) throw new Error('Use a stable semantic version such as 1.6.1');
  const before = snapshot(root);
  const packageJson = JSON.parse(read(root, 'package.json'));
  const current = packageJson.version;
  if (!versionPattern.test(current)) throw new Error(`Invalid current package version: ${current}`);
  if (compareVersions(target, current) < 0) throw new Error(`Refusing to downgrade ${current} to ${target}`);

  json(root, 'package.json', (value) => { value.version = target; });
  json(root, 'package-lock.json', (value) => {
    value.version = target;
    if (value.packages?.['']) value.packages[''].version = target;
  });
  json(root, 'update-manifest.json', (value) => {
    value.version = target;
    value.url = downloadUrl(target);
    value.downloadUrl = downloadUrl(target);
    if (notes) value.notes = notes;
    if (notesEn) value.notes_en = notesEn;
  });
  write(root, 'app/index.html', read(root, 'app/index.html').replace(/(\?v=)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g, `$1${target}`));
  const manifest = JSON.parse(read(root, 'update-manifest.json'));
  write(root, 'README.md', updateReadme(read(root, 'README.md'), target, manifest.notes));
  if (existsSync(join(root, 'app-version.json'))) json(root, 'app-version.json', (value) => { value.version = target; });

  if (build) {
    const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(command, ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    if (result.status !== 0) throw new Error(`The production build failed (${result.status ?? result.error?.message ?? 'unknown'}).`);
    const worker = read(root, 'sw.js');
    const cacheName = worker.match(/const CACHE_NAME = '([^']+)'/)?.[1];
    if (!cacheName || !cacheName.startsWith(`taghvim-v${target}-`)) throw new Error('The production service-worker cache name did not match the new version');
    write(root, 'README.md', historyLine(read(root, 'README.md'), target, cacheName));
  }

  return changes(before, snapshot(root));
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.length === 0) {
    console.log('Usage: npm run bump-version -- 1.6.1 [--notes "Persian notes"] [--notes-en "English notes"]');
    return;
  }
  const target = args[0];
  const value = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  if (args.some((arg) => arg.startsWith('--') && !['--notes', '--notes-en', '--no-build'].includes(arg))) throw new Error('Unknown option');
  const changed = bumpVersion(rootDir, target, { build: !args.includes('--no-build'), notes: value('--notes'), notesEn: value('--notes-en') });
  console.log(`\nVersion ${target} synchronized. Changed files:`);
  if (!changed.length) console.log('- (none)');
  for (const file of changed) console.log(`- ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

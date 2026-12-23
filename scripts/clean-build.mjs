import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const entry of ['assets', 'sw.js', 'manifest.json', 'manifest.webmanifest', 'icon.svg', 'index.html', 'offline.html', 'app-version.json', 'css', 'js', 'audio', 'sound', 'sounds', 'icons']) {
  rmSync(join(root, entry), { recursive: true, force: true });
}

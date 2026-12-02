import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const EXCLUDED_DIRS = new Set(['scripts', 'test', 'node_modules', '.git', 'devices', '.verysync']);
const EXCLUDED_FILES = new Set(['manifest.json', 'CHANGELOG.md']);
const EXCLUDED_EXT = new Set(['.tmplugin', '.zip', '.log']);

function walk(directory, prefix = '') {
  const entries = [];
  for (const name of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${name.name}` : name.name;
    // Repository-only metadata (dotfiles, .github, …) and relay output never ship in the plugin.
    if (name.name.startsWith('.')) continue;
    if (name.isDirectory()) {
      if (EXCLUDED_DIRS.has(name.name)) continue;
      entries.push(...walk(path.join(directory, name.name), relative));
    } else if (name.isFile()) {
      if (EXCLUDED_FILES.has(relative)) continue;
      if (EXCLUDED_EXT.has(path.extname(name.name).toLowerCase())) continue;
      entries.push(relative.split(path.sep).join('/'));
    }
  }
  return entries;
}

const files = walk(root).sort((a, b) => a.localeCompare(b));
manifest.files = files;
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`manifest.json: ${files.length} files`);
for (const file of files) console.log(`  ${file}`);

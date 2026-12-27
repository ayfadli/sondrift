/**
 * Collects the licenses of everything that ends up in the app, for the page about it.
 * Run `npm run licenses` after the dependencies have changed.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const here = import.meta.dirname;
const cargo = (...args) =>
  execFileSync('cargo', args, { cwd: here, encoding: 'utf8', maxBuffer: 1 << 28 });

const texts = [];
const numbers = new Map();
/** Numbers of the license texts in a folder. The same text is only kept once. */
function textsIn(folder) {
  const names = readdirSync(folder).filter((n) => /^(licen[cs]e|copying|notice|ofl)/i.test(n));
  return names.sort().flatMap((name) => {
    try {
      const text = readFileSync(join(folder, name), 'utf8').replace(/\r/g, '').trim();
      if (!numbers.has(text)) numbers.set(text, texts.push(text) - 1);
      return [numbers.get(text)];
    } catch {
      return []; // A folder.
    }
  });
}

// Crates that are linked into the app on macOS or Windows, without tools that only help to build it.
const used = new Set();
for (const target of ['aarch64-apple-darwin', 'x86_64-pc-windows-msvc']) {
  const list = cargo(
    'tree', '-p', 'sondrift-desktop', '-e', 'normal,no-proc-macro', '--prefix', 'none',
    '--locked', '--target', target, '--format', '{p}',
  );
  for (const line of list.split('\n')) used.add(line.split(' ').slice(0, 2).join(' '));
}
const { packages } = JSON.parse(cargo('metadata', '--format-version', '1', '--locked'));
const rust = packages
  .filter((p) => p.source && used.has(`${p.name} v${p.version}`))
  .map((p) => ({
    name: p.name,
    version: p.version,
    license: p.license ?? 'see text',
    url: p.repository,
    texts: textsIn(dirname(p.manifest_path)),
  }));

const page = [];
const { dependencies } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const queue = Object.keys(dependencies);
for (const name of queue) {
  const folder = join(here, 'node_modules', name);
  const about = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  for (const next of Object.keys(about.dependencies ?? {})) if (!queue.includes(next)) queue.push(next);
  const url = typeof about.repository === 'string' ? about.repository : about.repository?.url;
  page.push({
    name,
    version: about.version,
    license: about.license,
    url: url?.replace(/^git\+/, '').replace(/\.git$/, '') ?? null,
    texts: existsSync(folder) ? textsIn(folder) : [],
  });
}

// The network is compiled into the app.
page.push({
  name: 'DPDFNet-2 48 kHz',
  version: 'dd6818d00f',
  license: 'Apache-2.0',
  url: 'https://huggingface.co/Ceva-IP/DPDFNet',
  texts: textsIn(join(here, '../models/dpdfnet')),
});

const byName = (a, b) => a.name.localeCompare(b.name);
const all = { rust: rust.sort(byName), page: page.sort(byName), texts };
writeFileSync(join(here, 'src/about/licenses.json'), JSON.stringify(all));
const without = [...rust, ...page].filter((p) => !p.texts.length).map((p) => p.name);
console.log(`${rust.length} crates, ${page.length} packages, ${texts.length} texts.`);
console.log(`Without a text of their own: ${without.join(', ') || 'none'}`);

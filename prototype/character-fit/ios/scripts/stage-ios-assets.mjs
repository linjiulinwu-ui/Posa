import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ios = fileURLToPath(new URL('../', import.meta.url));
const source = path.resolve(ios, '..');
const release = JSON.parse(fs.readFileSync(path.join(source, 'version.json'), 'utf8'));
const output = path.resolve(process.argv[2] || path.join(ios, 'generated/PosaWeb'));
const page = path.join(source, process.env.POSA_HTML_OUTPUT || `posa-${release.version}.html`);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.ok(fs.existsSync(page), 'Build the shared Posa release page before staging iOS.');
const bytes = fs.readFileSync(page);
assert.ok(bytes.includes(Buffer.from(release.buildId)), 'Shared page does not match version.json.');
const entries = new Map([['index.html', page]]);
const registry = JSON.parse(fs.readFileSync(path.join(source, 'models/registry.json'), 'utf8'));
for (const model of registry.models.filter(model => model.ship)) {
  const filename = path.basename(model.assetPath);
  entries.set('models/' + filename, path.join(source, 'models', filename));
}
for (const file of ['index.html','studio.css','studio.mjs','pose-matching.mjs','pose-index.json','reference-analysis.mjs',
  'photo-analysis.mjs','analysis-worker.js','analysis-summary.mjs']) {
  entries.set('studio/' + file, path.join(source, 'studio', file));
}
const vendor = path.join(source, 'studio/vendor');
const manifest = JSON.parse(fs.readFileSync(path.join(vendor, 'manifest.json'), 'utf8'));
for (const item of manifest.files) {
  const file = path.resolve(vendor, item.file);
  assert.ok(file.startsWith(vendor + path.sep), 'Invalid vision asset path');
  const data = fs.readFileSync(file);
  assert.equal(data.length, item.bytes, item.file);
  assert.equal(hash(data), item.sha256, item.file);
}
// Preserve the whole vendor directory, including licenses and runtime files.
for (const file of fs.readdirSync(vendor, { recursive: true })) {
  const sourceFile = path.join(vendor, file);
  if (fs.statSync(sourceFile).isFile()) entries.set('studio/vendor/' + file.split(path.sep).join('/'), sourceFile);
}
for (const [destination, original] of entries) {
  const staged = path.join(output, destination);
  fs.mkdirSync(path.dirname(staged), { recursive: true });
  fs.copyFileSync(original, staged);
}
console.log(`iOS ${release.version}: staged ${entries.size} files (${registry.models.filter(model => model.ship).length} external GLBs), index SHA-256 ${hash(bytes)}`);

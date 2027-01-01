/* global process, console, URL, Buffer */
import fs from 'node:fs';
import path from 'node:path';
const [src, name] = process.argv.slice(2);
if (!src || !name) {
  console.error('usage: node save-shot.mjs <captureScreenshot.json> <name.png>');
  process.exit(1);
}
const out = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), name);
const data = JSON.parse(fs.readFileSync(src, 'utf8')).data;
fs.writeFileSync(out, Buffer.from(data, 'base64'));
console.log(out);

import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

// A source-only checkout needs no build. Use a page bundle only when all its
// inputs still match, including CSS imports, vendor modules and generated data.
export function createFastPages(root, readManifest) {
  const versions = new Map(), pages = new WeakMap();
  async function matches(name, expected) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.includes('..')) return false;
    const file = path.join(root, name);
    const stat = await fs.stat(file);
    const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs].join('-');
    let cached = versions.get(file);
    if (cached?.stamp !== stamp) {
      const digest = fs.readFile(file).then(bytes=>createHash('sha256').update(bytes).digest('hex'));
      cached = {stamp,digest};
      versions.set(file,cached);
      if (versions.size > 256) versions.delete(versions.keys().next().value);
      digest.catch(()=>{if (versions.get(file) === cached) versions.delete(file);});
    }
    return await cached.digest === expected;
  }
  async function check(page, item) {
    if (!item.inputs?.[page]) return false;
    const inputs = Object.entries(item.inputs);
    for (const [name,ext] of [[item.script,'js'],[item.style,'css'],[item.file,'html']]) {
      if (!/^data\/fast\/[a-f0-9]{64}\.(js|css|html)$/.test(name) || !name.endsWith('.'+ext)) return false;
      inputs.push([name, path.basename(name,'.'+ext)]);
    }
    return (await Promise.all(inputs.map(([name,digest])=>matches(name,digest)))).every(Boolean);
  }
  return async file => {
    const page = path.relative(root,file);
    if (!/^(index|tasks|factory|streets|map)\.html$/.test(page)) return file;
    try {
      const manifest = await readManifest(path.join(root,'data/fast/pages.json'));
      const item = manifest.pages?.[page];
      if (manifest.version !== 1 || !item) return file;
      let cached = pages.get(item);
      if (!cached || cached.until < Date.now()) {
        cached = {until:Date.now()+2000, valid:check(page,item)};
        pages.set(item,cached);
      }
      if (await cached.valid) return path.join(root,item.file);
    } catch { /* Missing or stale builds use the ordinary module graph. */ }
    return file;
  };
}

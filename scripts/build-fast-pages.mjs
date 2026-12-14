import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import {build} from 'esbuild';

const root = path.resolve(import.meta.dirname, '../site');
const output = path.join(root, 'data/fast');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => fs.readFile(path.join(root, name));
await fs.mkdir(output, {recursive:true});
const pages = {};
const shared = new Map();
async function asset(bytes, ext) {
  const file = 'data/fast/' + hash(bytes) + '.' + ext;
  if (!shared.has(file)) {
    const packed = brotliCompressSync(bytes, {params:{[constants.BROTLI_PARAM_QUALITY]:9}});
    for (const [suffix, data] of [['',bytes],['.br',packed],['.gz',gzipSync(bytes)]]) {
      await fs.writeFile(path.join(root, file + suffix), data);
    }
    shared.set(file, packed.length);
  }
  return file;
}

const compiled = new Map();
function bundle(files, loader) {
  const key = files.join(',');
  if (!compiled.has(key)) compiled.set(key, build({
    absWorkingDir:root, write:false, bundle:true, minify:true, metafile:true,
    platform:'browser', format:'esm', target:'es2022', legalComments:'inline',
    alias:{three:path.join(root, 'vendor/three.module.js')},
    // Workers and stylesheets referenced from modules remain at the site root.
    define:{'import.meta.url':'document.baseURI'},
    external:['*.webp'],
    stdin:{resolveDir:root, loader, contents:files.map(name =>
      (loader === 'css' ? '@import ' : 'import ') + JSON.stringify('./' + name) + ';').join('\n')}
  }));
  return compiled.get(key);
}

for (const page of ['index.html','tasks.html','factory.html','streets.html','map.html']) {
  const original = await read(page);
  const inputs = {[page]:hash(original)};
  const styles = [], scripts = [];
  let html = original.toString().replace(/<link rel="stylesheet" href="([\w.-]+\.css)">/g, (_, name) => {
    styles.push(name); return '';
  }).replace(/<script type="module" src="([\w.-]+\.js)"><\/script>/g, (_, name) => {
    scripts.push(name); return '';
  });
  if (!styles.length || !scripts.length) throw Error('Missing page entries: '+page);
  const [js, css] = await Promise.all([bundle(scripts,'js'), bundle(styles,'css')]);
  for (const name of new Set([...Object.keys(js.metafile.inputs),...Object.keys(css.metafile.inputs)])) {
    if (name !== '<stdin>') inputs[name] = hash(await read(name));
  }
  const script = await asset(js.outputFiles[0].contents,'js');
  const style = await asset(Buffer.from(css.outputFiles[0].text.replaceAll('url(skyline.webp)','url(../../skyline.webp)')),'css');
  const head = '<link rel="stylesheet" href="'+style+'">\n  <script type="module" src="'+script+'"></script>';
  html = html.replace('</head>',head+'\n</head>');
  const file = await asset(Buffer.from(html), 'html');
  pages[page] = {file, script, style, inputs};
  console.log(page, scripts.length, styles.length, Object.keys(inputs).length, shared.get(script), shared.get(style));
}
const temp = path.join(output,'pages-'+process.pid+'.tmp');
await fs.writeFile(temp, JSON.stringify({version:1,pages}));
await fs.rename(temp, path.join(output,'pages.json'));

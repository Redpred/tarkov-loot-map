import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync, brotliCompressSync, constants} from 'node:zlib';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {ATLAS_MAPS} from '../site/atlas-maps.js';
import {runtimeInputs, mergeMapData} from '../site/atlas-runtime.js';
import {classifyPointMarker} from '../site/factory-marker-rules.js';
import {compactCandidates, encodeHeightRuns} from './lib/compact-map.mjs';
import {restoreCandidates, decodeFloorFields} from '../site/atlas-compact.js';

const site = path.resolve(import.meta.dirname, '../site');
const output = path.join(site, 'data/fast');
const read = file => fs.readFile(path.join(site, file));
const json = async file => JSON.parse(await read(file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const catalog = await json('data/runtime/manifest.json');
const bosses = await json('data/bosses/manifest.json');
const icons = {entries:{}, items:{}};
for (const file of ['factory/manifest', 'items/manifest', 'items/spt-extras']) {
  const layer = await json('data/icons/' + file + '.json');
  for (const key of ['entries', 'items']) Object.assign(icons[key], layer[key]);
}

async function markerImages(data, id) {
  const boss = await json(bosses.maps[id].file);
  const files = new Set(['other']);
  for (const p of [...data.points, ...boss.points]) {
    files.add(p.kind === 'poi' ? p.icon : classifyPointMarker(p, data, icons).key);
  }
  const images = {};
  for (const key of files) {
    const entry = icons.entries[key];
    if (!entry?.sha256 || images[entry.sha256]) continue;
    const type = {'.webp':'webp', '.png':'png', '.svg':'svg+xml'}[path.extname(entry.file)];
    if (!type || !entry.file.startsWith('data/icons/')) continue;
    const bytes = await read(entry.file);
    assert.equal(hash(bytes), entry.sha256, entry.file);
    images[entry.sha256] = 'data:image/' + type + ';base64,' + bytes.toString('base64');
  }
  return images;
}

async function floorFields(id, inputs) {
  const root = id === 'factory' ? 'images/factory-floors/' : 'images/map-floors/' + id + '/';
  const source = async file => {
    const bytes = await read(root + file);
    inputs[root + file] = hash(bytes);
    return bytes;
  };
  const reg = JSON.parse(await source('registration.json'));
  const layers = [];
  let width, height;
  for (const file of reg.floors?.map(f => f.id + '-height.png') || ['support.png']) {
    const {data, info} = await sharp(await source(file)).raw().toBuffer({resolveWithObject:true});
    width ??= info.width;
    height ??= info.height;
    assert.equal(info.width, width);
    assert.equal(info.height, height);
    layers.push(encodeHeightRuns(data, info.channels, !reg.floors));
  }
  const fields = {width, height, layers};
  await decodeFloorFields(fields, reg.floors);
  return fields;
}

await fs.mkdir(output, {recursive:true});
const manifest = {version:1, maps:{}};
for (const map of Object.values(ATLAS_MAPS)) {
  const id = map.id, original = catalog.maps[id];
  for (const file of runtimeInputs(map)) assert.equal(hash(await read(file)), original.inputs[file], file);
  const raw = await read(original.file);
  assert.equal(hash(raw), original.sha256);
  const value = JSON.parse(raw);
  assert.equal(value.mapId, id);
  const data = mergeMapData(value.loot, value.poi, value.quests);
  const inputs = {...original.inputs};
  const images = await markerImages(data, id);
  const fields = await floorFields(id, inputs);
  const dictionary = compactCandidates(value.loot);
  const body = Buffer.from(JSON.stringify({...value, compact:{version:1, dictionary, fields, images}}));
  restoreCandidates(value.loot, dictionary);
  assert.equal(hash(JSON.stringify(value)), hash(JSON.stringify(JSON.parse(raw))), id);
  const sha256 = hash(body), file = 'data/fast/' + sha256 + '.json';
  const packed = gzipSync(body, {level:7});
  const br = brotliCompressSync(body, {params:{[constants.BROTLI_PARAM_QUALITY]:6}});
  for (const [suffix, bytes] of [['',body],['.gz',packed],['.br',br]]) {
    await fs.writeFile(path.join(site, file + suffix), bytes);
  }
  manifest.maps[id] = {file, sha256, bytes:body.length, inputs, source:original.sha256};
  console.log(id, raw.length, body.length, packed.length, br.length, fields.layers.reduce((n,s)=>n+s.length,0), Object.keys(images).length);
}
const staging = path.join(output, 'manifest-' + process.pid + '.tmp');
await fs.writeFile(staging, JSON.stringify(manifest));
await fs.rename(staging, path.join(output, 'manifest.json'));

import * as THREE from 'three';
import {createFloorTiles} from './factory-floor-tiles.js';

const opacity = 0.24;

function canvas(width, height) {
  const result = document.createElement('canvas');
  result.width = width;
  result.height = height;
  return result;
}

// Each background pixel shows the highest occupied lower floor, including the
// ground. Apply opacity once, after compositing, even where many floors overlap.
export function createFloorContext(reg, layout, floors, plane, scene, directory, invalidate) {
  const aboveGround = floors.slice(floors.findIndex(floor => floor.id === 'first')).map(floor => floor.id);
  const lowerFloors = new Map();
  const levels = layout.levels.slice(0, Math.max(1, layout.levels.length - 1));
  const tiles = {};
  const sources = new Map();
  for (let i = 1; i < aboveGround.length; i++) {
    const selected = aboveGround[i];
    const lower = aboveGround.slice(0, i);
    lowerFloors.set(selected, lower);
    tiles[selected] = {};
    for (const {density} of levels) {
      const byCell = new Map();
      for (const floor of lower) {
        for (const cell of layout.tiles[floor][density]) {
          if (!byCell.has(cell)) byCell.set(cell, []);
          byCell.get(cell).push(floor);
        }
      }
      tiles[selected][density] = [...byCell.keys()];
      sources.set(selected + '/' + density, byCell);
    }
  }
  async function readTile(info, signal) {
    const [selected, density, cell] = info.key.split('/');
    const lower = sources.get(selected + '/' + density).get(cell);
    const image = canvas(info.w * info.density + 2 * layout.gutter, info.h * info.density + 2 * layout.gutter);
    const ctx = image.getContext('2d');
    for (const floor of lower) {
      const response = await fetch(directory + 'tiles/' + floor + '/' + density + '/' + cell + '.webp', {signal});
      if (!response.ok) throw Error('低层背景图块读取失败');
      const bitmap = await createImageBitmap(await response.blob());
      try {
        signal.throwIfAborted();
        if (bitmap.width !== image.width || bitmap.height !== image.height) throw Error('低层背景图块尺寸不符');
        ctx.drawImage(bitmap, 0, 0);
      } finally { bitmap.close(); }
    }
    return createImageBitmap(image, {imageOrientation:'flipY', premultiplyAlpha:'none'});
  }
  const detail = createFloorTiles(reg, {...layout, levels, tiles}, scene, invalidate, directory + 'tiles/', {
    name:'Lower floor tiles', opacity, order:-102, budget:48 * 1024 * 1024, readTile
  });
  const material = new THREE.MeshBasicMaterial({transparent:true, depthWrite:false, opacity});
  const background = new THREE.Mesh(plane.geometry, material);
  background.name = 'Lower floor overview';
  background.renderOrder = -102;
  background.position.copy(plane.position);
  background.visible = false;
  scene.add(background);
  let selected, mini;
  function hide() {
    background.visible = false;
    detail.hide();
  }
  function clear() {
    selected = null;
    mini = null;
    hide();
    material.map?.dispose();
    material.map = null;
    detail.clear();
  }
  // Decoding must not hide the background of the floor still on screen.
  async function readLayers(id, prepare, signal) {
    const lower = lowerFloors.get(id);
    if (!lower || (selected === id && material.map)) return [];
    return Promise.all(lower.map(floor => prepare(floor, signal)));
  }
  function select(id, active, entries) {
    if (selected === id && material.map) return;
    selected = id;
    mini = null;
    hide();
    material.map?.dispose();
    material.map = null;
    if (!entries.length) return;
    const sheet = canvas(active.width, active.height);
    const ctx = sheet.getContext('2d');
    for (const entry of entries) ctx.drawImage(entry.texture.image, 0, 0);
    const texture = new THREE.CanvasTexture(sheet);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.name = lowerFloors.get(id).join('+');
    material.map = texture;
    material.needsUpdate = true;
    mini = canvas(active.width, active.height);
    const miniCtx = mini.getContext('2d');
    miniCtx.globalAlpha = opacity;
    miniCtx.drawImage(sheet, 0, 0);
    miniCtx.globalAlpha = 1;
    miniCtx.drawImage(active, 0, 0);
  }
  function render(camera, width) {
    if (material.map) background.visible = !detail.update(camera, width, selected, material.map);
  }
  return {readLayers, select, render, clear, hide, get minimap() { return mini; }};
}

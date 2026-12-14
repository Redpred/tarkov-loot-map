// The packed records are read-only. Keep duplicate candidates in their original
// order (including repeated entries with the same weight and nested contents).
export function restoreCandidates(loot, dictionary) {
  if (!Array.isArray(dictionary)) throw Error('物资字典无效');
  for (const point of loot.points) {
    if (!point.candidates) continue;
    const list = point.candidates;
    for (let i = 0; i < list.length; i++) {
      const id = list[i];
      if (!Number.isInteger(id) || !dictionary[id]) throw Error('物资候选索引无效');
      list[i] = dictionary[id];
    }
  }
}

// Each pair holds an unsigned run length and one exact height code. Store
// cumulative ends for random access without expanding a full image per floor.
export async function decodeHeightRuns(encoded, size) {
  const compressed = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (!Number.isSafeInteger(size) || size <= 0 || size > 0xffffffff ||
      !bytes.length || bytes.length % 4 || bytes.length / 4 > size) throw Error('楼层数据大小无效');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ends = new Uint32Array(bytes.length / 4), codes = new Uint16Array(ends.length);
  let end = 0, value = 0;
  for (let i = 0; i < ends.length; i++) {
    const length = view.getUint16(i * 2, true);
    if (!length) throw Error('楼层数据段无效');
    ends[i] = end += length;
    value = codes[i] = (value + view.getUint16(bytes.length / 2 + i * 2, true)) & 65535;
  }
  if (end !== size) throw Error('楼层数据尺寸不匹配');
  return p => {
    let lo = 0, hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (p < ends[mid]) hi = mid;
      else lo = mid + 1;
    }
    return codes[lo];
  };
}

export async function decodeFloorFields(fields, floors) {
  const {width, height, layers} = fields;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      layers?.length !== (floors?.length || 1)) throw Error('楼层数量或尺寸无效');
  const values = await Promise.all(layers.map(layer => decodeHeightRuns(layer, width * height)));
  if (floors) return {w:width, h:height, heights:values};
  if (width % 2 || height % 2) throw Error('工厂楼层数据尺寸无效');
  return {w:width/2, h:height/2, samples:values[0]};
}

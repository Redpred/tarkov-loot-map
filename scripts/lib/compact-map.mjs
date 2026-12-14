import {deflateSync} from 'node:zlib';

export function compactCandidates(loot) {
  const ids = new Map(), dictionary = [];
  for (const point of loot.points) {
    if (!point.candidates) continue;
    point.candidates = point.candidates.map(candidate => {
      const key = JSON.stringify(candidate);
      if (!ids.has(key)) {
        ids.set(key, dictionary.length);
        dictionary.push(candidate);
      }
      return ids.get(key);
    });
  }
  return dictionary;
}

export function encodeHeightRuns(data, channels, factory) {
  const parts = [];
  let previous, length = 0;
  for (let i = 0; i < data.length; i += channels) {
    const code = factory ? data[i] : data[i] * 256 + data[i+1];
    if (length && (code !== previous || length === 65535)) {
      parts.push(length, previous);
      length = 0;
    }
    previous = code;
    length++;
  }
  if (length) parts.push(length, previous);
  const bytes = Buffer.alloc(parts.length * 2);
  // Separate counts from deltas so sloping terrain compresses well, too.
  for (let i = 0; i < parts.length; i += 2) {
    bytes.writeUInt16LE(parts[i], i);
    bytes.writeUInt16LE((parts[i+1] - (i ? parts[i-1] : 0)) & 65535, parts.length + i);
  }
  return deflateSync(bytes).toString('base64');
}

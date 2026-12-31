import { elevationAt, type Terrain } from '../../../../../framework/sdk/src/terrain';

// The launcher unwraps RefPack and accepts only uncompressed true-colour TGA.
// Store scanlines top-down, including files whose first pixel is on the right.
export function decodeMapPreview(preview?: ArrayBuffer | null) {
  if (!preview || preview.byteLength < 18) return;
  const src = new Uint8Array(preview);
  const width = src[12] + src[13] * 256;
  const height = src[14] + src[15] * 256;
  const stride = src[16] / 8;
  let offset = 18 + src[0];
  if (
    src[1] !== 0 ||
    src[2] !== 2 ||
    (stride !== 3 && stride !== 4) ||
    !width ||
    width > 1024 ||
    !height ||
    height > 1024 ||
    offset + width * height * stride > src.length
  )
    return;

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = src[17] & 0x20 ? y : height - y - 1;
    for (let x = 0; x < width; x++, offset += stride) {
      const col = src[17] & 0x10 ? width - x - 1 : x;
      const i = (row * width + col) * 4;
      data[i] = src[offset + 2];
      data[i + 1] = src[offset + 1];
      data[i + 2] = src[offset];
      // Like the opaque terrain material, ignore padding in 32-bit previews.
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

// Recordings and demo maps have heights instead of a preview. Sample the same
// shoreline as the SDK, including maps whose last grid cell is only a partial step.
export function terrainPreview(terrain: Terrain) {
  const { columns, rows, elevations, waterHeight } = terrain;
  const size = Math.min(768, Math.max(256, Math.max(columns, rows) * 4));
  const scale = size / Math.max(terrain.width, terrain.height);
  const width = Math.max(1, Math.round(terrain.width * scale));
  const height = Math.max(1, Math.round(terrain.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  const slopes = elevations.map((_, i) => {
    const west = i % columns === 0 ? i : i - 1;
    const east = i % columns === columns - 1 ? i : i + 1;
    const south = i < columns ? i : i - columns;
    const north = i >= elevations.length - columns ? i : i + columns;
    return (elevations[west] - elevations[east] + elevations[north] - elevations[south]) / 450;
  });
  const light = { ...terrain, elevations: slopes };
  let i = 0;
  for (let y = 0; y < height; y++) {
    const point = { x: 0, y: (1 - (y + 0.5) / height) * terrain.height };
    for (let x = 0; x < width; x++, i += 4) {
      point.x = ((x + 0.5) / width) * terrain.width;
      const z = elevationAt(terrain, point)!;
      data[i + 3] = 255;
      if (waterHeight != null && z <= waterHeight) {
        data[i] = 41;
        data[i + 1] = 69;
        data[i + 2] = 68;
      } else {
        const t = Math.max(0, Math.min(1, (z - 170) / 210));
        const high = t * t * (3 - 2 * t);
        const shade = Math.sqrt(1 + Math.max(-0.33, Math.min(0.32, elevationAt(light, point)!)));
        data[i] = (104 + high * 60) * shade;
        data[i + 1] = (119 + high * 52) * shade;
        data[i + 2] = (97 + high * 46) * shade;
      }
    }
  }
  return { width, height, data };
}

// Switching tabs can remount the viewport. Cache by the immutable per-match
// inputs, releasing the bitmap once the corresponding match is no longer held.
const cache = new WeakMap<Terrain | ArrayBuffer, HTMLCanvasElement>();

export function mapBackdrop(terrain?: Terrain, preview?: ArrayBuffer | null) {
  const key = preview ?? terrain;
  if (!key) return;
  const cached = cache.get(key);
  if (cached) return cached;
  const image = decodeMapPreview(preview) ?? (terrain && terrainPreview(terrain));
  if (!image) return;
  const tile = document.createElement('canvas');
  tile.width = image.width;
  tile.height = image.height;
  tile.getContext('2d')!.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  cache.set(key, tile);
  return tile;
}

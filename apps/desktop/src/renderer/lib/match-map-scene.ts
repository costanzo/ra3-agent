import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MOUSE,
  OrthographicCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  TOUCH,
  Vector2,
  Vector3,
  WebGLRenderer,
  MathUtils,
  SRGBColorSpace,
  type DataTexture,
  type Material,
  type Object3D,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import type { Snapshot } from '../../feed';
import type { Snapshot as BotSnapshot } from '../../../../../framework/sdk/src';
import { MOVE_STEP as gridCellSize } from '../../../../../framework/sdk/src/navigation';
import { cellCenter, mapToWorld, type MapBounds } from '../../../../../framework/sdk/src/terrain';

type Terrain = NonNullable<BotSnapshot['terrain']>;
type Grid = NonNullable<BotSnapshot['navigationGrid']>;
type Position = Snapshot['units'][number]['position'];

export function decodeMapPreview(preview: ArrayBuffer | null | undefined): DataTexture | undefined {
  if (!preview) return;
  try {
    const texture = new TGALoader().createDataTexture(preview);
    texture.colorSpace = SRGBColorSpace;
    return texture;
  } catch {
    return undefined;
  }
}

function terrainMesh(terrain: Terrain, texture?: DataTexture) {
  const { columns, rows, step, elevations, width, height } = terrain;
  const vertices = new Float32Array(columns * rows * 3);
  const colors = texture ? undefined : new Float32Array(vertices.length);
  const uvs = texture ? new Float32Array(columns * rows * 2) : undefined;
  const indices: number[] = [];
  const low = new Color('#687761');
  const high = new Color('#a4ab8f');
  const tint = new Color();
  const at = (x: number, y: number) =>
    elevations[MathUtils.clamp(y, 0, rows - 1) * columns + MathUtils.clamp(x, 0, columns - 1)];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const cell = y * columns + x;
      const z = at(x, y);
      const worldX = Math.min(x * step, width);
      const worldY = Math.min(y * step, height);
      vertices.set([worldX, texture ? Math.max(z, terrain.waterHeight ?? z) : z, -worldY], cell * 3);
      if (uvs) uvs.set([worldX / width, worldY / height], cell * 2);
      if (colors) {
        const slope = (at(x - 1, y) - at(x + 1, y) + at(x, y + 1) - at(x, y - 1)) / 450;
        tint.copy(low).lerp(high, MathUtils.smoothstep(z, 170, 380));
        tint.multiplyScalar(1 + MathUtils.clamp(slope, -0.33, 0.32));
        tint.toArray(colors, cell * 3);
      }
      if (y < rows - 1 && x < columns - 1) {
        indices.push(cell, cell + 1, cell + columns, cell + 1, cell + columns + 1, cell + columns);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(vertices, 3));
  if (colors) geometry.setAttribute('color', new BufferAttribute(colors, 3));
  if (uvs) geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return new Mesh(geometry, new MeshBasicMaterial(texture ? { map: texture } : { vertexColors: true }));
}

export function mapSurfaces(bounds: MapBounds, terrain?: Terrain, texture?: DataTexture): Mesh[] {
  const surfaces: Mesh[] = [];
  if (terrain) surfaces.push(terrainMesh(terrain, texture));
  const level = terrain?.waterHeight ?? 0;
  if (!terrain || (!texture && terrain.waterHeight != null)) {
    const floor = new Mesh(
      new PlaneGeometry(bounds.width, bounds.height),
      new MeshBasicMaterial({ color: terrain ? '#294544' : '#354539' }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(bounds.x + bounds.width / 2, level, -bounds.y - bounds.height / 2);
    surfaces.push(floor);
  }
  return surfaces;
}

// Only the visible ground and water can be picked. Grid lines and diagnostics are decoration.
export function pickMapPoint(
  bounds: MapBounds,
  x: number,
  y: number,
  view?: { camera: OrthographicCamera; surfaces: Mesh[] },
) {
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
  if (!view) return mapToWorld(bounds, { x, y });
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(2 * x - 1, 1 - 2 * y), view.camera);
  const hit = ray.intersectObjects(view.surfaces, false)[0];
  if (hit) return { x: hit.point.x, y: -hit.point.z };
}

function addGrid(scene: Scene, bounds: MapBounds, terrain?: Terrain, grid?: Grid): void {
  const level = terrain?.waterHeight ?? 0;
  const { x, y, width, height } = bounds;
  const corners = [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ];
  scene.add(
    new LineLoop(
      new BufferGeometry().setFromPoints(corners.map(([x, y]) => new Vector3(x, level + 1, -y))),
      new LineBasicMaterial({ color: '#62786a' }),
    ),
  );

  if (grid && !terrain) {
    const lines: Vector3[] = [];
    const interval = gridCellSize * 4;
    for (let dx = interval; dx < width; dx += interval)
      lines.push(new Vector3(x + dx, 1, -y), new Vector3(x + dx, 1, -y - height));
    for (let dy = interval; dy < height; dy += interval)
      lines.push(new Vector3(x, 1, -y - dy), new Vector3(x + width, 1, -y - dy));
    scene.add(
      new LineSegments(
        new BufferGeometry().setFromPoints(lines),
        new LineBasicMaterial({ color: '#8bad92', transparent: true, opacity: 0.2 }),
      ),
    );
    const geometry = new BoxGeometry(gridCellSize, 32, gridCellSize);
    const material = new MeshBasicMaterial({ color: '#18281d' });
    grid.rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] !== '#') continue;
        const block = new Mesh(geometry, material);
        const center = cellCenter(grid, { x, y })!;
        block.position.set(center.x, 16, -center.y);
        scene.add(block);
      }
    });
  }
}

export function createMapScene(
  stage: HTMLElement,
  bounds: MapBounds,
  terrain: Terrain | undefined,
  grid: Grid | undefined,
  texture: DataTexture | undefined,
  onCameraChange: () => void,
  controlsElement?: HTMLElement,
) {
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  stage.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.background = new Color('#1d302f');
  const surfaces = mapSurfaces(bounds, terrain, texture);
  scene.add(...surfaces);
  addGrid(scene, bounds, terrain, grid);

  const center = new Vector3(bounds.x + bounds.width / 2, 100, -bounds.y - bounds.height / 2);
  const extent = Math.max(bounds.width, bounds.height);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, extent * 5 + 4096);
  const controls = new OrbitControls(camera, controlsElement ?? renderer.domElement);
  controls.enableRotate = false;
  controls.mouseButtons.LEFT = MOUSE.PAN;
  controls.mouseButtons.RIGHT = MOUSE.PAN;
  controls.touches.ONE = TOUCH.PAN;
  controls.minZoom = 0.6;
  controls.maxZoom = 14;

  let tilted = false;
  const point = new Vector3();

  const draw = () => {
    renderer.render(scene, camera);
    onCameraChange();
  };
  const resize = () => {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return;
    const aspect = width / height;
    const halfHeight = Math.max(bounds.height, bounds.width / aspect) * 0.55;
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    draw();
  };
  const reset = () => {
    camera.zoom = 1;
    controls.target.copy(center);
    camera.position
      .copy(center)
      .add(tilted ? new Vector3(0, extent * 1.1, extent * 0.92) : new Vector3(0, extent * 1.5, 1));
    controls.update();
    resize();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  controls.addEventListener('change', draw);
  reset();

  return {
    reset,
    pick(x: number, y: number) {
      return pickMapPoint(bounds, x, y, { camera, surfaces });
    },
    setTilt(next: boolean) {
      tilted = next;
      reset();
    },
    project({ x, y, z }: Position) {
      point.set(x, Math.max(z, terrain?.waterHeight ?? 0) + 16, -y).project(camera);
      return {
        x: (point.x + 1) / 2,
        y: (1 - point.y) / 2,
      };
    },
    dispose() {
      observer.disconnect();
      controls.dispose();
      const geometries = new Set<BufferGeometry>();
      const materials = new Set<Material>();
      scene.traverse((child: Object3D) => {
        if (child instanceof Mesh || child instanceof LineLoop || child instanceof LineSegments) {
          geometries.add(child.geometry);
          for (const material of [child.material].flat()) materials.add(material);
        }
      });
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

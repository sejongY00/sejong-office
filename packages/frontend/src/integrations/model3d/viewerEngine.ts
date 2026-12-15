import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  BufferGeometry,
  CubeTextureLoader,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  GridHelper,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MathUtils,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Plane,
  PMREMGenerator,
  Points,
  Raycaster,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Sphere,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  DEFAULT_LIGHTING,
  DEFAULT_SECTION,
  type CameraPresetId,
  type LightingSettings,
  type MeasureResult,
  type ProjectionMode,
  type RenderMode,
  type ScenePreset,
  type SectionSettings,
  type UpAxis,
} from './types';

export type ViewerTheme = 'light' | 'dark';

export interface ViewerEngineCallbacks {
  /** A click picked a mesh instance (or empty space, key null). */
  select?: (key: string | null) => void;
  /** Called after each measured point. `result` is set once two points exist. */
  measure?: (result: MeasureResult | null, pointCount: number) => void;
}

interface MeshEntry {
  mesh: Mesh | Points;
  isPoints: boolean;
  original: Material | Material[];
  temp: Material[];
  edges: LineSegments | null;
  key: string | null;
}

interface InstanceUserData {
  originalMeshInstance?: { GetId(): { GetKey(): string } | undefined };
}

const FOV = 45;
const CLICK_MOVE_LIMIT = 5;
const EDGE_ANGLE = 15;
/** EdgesGeometry on multi-million triangle meshes stalls the tab, so skip it there. */
const EDGE_TRIANGLE_LIMIT = 2_000_000;
const HIGHLIGHT_COLOR = 0xffb300;
const DEFAULT_BACKGROUND: Record<ViewerTheme, string> = {
  light: '#f2f2f2',
  dark: '#161a1d',
};
const PLAIN_BACKGROUND = { light: '#ffffff', dark: '#0d1117' };

function keyOf(object: Object3D): string | null {
  const data = object.userData as InstanceUserData;
  return data.originalMeshInstance?.GetId()?.GetKey() ?? null;
}

function isTexture(value: unknown): value is Texture {
  return Boolean(value && (value as Texture).isTexture);
}

function disposeMaterial(material: Material) {
  for (const value of Object.values(material)) {
    if (isTexture(value)) value.dispose();
  }
  material.dispose();
}

function isDarkColor(color: Color) {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b < 0.18;
}

function niceCell(extent: number) {
  const target = Math.max(extent, 1e-6) / 8;
  const power = 10 ** Math.floor(Math.log10(target));
  const mantissa = target / power;
  const step = mantissa < 1.5 ? 1 : mantissa < 3.5 ? 2 : mantissa < 7.5 ? 5 : 10;
  return step * power;
}

export class ThreeModelViewerEngine {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly perspective = new PerspectiveCamera(FOV, 1, 0.01, 1000);
  private readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  private camera: PerspectiveCamera | OrthographicCamera = this.perspective;
  private controls: OrbitControls;
  private readonly pmrem: PMREMGenerator;
  private readonly raycaster = new Raycaster();
  private readonly ambient = new AmbientLight(0xffffff, 0);
  private readonly hemisphere = new HemisphereLight(0xffffff, 0x8a8f98, 0);
  private readonly keyLight = new DirectionalLight(0xffffff, 0);
  private readonly fillLight = new DirectionalLight(0xffffff, 0);

  private content: Object3D | null = null;
  private entries: MeshEntry[] = [];
  private bounds = new Box3();
  private sphere = new Sphere(new Vector3(), 1);
  private width = 1;
  private height = 1;

  private envTarget: WebGLRenderTarget | null = null;
  private envToken = 0;

  private renderMode: RenderMode = 'solid';
  private edgesEnabled = false;
  private tint: string | null = null;
  private selectedKey: string | null = null;
  private hiddenKeys: ReadonlySet<string> = new Set();
  private lighting: LightingSettings = { ...DEFAULT_LIGHTING };
  private theme: ViewerTheme = 'light';
  private customBackground: string | null = null;
  private presetBackground: string | null = null;
  private upAxis: UpAxis = 'y';
  private projection: ProjectionMode = 'perspective';

  private gridVisible = false;
  private grid: Group | null = null;

  private section: SectionSettings = { ...DEFAULT_SECTION };
  private readonly clipPlane = new Plane(new Vector3(-1, 0, 0), 0);
  private readonly clipPlanes = [this.clipPlane];
  private sectionGuide: Group | null = null;
  private readonly edgeMaterial = new LineBasicMaterial({ color: 0x1b1f23 });

  private measureMode = false;
  private measurePoints: Vector3[] = [];
  private measureObjects: Object3D[] = [];

  private spin = false;
  private pauseSpinOnInteraction = true;
  private hovering = false;
  private focused = false;
  private dragging = false;

  private downPoint: Vector2 | null = null;
  private frame = 0;
  private dirty = true;
  private disposed = false;
  private paused = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: ViewerEngineCallbacks = {},
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.pmrem = new PMREMGenerator(this.renderer);

    this.perspective.up.set(0, 1, 0);
    this.orthographic.up.set(0, 1, 0);
    this.perspective.position.set(3, 2.4, 3);
    this.scene.add(this.ambient, this.hemisphere, this.keyLight, this.fillLight);
    this.scene.add(this.keyLight.target, this.fillLight.target);
    this.controls = this.createControls();
    this.applyLighting();
    this.applyBackground();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointerenter', this.onPointerEnter);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('focus', this.onFocus);
    canvas.addEventListener('blur', this.onBlur);

    this.frame = requestAnimationFrame(this.tick);
  }

  // ---- lifecycle -------------------------------------------------------

  resize(width: number, height: number) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.width, this.height, false);
    this.updateCameraAspect();
    this.requestRender();
  }

  requestRender() {
    this.dirty = true;
  }

  /** Stops the render loop while the viewer is hidden (KeepAlive). */
  pause() {
    if (this.paused || this.disposed) return;
    this.paused = true;
    cancelAnimationFrame(this.frame);
  }

  resume() {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    this.dirty = true;
    this.frame = requestAnimationFrame(this.tick);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.envToken += 1;
    const { canvas } = this;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointerenter', this.onPointerEnter);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('focus', this.onFocus);
    canvas.removeEventListener('blur', this.onBlur);
    this.controls.dispose();
    this.clearMeasure(false);
    this.disposeGuide();
    this.disposeGrid();
    this.disposeModel();
    this.edgeMaterial.dispose();
    this.envTarget?.dispose();
    this.envTarget = null;
    this.scene.environment = null;
    this.pmrem.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  // ---- model -----------------------------------------------------------

  /** Mounts a freshly built Object3D (ownership moves to the engine) and replaces any previous model. */
  setModel(object: Object3D | null) {
    this.clearMeasure(true);
    this.disposeModel();
    this.selectedKey = null;
    if (object) {
      this.content = object;
      this.scene.add(object);
      object.updateWorldMatrix(true, true);
      this.entries = [];
      object.traverse((child) => {
        const mesh = child as Mesh | Points;
        const isPoints = Boolean((mesh as Points).isPoints);
        if (!(isPoints || (mesh as Mesh).isMesh) || !mesh.material) return;
        this.entries.push({
          mesh,
          isPoints,
          original: mesh.material,
          temp: [],
          edges: null,
          key: keyOf(mesh),
        });
      });
      this.applyVisibility();
      this.applyAllEntries();
    }
    this.updateBounds();
    this.rebuildGrid();
    this.rebuildGuide();
    this.updateClipPlane();
    this.fitCamera();
  }

  getContent() {
    return this.content;
  }

  /** Model bounds size in model units (x, y, z world axes). */
  getSize() {
    if (!this.content || this.bounds.isEmpty()) return { x: 0, y: 0, z: 0 };
    const size = this.bounds.getSize(new Vector3());
    return { x: size.x, y: size.y, z: size.z };
  }

  private disposeModel() {
    for (const entry of this.entries) {
      this.disposeEdges(entry);
      this.disposeTemp(entry);
      entry.mesh.material = entry.original;
    }
    this.entries = [];
    if (!this.content) return;
    this.scene.remove(this.content);
    this.content.traverse((child) => {
      const object = child as Mesh;
      object.geometry?.dispose();
      const materials = Array.isArray(object.material)
        ? object.material
        : object.material
          ? [object.material]
          : [];
      for (const material of materials) disposeMaterial(material);
    });
    this.content = null;
    this.bounds.makeEmpty();
  }

  private updateBounds() {
    this.bounds.makeEmpty();
    if (this.content) this.bounds.setFromObject(this.content);
    if (this.bounds.isEmpty()) {
      this.sphere.set(new Vector3(), 1);
      return;
    }
    this.bounds.getBoundingSphere(this.sphere);
    if (!(this.sphere.radius > 1e-9)) this.sphere.radius = 1;
  }

  // ---- camera ----------------------------------------------------------

  private createControls() {
    const previous = this.controls;
    const target = previous?.target.clone() ?? new Vector3();
    previous?.dispose();
    const controls = new OrbitControls(this.camera, this.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotateSpeed = 1.5;
    controls.target.copy(target);
    controls.addEventListener('start', () => {
      this.dragging = true;
      this.syncAutoRotate();
    });
    controls.addEventListener('end', () => {
      this.dragging = false;
      this.syncAutoRotate();
    });
    controls.addEventListener('change', () => this.requestRender());
    this.controls = controls;
    this.applyDistanceLimits();
    this.syncAutoRotate();
    return controls;
  }

  private applyDistanceLimits() {
    const radius = this.sphere.radius;
    this.controls.minDistance = radius * 0.02;
    this.controls.maxDistance = radius * 60;
  }

  private updateCameraAspect() {
    const aspect = this.width / this.height;
    this.perspective.aspect = aspect;
    this.perspective.updateProjectionMatrix();
    this.setOrthoFrustum(
      this.orthographic.top - this.orthographic.bottom || 2,
      aspect,
    );
    this.updateNearFar();
  }

  private setOrthoFrustum(viewHeight: number, aspect = this.width / this.height) {
    const halfH = viewHeight / 2;
    const halfW = halfH * aspect;
    this.orthographic.left = -halfW;
    this.orthographic.right = halfW;
    this.orthographic.top = halfH;
    this.orthographic.bottom = -halfH;
    this.orthographic.updateProjectionMatrix();
  }

  private updateNearFar() {
    const radius = this.sphere.radius;
    const distance = this.camera.position.distanceTo(this.sphere.center);
    const near = Math.max(radius * 0.002, distance - radius * 2);
    const far = Math.max(near * 4, distance + radius * 3);
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  private visibleViewHeight() {
    return this.camera === this.orthographic
      ? (this.orthographic.top - this.orthographic.bottom) / this.orthographic.zoom
      : 2 *
          this.camera.position.distanceTo(this.controls.target) *
          Math.tan(MathUtils.degToRad(FOV / 2));
  }

  setProjection(mode: ProjectionMode) {
    if (mode === this.projection) return;
    const target = this.controls.target.clone();
    const direction = this.camera.position.clone().sub(target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 1, 1);
    direction.normalize();
    const viewHeight = this.visibleViewHeight();
    const next = mode === 'orthographic' ? this.orthographic : this.perspective;

    if (mode === 'orthographic') {
      const distance = this.camera.position.distanceTo(target);
      this.orthographic.zoom = 1;
      this.setOrthoFrustum(viewHeight);
      this.orthographic.position.copy(target).addScaledVector(direction, distance);
    } else {
      const distance = viewHeight / (2 * Math.tan(MathUtils.degToRad(FOV / 2)));
      this.perspective.position.copy(target).addScaledVector(direction, distance);
    }
    next.up.copy(this.camera.up);
    next.lookAt(target);
    this.projection = mode;
    this.camera = next;
    this.createControls();
    this.controls.target.copy(target);
    this.controls.update();
    this.updateNearFar();
    this.requestRender();
  }

  setUpAxis(axis: UpAxis) {
    if (axis === this.upAxis) return;
    this.upAxis = axis;
    const up = axis === 'z' ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
    this.perspective.up.copy(up);
    this.orthographic.up.copy(up);
    this.createControls();
    this.rebuildGrid();
    this.setCameraPreset('iso');
  }

  /** Frames the whole model from the current view direction. */
  fitCamera(direction?: Vector3) {
    const dir = (direction ?? this.currentDirection()).clone().normalize();
    const center = this.sphere.center;
    const radius = this.sphere.radius;
    const aspect = this.width / this.height;
    const halfFov = MathUtils.degToRad(FOV / 2);
    const limitingHalfFov = Math.atan(Math.tan(halfFov) * Math.min(1, aspect));
    const distance = (radius / Math.sin(limitingHalfFov)) * 1.08;

    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, distance);
    if (this.camera === this.orthographic) {
      this.orthographic.zoom = 1;
      this.setOrthoFrustum((radius * 2.2) / Math.min(1, aspect));
    }
    this.camera.lookAt(center);
    this.applyDistanceLimits();
    this.controls.update();
    this.updateNearFar();
    this.requestRender();
  }

  private currentDirection() {
    const direction = this.camera.position.clone().sub(this.controls.target);
    if (direction.lengthSq() < 1e-12) return this.presetDirection('iso');
    return direction;
  }

  private presetDirection(preset: CameraPresetId) {
    const z = this.upAxis === 'z';
    // Y-up looks along -Z for the front view; Z-up (CAD) looks along +Y.
    const front = z ? new Vector3(0, -1, 0) : new Vector3(0, 0, 1);
    const right = new Vector3(1, 0, 0);
    const up = z ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
    const nudge = front.clone().multiplyScalar(1e-3);
    switch (preset) {
      case 'front':
        return front;
      case 'back':
        return front.clone().negate();
      case 'right':
        return right;
      case 'left':
        return right.clone().negate();
      case 'top':
        return up.clone().add(nudge);
      case 'bottom':
        return up.clone().negate().add(nudge);
      default:
        return right.clone().add(up).add(front).normalize();
    }
  }

  setCameraPreset(preset: CameraPresetId) {
    this.fitCamera(this.presetDirection(preset));
  }

  // ---- render modes and colour ----------------------------------------

  setRenderMode(mode: RenderMode) {
    if (mode === this.renderMode) return;
    this.renderMode = mode;
    this.applyAllEntries();
  }

  setEdges(enabled: boolean) {
    if (enabled === this.edgesEnabled) return;
    this.edgesEnabled = enabled;
    this.applyAllEntries();
  }

  /** null restores the original material colours. */
  setModelColor(hex: string | null) {
    if (hex === this.tint) return;
    this.tint = hex;
    this.applyAllEntries();
  }

  setBackgroundColor(hex: string | null, theme: ViewerTheme) {
    this.customBackground = hex;
    this.theme = theme;
    this.applyBackground();
    this.rebuildGrid();
    // Only the wireframe colour follows the background, so skip the full material rebuild otherwise.
    if (this.renderMode === 'wireframe') this.applyAllEntries();
  }

  private backgroundHex() {
    return (
      this.customBackground ??
      this.presetBackground ??
      DEFAULT_BACKGROUND[this.theme]
    );
  }

  private applyBackground() {
    const color = new Color(this.backgroundHex());
    this.scene.background = color;
    this.edgeMaterial.color.set(isDarkColor(color) ? 0x05070a : 0x1b1f23);
    this.requestRender();
  }

  private backgroundIsDark() {
    return isDarkColor(new Color(this.backgroundHex()));
  }

  private disposeTemp(entry: MeshEntry) {
    for (const material of entry.temp) material.dispose();
    entry.temp = [];
  }

  private disposeEdges(entry: MeshEntry) {
    if (!entry.edges) return;
    entry.mesh.remove(entry.edges);
    entry.edges.geometry.dispose();
    entry.edges = null;
  }

  private makeMaterial(
    original: Material,
    selected: boolean,
    isPoints = false,
  ): Material {
    const wire = this.renderMode === 'wireframe' && !isPoints;
    let material: Material;
    if (wire) {
      material = new MeshBasicMaterial({
        color: selected
          ? HIGHLIGHT_COLOR
          : (this.tint ?? (this.backgroundIsDark() ? 0xd0d7de : 0x2b3137)),
        wireframe: true,
      });
    } else {
      material = original.clone();
      const tintable = material as MeshStandardMaterial;
      if (this.tint && tintable.color) {
        tintable.color.set(this.tint);
        tintable.map = null;
        tintable.vertexColors = false;
      }
      if (selected) {
        if (tintable.emissive) {
          tintable.emissive.set(HIGHLIGHT_COLOR);
          tintable.emissiveIntensity = 0.55;
        } else if (tintable.color) {
          tintable.color.lerp(new Color(HIGHLIGHT_COLOR), 0.5);
        }
      }
      if (this.renderMode === 'xray' && !isPoints) {
        material.transparent = true;
        material.opacity = 0.28;
        material.depthWrite = false;
        material.side = DoubleSide;
      }
      if (this.edgesEnabled && !isPoints) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = 1;
        material.polygonOffsetUnits = 1;
      }
    }
    if (this.section.enabled) {
      material.clippingPlanes = this.clipPlanes;
      material.clipShadows = true;
      material.side = DoubleSide;
    }
    material.needsUpdate = true;
    return material;
  }

  private applyEntry(entry: MeshEntry) {
    const selected = entry.key !== null && entry.key === this.selectedKey;
    // Point clouds only take the tint and the section plane, never wire/x-ray/edges.
    const solidLike = this.renderMode === 'solid' || entry.isPoints;
    const plain =
      solidLike &&
      !this.tint &&
      !selected &&
      (entry.isPoints || !this.edgesEnabled) &&
      !this.section.enabled;

    this.disposeTemp(entry);
    if (plain) {
      entry.mesh.material = entry.original;
    } else {
      const originals = Array.isArray(entry.original)
        ? entry.original
        : [entry.original];
      entry.temp = originals.map((material) =>
        this.makeMaterial(material, selected, entry.isPoints),
      );
      entry.mesh.material = Array.isArray(entry.original)
        ? entry.temp
        : entry.temp[0];
    }
    this.applyEdges(entry);
  }

  private applyEdges(entry: MeshEntry) {
    if (entry.isPoints) return;
    if (!this.edgesEnabled) {
      this.disposeEdges(entry);
      return;
    }
    if (!entry.edges) {
      const geometry = entry.mesh.geometry;
      const triangles =
        (geometry.getIndex()?.count ?? geometry.getAttribute('position')?.count ?? 0) /
        3;
      if (triangles > EDGE_TRIANGLE_LIMIT || !geometry.getAttribute('position')) {
        return;
      }
      const lines = new LineSegments(
        new EdgesGeometry(geometry, EDGE_ANGLE),
        this.edgeMaterial,
      );
      lines.raycast = () => undefined;
      entry.mesh.add(lines);
      entry.edges = lines;
    }
    entry.edges.visible = this.renderMode !== 'wireframe';
  }

  private applyAllEntries() {
    this.edgeMaterial.clippingPlanes = this.section.enabled ? this.clipPlanes : null;
    for (const entry of this.entries) this.applyEntry(entry);
    this.requestRender();
  }

  // ---- selection and visibility ---------------------------------------

  setHiddenKeys(keys: ReadonlySet<string>) {
    this.hiddenKeys = new Set(keys);
    this.applyVisibility();
  }

  private applyVisibility() {
    this.content?.traverse((object) => {
      const key = keyOf(object);
      if (key) object.visible = !this.hiddenKeys.has(key);
    });
    this.requestRender();
  }

  /** Highlights a mesh instance; does not notify callbacks. */
  selectByKey(key: string | null) {
    if (key === this.selectedKey) return;
    const previous = this.selectedKey;
    this.selectedKey = key;
    for (const entry of this.entries) {
      if (entry.key !== null && (entry.key === previous || entry.key === key)) {
        this.applyEntry(entry);
      }
    }
    this.requestRender();
  }

  // ---- lighting and scene ---------------------------------------------

  setLighting(next: Partial<LightingSettings>) {
    this.lighting = { ...this.lighting, ...next };
    this.applyLighting();
  }

  private applyLighting() {
    // Lights are physically scaled in recent Three.js, so multiply by PI to
    // keep the familiar 0..1 slider range looking natural.
    this.ambient.intensity = this.lighting.ambient * Math.PI;
    this.hemisphere.intensity = this.lighting.hemisphere * Math.PI;
    this.keyLight.intensity = this.lighting.directional * Math.PI;
    this.fillLight.intensity = this.lighting.directional * Math.PI * 0.35;
    this.scene.environmentIntensity = this.lighting.envIntensity;
    this.requestRender();
  }

  async setScenePreset(preset: ScenePreset) {
    const token = ++this.envToken;
    this.presetBackground =
      preset.kind === 'plain-light'
        ? PLAIN_BACKGROUND.light
        : preset.kind === 'plain-dark'
          ? PLAIN_BACKGROUND.dark
          : null;
    this.applyBackground();
    this.rebuildGrid();

    let next: WebGLRenderTarget | null = null;
    if (preset.kind === 'room') {
      const room = new RoomEnvironment();
      next = this.pmrem.fromScene(room, 0.04);
      room.dispose();
    } else if (preset.kind === 'cube' && preset.urls) {
      try {
        const cube = await new CubeTextureLoader().loadAsync([...preset.urls]);
        if (token !== this.envToken || this.disposed) {
          cube.dispose();
          return;
        }
        cube.colorSpace = SRGBColorSpace;
        next = this.pmrem.fromCubemap(cube);
        cube.dispose();
      } catch {
        if (token !== this.envToken || this.disposed) return;
        next = null;
      }
    }
    if (token !== this.envToken || this.disposed) {
      next?.dispose();
      return;
    }
    const previous = this.envTarget;
    this.envTarget = next;
    this.scene.environment = next ? next.texture : null;
    previous?.dispose();
    if (this.renderMode === 'wireframe') this.applyAllEntries();
    this.requestRender();
  }

  // ---- grid ------------------------------------------------------------

  setGridVisible(visible: boolean) {
    this.gridVisible = visible;
    this.rebuildGrid();
  }

  private disposeGrid() {
    if (!this.grid) return;
    this.scene.remove(this.grid);
    this.grid.traverse((object) => {
      const line = object as LineSegments;
      line.geometry?.dispose();
      (line.material as Material | undefined)?.dispose();
    });
    this.grid = null;
  }

  private rebuildGrid() {
    this.disposeGrid();
    if (!this.gridVisible || !this.content || this.bounds.isEmpty()) {
      this.requestRender();
      return;
    }
    const z = this.upAxis === 'z';
    const size = this.bounds.getSize(new Vector3());
    const center = this.bounds.getCenter(new Vector3());
    const horizontal = z ? Math.max(size.x, size.y) : Math.max(size.x, size.z);
    const cell = niceCell(horizontal);
    const cells = Math.max(8, Math.ceil((horizontal * 2.4) / cell / 2) * 2);
    const span = cells * cell;
    const snap = (value: number) => Math.round(value / cell) * cell;
    const dark = this.backgroundIsDark();

    const ground =
      (z ? this.bounds.min.z : this.bounds.min.y) - this.sphere.radius * 0.005;
    const cx = snap(center.x);
    const cy = snap(z ? center.y : center.z);
    const half = span / 2;

    const group = new Group();
    const helper = new GridHelper(
      span,
      cells,
      dark ? 0x6e7681 : 0x8c959f,
      dark ? 0x30363d : 0xd0d7de,
    );
    const lineMaterials = Array.isArray(helper.material)
      ? helper.material
      : [helper.material];
    for (const material of lineMaterials) {
      material.transparent = true;
      material.opacity = 0.85;
      material.depthWrite = false;
    }
    helper.raycast = () => undefined;
    if (z) {
      helper.rotation.x = Math.PI / 2;
      helper.position.set(cx, cy, ground);
    } else {
      helper.position.set(cx, ground, cy);
    }
    group.add(helper);

    // Axis lines pass through the world origin when it lies inside the grid.
    const ox = Math.abs(cx) <= half ? 0 : cx;
    const oy = Math.abs(cy) <= half ? 0 : cy;
    const point = (u: number, v: number) =>
      z ? new Vector3(u, v, ground) : new Vector3(u, ground, v);
    const axisLine = (from: Vector3, to: Vector3, color: number) => {
      const line = new Line(
        new BufferGeometry().setFromPoints([from, to]),
        new LineBasicMaterial({ color, transparent: true, opacity: 0.95 }),
      );
      line.raycast = () => undefined;
      return line;
    };
    group.add(
      axisLine(point(cx - half, oy), point(cx + half, oy), 0xe5534b),
      axisLine(point(ox, cy - half), point(ox, cy + half), z ? 0x3fb950 : 0x388bfd),
    );
    this.grid = group;
    this.scene.add(group);
    this.requestRender();
  }

  // ---- section ---------------------------------------------------------

  setSection(next: Partial<SectionSettings>) {
    const wasEnabled = this.section.enabled;
    this.section = { ...this.section, ...next };
    this.updateClipPlane();
    if (wasEnabled !== this.section.enabled) {
      this.applyAllEntries();
    }
    this.rebuildGuide();
    this.requestRender();
  }

  private axisIndex() {
    return this.section.axis === 'x' ? 0 : this.section.axis === 'y' ? 1 : 2;
  }

  private sectionWorldPosition() {
    const axis = this.axisIndex();
    const min = this.bounds.min.getComponent(axis);
    const max = this.bounds.max.getComponent(axis);
    const t = (MathUtils.clamp(this.section.position, -100, 100) + 100) / 200;
    return min + (max - min) * t;
  }

  private updateClipPlane() {
    const normal = new Vector3();
    normal.setComponent(this.axisIndex(), this.section.flip ? 1 : -1);
    const position = this.bounds.isEmpty() ? 0 : this.sectionWorldPosition();
    // Plane keeps points where normal . p + constant >= 0.
    this.clipPlane.set(normal, -normal.dot(new Vector3().setComponent(this.axisIndex(), position)));
  }

  private disposeGuide() {
    if (!this.sectionGuide) return;
    this.scene.remove(this.sectionGuide);
    this.sectionGuide.traverse((object) => {
      const item = object as Mesh;
      item.geometry?.dispose();
      (item.material as Material | undefined)?.dispose();
    });
    this.sectionGuide = null;
  }

  private rebuildGuide() {
    this.disposeGuide();
    if (!this.section.enabled || !this.content || this.bounds.isEmpty()) {
      this.requestRender();
      return;
    }
    const axis = this.axisIndex();
    const size = this.bounds.getSize(new Vector3());
    const center = this.bounds.getCenter(new Vector3());
    const pad = 1.08;
    const fallback = this.sphere.radius;
    const extent = (index: number) => size.getComponent(index) * pad || fallback;

    const plane = new PlaneGeometry(1, 1);
    const fill = new Mesh(
      plane,
      new MeshBasicMaterial({
        color: 0x4da3ff,
        transparent: true,
        opacity: 0.12,
        side: DoubleSide,
        depthWrite: false,
      }),
    );
    const frame = new LineLoop(
      new BufferGeometry().setAttribute(
        'position',
        new Float32BufferAttribute(
          [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
          3,
        ),
      ),
      new LineBasicMaterial({ color: 0x4da3ff }),
    );
    fill.raycast = () => undefined;
    frame.raycast = () => undefined;

    const group = new Group();
    group.add(fill, frame);
    // PlaneGeometry faces +Z. Turn it so its normal follows the section axis.
    if (axis === 0) {
      group.rotation.y = Math.PI / 2;
      group.scale.set(extent(2), extent(1), 1);
    } else if (axis === 1) {
      group.rotation.x = -Math.PI / 2;
      group.scale.set(extent(0), extent(2), 1);
    } else {
      group.scale.set(extent(0), extent(1), 1);
    }
    group.position.copy(center);
    group.position.setComponent(axis, this.sectionWorldPosition());
    this.sectionGuide = group;
    this.scene.add(group);
    this.requestRender();
  }

  // ---- measure ---------------------------------------------------------

  setMeasureMode(enabled: boolean) {
    this.measureMode = enabled;
    this.canvas.style.cursor = enabled ? 'crosshair' : '';
    if (!enabled) this.clearMeasure(true);
  }

  clearMeasure(notify = true) {
    for (const object of this.measureObjects) {
      this.scene.remove(object);
      const item = object as Mesh;
      item.geometry?.dispose();
      (item.material as Material | undefined)?.dispose();
    }
    this.measureObjects = [];
    const had = this.measurePoints.length > 0;
    this.measurePoints = [];
    if (notify && had) this.callbacks.measure?.(null, 0);
    this.requestRender();
  }

  private addMeasurePoint(point: Vector3) {
    if (this.measurePoints.length >= 2) this.clearMeasure(false);
    this.measurePoints.push(point);
    const radius = Math.max(this.sphere.radius * 0.012, 1e-6);
    const marker = new Mesh(
      new SphereGeometry(radius, 16, 12),
      new MeshBasicMaterial({
        color: this.measurePoints.length === 1 ? 0x388bfd : 0xe5534b,
        depthTest: false,
        transparent: true,
      }),
    );
    marker.position.copy(point);
    marker.renderOrder = 999;
    marker.raycast = () => undefined;
    this.scene.add(marker);
    this.measureObjects.push(marker);

    if (this.measurePoints.length === 2) {
      const [a, b] = this.measurePoints;
      const line = new Line(
        new BufferGeometry().setFromPoints([a, b]),
        new LineBasicMaterial({ color: 0xe5534b, depthTest: false, transparent: true }),
      );
      line.renderOrder = 998;
      line.raycast = () => undefined;
      this.scene.add(line);
      this.measureObjects.push(line);
      this.callbacks.measure?.(
        {
          distance: a.distanceTo(b),
          dx: Math.abs(b.x - a.x),
          dy: Math.abs(b.y - a.y),
          dz: Math.abs(b.z - a.z),
        },
        2,
      );
    } else {
      this.callbacks.measure?.(null, 1);
    }
    this.requestRender();
  }

  // ---- picking ---------------------------------------------------------

  private isDeepVisible(object: Object3D) {
    for (let node: Object3D | null = object; node; node = node.parent) {
      if (!node.visible) return false;
    }
    return true;
  }

  private pick(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes = this.entries
      .filter((entry) => !entry.isPoints)
      .map((entry) => entry.mesh)
      .filter((mesh) => this.isDeepVisible(mesh));
    const hits = this.raycaster.intersectObjects(meshes, false);
    const clipped = this.section.enabled;
    return (
      hits.find(
        (hit) => !clipped || this.clipPlane.distanceToPoint(hit.point) >= 0,
      ) ?? null
    );
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.downPoint = new Vector2(event.clientX, event.clientY);
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    const down = this.downPoint;
    this.downPoint = null;
    if (!down || event.button !== 0) return;
    if (down.distanceTo(new Vector2(event.clientX, event.clientY)) >= CLICK_MOVE_LIMIT) {
      return;
    }
    if (!this.content) return;
    const hit = this.pick(event.clientX, event.clientY);
    if (this.measureMode) {
      if (hit) this.addMeasurePoint(hit.point.clone());
      return;
    }
    const key = hit ? keyOf(hit.object) : null;
    this.selectByKey(key);
    this.callbacks.select?.(key);
  };

  // ---- spin ------------------------------------------------------------

  setSpin(enabled: boolean) {
    this.spin = enabled;
    this.syncAutoRotate();
  }

  setPauseSpinOnInteraction(enabled: boolean) {
    this.pauseSpinOnInteraction = enabled;
    this.syncAutoRotate();
  }

  private syncAutoRotate() {
    const paused =
      this.pauseSpinOnInteraction &&
      (this.hovering || this.focused || this.dragging);
    this.controls.autoRotate = this.spin && !paused;
    this.requestRender();
  }

  private readonly onPointerEnter = () => {
    this.hovering = true;
    this.syncAutoRotate();
  };

  private readonly onPointerLeave = () => {
    this.hovering = false;
    this.syncAutoRotate();
  };

  private readonly onFocus = () => {
    this.focused = true;
    this.syncAutoRotate();
  };

  private readonly onBlur = () => {
    this.focused = false;
    this.syncAutoRotate();
  };

  // ---- output ----------------------------------------------------------

  private renderNow() {
    const cameraDirection = this.camera.position.clone().sub(this.controls.target);
    const distance = Math.max(cameraDirection.length(), 1e-6);
    const toCamera = this.camera.quaternion;
    const offset = (x: number, y: number, z: number) =>
      new Vector3(x, y, z).applyQuaternion(toCamera).multiplyScalar(distance);
    this.keyLight.position.copy(this.controls.target).add(offset(-0.5, 0.8, 0.7));
    this.fillLight.position.copy(this.controls.target).add(offset(0.8, -0.2, 0.4));
    this.keyLight.target.position.copy(this.controls.target);
    this.fillLight.target.position.copy(this.controls.target);
    this.updateNearFar();
    this.renderer.render(this.scene, this.camera);
  }

  private readonly tick = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.tick);
    const moved = this.controls.update();
    if (moved || this.dirty) {
      this.dirty = false;
      this.renderNow();
    }
  };

  /** Renders the current view at up to 2x and returns a PNG data URL. */
  screenshot(): string | null {
    if (this.disposed) return null;
    // Up to 2x, but never past what the GPU can allocate for one texture.
    const longest = Math.max(this.width, this.height);
    const ratio = Math.max(
      1,
      Math.min(2, this.renderer.capabilities.maxTextureSize / longest),
    );
    try {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(this.width, this.height, false);
      this.renderNow();
      return this.canvas.toDataURL('image/png');
    } catch {
      return null;
    } finally {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(this.width, this.height, false);
      this.requestRender();
    }
  }
}

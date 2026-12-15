<script setup lang="ts">
import type { Object3D } from 'three';
import {
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from 'vue';
import type { SystemTheme } from '@/composables/useSystemTheme';
import {
  importErrorMessage,
  meshInstancePropertyGroups,
  modelPropertyGroups,
  OV,
  scenePresetById,
  summarizeModel,
  treeFromModel,
} from '@/integrations/model3d/o3dv';
import {
  createPointCloudFromPly,
  isNoFacesImportError,
  isPlyFileName,
} from '@/integrations/model3d/pointCloudPly';
import { analyzeModelForPrint } from '@/integrations/model3d/printCheck';
import type { ModelPrintReport } from '@/integrations/model3d/printCheck';
import type {
  CameraPresetId,
  LightingSettings,
  MeasureResult,
  ModelPropertyGroup,
  ModelStats,
  ModelTreeNode,
  ProjectionMode,
  RenderMode,
  ScenePresetId,
  SectionSettings,
  UpAxis,
} from '@/integrations/model3d/types';
import { ThreeModelViewerEngine } from '@/integrations/model3d/viewerEngine';

const props = defineProps<{
  files: readonly File[];
  theme: SystemTheme;
  renderMode: RenderMode;
  edges: boolean;
  projection: ProjectionMode;
  upAxis: UpAxis;
  measureMode: boolean;
  hiddenKeys: ReadonlySet<string>;
  hiddenVersion: number;
  selectedKey: string | null;
  modelColor: string | null;
  backgroundColor: string | null;
  scenePreset: ScenePresetId;
  lighting: LightingSettings;
  gridVisible: boolean;
  section: SectionSettings;
  spin: boolean;
}>();

const emit = defineEmits<{
  progress: [value: number, label: string];
  loaded: [
    stats: ModelStats,
    tree: ModelTreeNode,
    modelGroups: ModelPropertyGroup[],
    missingFiles: string[],
    size: { x: number; y: number; z: number },
    pointCloud: boolean,
  ];
  error: [message: string];
  selectMainFile: [fileNames: string[], select: (index: number) => void];
  select: [key: string | null, groups: ModelPropertyGroup[]];
  measure: [result: MeasureResult | null, pointCount: number];
}>();

const host = ref<HTMLElement | null>(null);

let engine: ThreeModelViewerEngine | null = null;
let loader: OV.ThreeModelLoader | null = null;
let model: OV.Model | null = null;
let pointCloudMode = false;
let pointCloudGroups: ModelPropertyGroup[] = [];
let canvas: HTMLCanvasElement | null = null;
let resizeObserver: ResizeObserver | null = null;
let loadSequence = 0;

function resize() {
  if (!engine || !host.value) return;
  engine.resize(host.value.clientWidth, host.value.clientHeight);
}

function selectByKey(key: string | null) {
  engine?.selectByKey(key);
  if (pointCloudMode) {
    emit('select', null, pointCloudGroups);
    return;
  }
  if (!model) {
    emit('select', null, []);
    return;
  }
  const groups = key
    ? meshInstancePropertyGroups(model, key)
    : modelPropertyGroups(model);
  emit('select', key, groups);
}

function mountObject(object: Object3D) {
  if (!engine) return;
  engine.setHiddenKeys(props.hiddenKeys);
  engine.setModel(object);
}

async function loadPointCloudPly(file: File, sequence: number) {
  emit('progress', 0.4, '포인트 클라우드 읽는 중');
  const result = await createPointCloudFromPly(file);
  if (sequence !== loadSequence || !engine) return;
  pointCloudMode = true;
  pointCloudGroups = result.groups;
  model = null;
  mountObject(result.object);
  void nextTick(() => {
    if (sequence !== loadSequence || !engine) return;
    emit('progress', 1, '포인트 클라우드 준비 완료');
    emit(
      'loaded',
      result.stats,
      result.tree,
      result.groups,
      [],
      engine.getSize(),
      true,
    );
    selectByKey(null);
  });
}

async function load(files: readonly File[]) {
  const sequence = ++loadSequence;
  if (!engine) return;
  // A previous load may still be running or waiting on the main-file prompt.
  loader?.Destroy();
  const activeLoader = new OV.ThreeModelLoader();
  loader = activeLoader;
  engine.setModel(null);
  model = null;
  pointCloudMode = false;
  pointCloudGroups = [];
  if (!files.length) return;

  const inputFiles = OV.InputFilesFromFileObjects([...files]);
  const settings = new OV.ImportSettings();

  activeLoader.LoadModel(inputFiles, settings, {
    onLoadStart: () => emit('progress', 0.05, '모델 준비 중'),
    onFileListProgress: (current: number, total: number) => {
      emit('progress', total ? (current / total) * 0.35 : 0.2, `파일 ${current}/${total}`);
    },
    onFileLoadProgress: (current: number, total: number) => {
      emit(
        'progress',
        0.35 + (total ? (current / total) * 0.25 : 0.1),
        `읽는 중 ${current}/${total}`,
      );
    },
    onImportStart: () => emit('progress', 0.65, '가져오는 중'),
    onSelectMainFile: (fileNames: string[], selectFile: (index: number) => void) => {
      emit('selectMainFile', fileNames, selectFile);
    },
    onVisualizationStart: () => emit('progress', 0.8, '시각화 중'),
    onTextureLoaded: () => engine?.requestRender(),
    onModelFinished: (importResult: OV.ImportResult, threeObject: unknown) => {
      if (sequence !== loadSequence || !engine) return;
      pointCloudMode = false;
      pointCloudGroups = [];
      model = importResult.model;
      mountObject(threeObject as Object3D);
      void nextTick(() => {
        if (sequence !== loadSequence || !engine) return;
        emit('progress', 1, '모델 준비 완료');
        emit(
          'loaded',
          summarizeModel(importResult.model),
          treeFromModel(importResult.model),
          modelPropertyGroups(importResult.model),
          importResult.missingFiles ?? [],
          engine.getSize(),
          false,
        );
        selectByKey(null);
      });
    },
    onLoadError: (importError: OV.ImportError) => {
      if (sequence !== loadSequence) return;
      const message = importErrorMessage(importError);
      const ply = files.find((file) => isPlyFileName(file.name));
      if (ply && isNoFacesImportError(message)) {
        void loadPointCloudPly(ply, sequence).catch((reason) => {
          if (sequence !== loadSequence) return;
          emit(
            'error',
            reason instanceof Error
              ? reason.message
              : '포인트 클라우드 PLY를 열지 못했습니다.',
          );
        });
        return;
      }
      emit('error', message);
    },
  });
}

function fitCamera() {
  engine?.fitCamera();
}

function resetView() {
  engine?.setCameraPreset('iso');
}

function setCameraPreset(preset: CameraPresetId) {
  engine?.setCameraPreset(preset);
}

function clearMeasure() {
  engine?.clearMeasure();
}

function screenshot() {
  return engine?.screenshot() ?? null;
}

function getModel() {
  return model;
}

function analyzePrint(): ModelPrintReport | null {
  const content = engine?.getContent();
  return content ? analyzeModelForPrint(content) : null;
}

function syncBackground() {
  engine?.setBackgroundColor(props.backgroundColor, props.theme);
}

watch(
  () => props.files,
  (files) => {
    void load(files);
  },
);
watch(() => [props.theme, props.backgroundColor], syncBackground);
watch(
  () => props.renderMode,
  (value) => engine?.setRenderMode(value),
);
watch(
  () => props.edges,
  (value) => engine?.setEdges(value),
);
watch(
  () => props.projection,
  (value) => engine?.setProjection(value),
);
watch(
  () => props.upAxis,
  (value) => engine?.setUpAxis(value),
);
watch(
  () => props.measureMode,
  (enabled) => engine?.setMeasureMode(enabled),
);
watch(
  () => props.hiddenVersion,
  () => engine?.setHiddenKeys(props.hiddenKeys),
);
watch(
  () => props.selectedKey,
  (key) => engine?.selectByKey(key),
);
watch(
  () => props.modelColor,
  (value) => engine?.setModelColor(value),
);
watch(
  () => props.scenePreset,
  (id) => {
    void engine?.setScenePreset(scenePresetById(id));
  },
);
watch(
  () => ({ ...props.lighting }),
  (value) => engine?.setLighting(value),
);
watch(
  () => props.gridVisible,
  (value) => engine?.setGridVisible(value),
);
watch(
  () => ({ ...props.section }),
  (value) => engine?.setSection(value),
);
watch(
  () => props.spin,
  (value) => engine?.setSpin(value),
);

onMounted(() => {
  if (!host.value) return;
  canvas = document.createElement('canvas');
  canvas.className = 'model-canvas__surface';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D 모델 보기 영역');
  host.value.append(canvas);

  engine = new ThreeModelViewerEngine(canvas, {
    select: (key) => selectByKey(key),
    measure: (result, count) => emit('measure', result, count),
  });
  engine.setBackgroundColor(props.backgroundColor, props.theme);
  engine.setRenderMode(props.renderMode);
  engine.setEdges(props.edges);
  engine.setModelColor(props.modelColor);
  engine.setLighting(props.lighting);
  engine.setGridVisible(props.gridVisible);
  engine.setSection(props.section);
  engine.setSpin(props.spin);
  engine.setProjection(props.projection);
  engine.setUpAxis(props.upAxis);
  engine.setMeasureMode(props.measureMode);
  void engine.setScenePreset(scenePresetById(props.scenePreset));

  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host.value);
  resize();
  void load(props.files);
});

onActivated(() => {
  engine?.resume();
  resize();
  engine?.requestRender();
});

onDeactivated(() => engine?.pause());

onBeforeUnmount(() => {
  loadSequence += 1;
  resizeObserver?.disconnect();
  loader?.Destroy();
  engine?.dispose();
  canvas?.remove();
  loader = null;
  engine = null;
  canvas = null;
  model = null;
});

defineExpose({
  fitCamera,
  resetView,
  setCameraPreset,
  screenshot,
  getModel,
  analyzePrint,
  clearMeasure,
  selectByKey,
});
</script>

<template>
  <div ref="host" class="model-canvas" />
</template>

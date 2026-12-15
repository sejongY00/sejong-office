<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { useRouter } from 'vue-router';
import AppShell from '@/components/AppShell.vue';
import Model3DCanvas from '@/components/model3d/Model3DCanvas.vue';
import Model3DIcon from '@/components/model3d/Model3DIcon.vue';
import Model3DInfoPanel from '@/components/model3d/Model3DInfoPanel.vue';
import Model3DPrintPanel from '@/components/model3d/Model3DPrintPanel.vue';
import Model3DToolbar from '@/components/model3d/Model3DToolbar.vue';
import '@/components/model3d/model3d.css';
import { MODEL3D_EXTENSIONS } from '@/config/app';
import { consumeViewerFiles } from '@/composables/viewerSession';
import { useFileDropZone } from '@/composables/useFileDropZone';
import { usePageTitle } from '@/composables/usePageTitle';
import { useSystemTheme } from '@/composables/useSystemTheme';
import { formatNumber } from '@/integrations/model3d/format';
import {
  downloadExportedFiles,
  exportModel,
  exportOptionById,
  findPrimaryModelFile,
} from '@/integrations/model3d/o3dv';
import type { ModelPrintReport } from '@/integrations/model3d/printCheck';
import type {
  ExportFormatId,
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
import {
  DEFAULT_LIGHTING,
  DEFAULT_SECTION,
} from '@/integrations/model3d/types';
import { downloadBlob } from '@/utils/downloadBlob';

defineOptions({ name: 'Model3DViewerView' });

const ACCEPT = [
  ...MODEL3D_EXTENSIONS.map((ext) => `.${ext}`),
  '.bin',
  '.mtl',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
].join(',');

const FORMAT_SUMMARY =
  'OBJ, STL, PLY, GLB, GLTF, FBX, 3DS, 3MF, DAE, STEP, IGES, IFC, 3DM, ZIP 등';

const router = useRouter();
const fileInput = ref<HTMLInputElement | null>(null);
const toolbar = ref<InstanceType<typeof Model3DToolbar> | null>(null);
const canvas = ref<InstanceType<typeof Model3DCanvas> | null>(null);
const dialogPanel = ref<HTMLElement | null>(null);
const files = ref<File[]>([]);
const filename = ref('3D 모델');
const loading = ref(false);
const progress = ref(0);
const progressLabel = ref('');
const error = ref('');
const notice = ref('');
const stats = ref<ModelStats | null>(null);
const tree = ref<ModelTreeNode | null>(null);
const modelSize = ref({ x: 0, y: 0, z: 0 });
const pointCloud = ref(false);
const modelGroups = ref<ModelPropertyGroup[]>([]);
const selectionGroups = ref<ModelPropertyGroup[]>([]);
const selectedKey = ref<string | null>(null);
const hiddenKeys = reactive(new Set<string>());
const hiddenVersion = ref(0);

const renderMode = ref<RenderMode>('solid');
const edges = ref(false);
const gridVisible = ref(false);
const spin = ref(false);
const projection = ref<ProjectionMode>('perspective');
const upAxis = ref<UpAxis>('y');
const modelColor = ref<string | null>(null);
const backgroundColor = ref<string | null>(null);
const scenePreset = ref<ScenePresetId>('studio');
const lighting = ref<LightingSettings>({ ...DEFAULT_LIGHTING });
const section = ref<SectionSettings>({ ...DEFAULT_SECTION });

const measureMode = ref(false);
const measureResult = ref<MeasureResult | null>(null);
const measurePointCount = ref(0);

const infoOpen = ref(false);
const printOpen = ref(false);
const printReport = ref<ModelPrintReport | null>(null);
const printBusy = ref(false);

const exportBusy = ref(false);
const mainFilePrompt = ref<{
  names: string[];
  select: (index: number) => void;
} | null>(null);
const theme = useSystemTheme();

const progressPercent = computed(() =>
  Math.round(Math.min(1, Math.max(0, progress.value)) * 100),
);

const propertyGroups = computed(() =>
  selectedKey.value ? selectionGroups.value : modelGroups.value,
);

const hasModel = computed(() => Boolean(stats.value));

const measureHint = computed(() =>
  measurePointCount.value === 0
    ? '메시 위의 첫 번째 점을 클릭하세요.'
    : '두 번째 점을 클릭하세요.',
);

const measureRows = computed(() => {
  const result = measureResult.value;
  if (!result) return [];
  return [
    { name: '거리', value: formatNumber(result.distance, 4) },
    { name: 'ΔX', value: formatNumber(result.dx, 4) },
    { name: 'ΔY', value: formatNumber(result.dy, 4) },
    { name: 'ΔZ', value: formatNumber(result.dz, 4) },
  ];
});

usePageTitle(filename, { faviconKind: 'model3d' });

function applyFiles(nextFiles: File[]) {
  const primary = findPrimaryModelFile(nextFiles);
  if (!primary) {
    error.value = '지원하는 3D 모델 파일(또는 ZIP)을 선택해 주세요.';
    return;
  }
  files.value = [...nextFiles];
  filename.value = primary.name;
  loading.value = true;
  progress.value = 0;
  progressLabel.value = '모델 준비 중';
  error.value = '';
  stats.value = null;
  tree.value = null;
  modelGroups.value = [];
  selectionGroups.value = [];
  selectedKey.value = null;
  hiddenKeys.clear();
  hiddenVersion.value = 0;
  measureMode.value = false;
  measureResult.value = null;
  measurePointCount.value = 0;
  pointCloud.value = false;
  mainFilePrompt.value = null;
  section.value = { ...section.value, enabled: false };
  printReport.value = null;
  const totalBytes = nextFiles.reduce((sum, file) => sum + file.size, 0);
  notice.value =
    totalBytes > 400 * 1024 * 1024
      ? '선택한 파일이 400MB를 초과합니다. 브라우저 메모리 부족이 발생할 수 있습니다.'
      : '';
}

function consumePending() {
  const pending = consumeViewerFiles('model3d');
  if (pending.length) applyFiles(pending);
}

onMounted(consumePending);
onActivated(consumePending);

function onOpen() {
  fileInput.value?.click();
}

function onFilesSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const selected = Array.from(input.files ?? []);
  input.value = '';
  if (selected.length) applyFiles(selected);
}

const { dropActive, onDragEnter, onDragOver, onDragLeave, onDrop } =
  useFileDropZone(applyFiles);

function onProgress(value: number, label: string) {
  progress.value = value;
  progressLabel.value = label;
  if (value < 1) loading.value = true;
}

function onLoaded(
  nextStats: ModelStats,
  nextTree: ModelTreeNode,
  groups: ModelPropertyGroup[],
  missingFiles: string[],
  size: { x: number; y: number; z: number },
  isPointCloud: boolean,
) {
  stats.value = nextStats;
  pointCloud.value = isPointCloud;
  if (isPointCloud) {
    // Faces, edges, measuring and print checks do not apply to bare points.
    renderMode.value = 'solid';
    edges.value = false;
    measureMode.value = false;
    printOpen.value = false;
  }
  tree.value = nextTree;
  modelGroups.value = groups;
  modelSize.value = size;
  loading.value = false;
  progress.value = 1;
  if (missingFiles.length) {
    notice.value = `누락된 보조 파일: ${missingFiles.join(', ')}`;
  }
  if (printOpen.value) void runPrintAnalysis();
}

function onError(message: string) {
  error.value = message;
  loading.value = false;
}

function onSelectMainFile(names: string[], select: (index: number) => void) {
  mainFilePrompt.value = { names, select };
  void nextTick(() => dialogPanel.value?.querySelector('button')?.focus());
}

function cancelMainFile() {
  if (!mainFilePrompt.value) return;
  mainFilePrompt.value = null;
  loading.value = false;
  progress.value = 0;
  // The loader is still waiting for a choice, so drop the half-opened file.
  files.value = [];
  filename.value = '3D 모델';
}

function chooseMainFile(index: number) {
  mainFilePrompt.value?.select(index);
  mainFilePrompt.value = null;
}

function onSelect(key: string | null, groups: ModelPropertyGroup[]) {
  selectedKey.value = key;
  selectionGroups.value = groups;
}

function onTreeSelect(key: string | null) {
  canvas.value?.selectByKey(key);
}

function onToggleVisible(key: string) {
  if (hiddenKeys.has(key)) hiddenKeys.delete(key);
  else hiddenKeys.add(key);
  hiddenVersion.value += 1;
}

function onMeasure(result: MeasureResult | null, pointCount: number) {
  measureResult.value = result;
  measurePointCount.value = pointCount;
}

watch(measureMode, (enabled) => {
  if (enabled) return;
  measureResult.value = null;
  measurePointCount.value = 0;
});

async function runPrintAnalysis() {
  if (!hasModel.value) return;
  printBusy.value = true;
  printReport.value = null;
  // Let the busy message paint before the synchronous analysis starts.
  await new Promise((resolve) => setTimeout(resolve, 0));
  printReport.value = canvas.value?.analyzePrint() ?? null;
  printBusy.value = false;
}

// Info and print share the top-right slot, so only one is open at a time.
watch(infoOpen, (open) => {
  if (open) printOpen.value = false;
});

watch(printOpen, (open) => {
  if (!open) return;
  infoOpen.value = false;
  if (!printReport.value && !printBusy.value) void runPrintAnalysis();
});

async function onScreenshot() {
  const dataUrl = canvas.value?.screenshot();
  if (!dataUrl) {
    error.value = '스크린샷을 만들지 못했습니다. 창 크기를 줄여 다시 시도해 주세요.';
    return;
  }
  const response = await fetch(dataUrl);
  downloadBlob(await response.blob(), `${baseName()}.png`);
}

function baseName() {
  return filename.value.replace(/\.[^.]+$/, '') || 'model';
}

async function onExport(id: ExportFormatId) {
  const model = canvas.value?.getModel();
  if (!model) {
    error.value = '이 모델은 해당 형식으로 내보낼 수 없습니다.';
    return;
  }
  exportBusy.value = true;
  error.value = '';
  try {
    const option = exportOptionById(id);
    const exported = await exportModel(
      model,
      option,
      hiddenKeys.size ? hiddenKeys : null,
    );
    await downloadExportedFiles(exported, baseName(), option);
  } catch (reason) {
    error.value =
      reason instanceof Error ? reason.message : '내보내기에 실패했습니다.';
  } finally {
    exportBusy.value = false;
  }
}

function onClose() {
  void router.push({ name: 'home' });
}

function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return (
    element.isContentEditable ||
    ['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName)
  );
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }
  if (event.key === 'Escape' && mainFilePrompt.value) {
    cancelMainFile();
    return;
  }
  if (isTypingTarget(event.target)) return;

  if (event.key === 'Escape') {
    if (toolbar.value?.closeMenu()) return;
    if (measureMode.value) measureMode.value = false;
    else if (printOpen.value) printOpen.value = false;
    else if (infoOpen.value) infoOpen.value = false;
    return;
  }
  if (!hasModel.value || mainFilePrompt.value) return;

  switch (event.key.toLowerCase()) {
    case 'm':
      measureMode.value = !measureMode.value;
      break;
    case 's':
      void onScreenshot();
      break;
    case 'r':
      canvas.value?.resetView();
      break;
    case 'g':
      gridVisible.value = !gridVisible.value;
      break;
    default:
      return;
  }
  event.preventDefault();
}

function startShortcuts() {
  window.addEventListener('keydown', onKeydown);
}

function stopShortcuts() {
  window.removeEventListener('keydown', onKeydown);
}

onMounted(startShortcuts);
onActivated(startShortcuts);
onDeactivated(stopShortcuts);
onBeforeUnmount(stopShortcuts);
</script>

<template>
  <AppShell :editor="true">
    <div
      class="model-viewer-root"
      :class="{ 'is-drop-active': dropActive }"
      @dragenter="onDragEnter"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <Model3DToolbar
        ref="toolbar"
        v-model:render-mode="renderMode"
        v-model:edges="edges"
        v-model:grid-visible="gridVisible"
        v-model:spin="spin"
        v-model:measure-mode="measureMode"
        v-model:projection="projection"
        v-model:up-axis="upAxis"
        v-model:model-color="modelColor"
        v-model:background-color="backgroundColor"
        v-model:scene-preset="scenePreset"
        v-model:lighting="lighting"
        v-model:section="section"
        v-model:info-open="infoOpen"
        v-model:print-open="printOpen"
        :filename="filename"
        :has-model="hasModel"
        :point-cloud="pointCloud"
        :busy="loading || exportBusy"
        @open="onOpen"
        @reset="canvas?.resetView()"
        @camera-preset="canvas?.setCameraPreset($event)"
        @capture="onScreenshot"
        @export="onExport"
        @home="onClose"
      />
      <input
        ref="fileInput"
        class="v3d-sr-only"
        type="file"
        :accept="ACCEPT"
        multiple
        tabindex="-1"
        aria-label="3D 모델 파일 선택"
        @change="onFilesSelected"
      />

      <p v-if="error" class="v3d-message v3d-message--error" role="alert">
        {{ error }}
      </p>
      <p v-else-if="notice" class="v3d-message" role="status">{{ notice }}</p>

      <main class="v3d-viewport">
        <Model3DCanvas
          v-if="files.length"
          ref="canvas"
          :files="files"
          :theme="theme"
          :render-mode="renderMode"
          :edges="edges"
          :projection="projection"
          :up-axis="upAxis"
          :measure-mode="measureMode"
          :hidden-keys="hiddenKeys"
          :hidden-version="hiddenVersion"
          :selected-key="selectedKey"
          :model-color="modelColor"
          :background-color="backgroundColor"
          :scene-preset="scenePreset"
          :lighting="lighting"
          :grid-visible="gridVisible"
          :section="section"
          :spin="spin"
          @progress="onProgress"
          @loaded="onLoaded"
          @error="onError"
          @select-main-file="onSelectMainFile"
          @select="onSelect"
          @measure="onMeasure"
        />

        <div v-else class="v3d-empty">
          <h1 class="v3d-empty__title">3D 모델을 열어 보세요</h1>
          <p class="v3d-empty__text">
            파일을 이 화면에 끌어다 놓거나 아래 버튼으로 선택합니다. 텍스처와
            재질 같은 보조 파일은 함께 선택하세요. 면이 없는 PLY는 포인트
            클라우드로 표시합니다.
          </p>
          <p class="v3d-empty__formats">{{ FORMAT_SUMMARY }}</p>
          <button type="button" class="v3d-button v3d-button--primary" @click="onOpen">
            파일 열기
          </button>
        </div>

        <Model3DPrintPanel
          v-if="printOpen && hasModel"
          :report="printReport"
          :busy="printBusy"
          :up-axis="upAxis"
          @close="printOpen = false"
        />

        <Model3DInfoPanel
          v-if="infoOpen && hasModel"
          :stats="stats"
          :size="modelSize"
          :up-axis="upAxis"
          :tree="tree"
          :selected-key="selectedKey"
          :hidden-keys="hiddenKeys"
          :property-groups="propertyGroups"
          @close="infoOpen = false"
          @select="onTreeSelect"
          @toggle-visible="onToggleVisible"
        />

        <div
          v-if="measureMode"
          class="v3d-hud-wrap"
          :class="{ 'has-panel': (infoOpen || printOpen) && hasModel }"
        >
        <section
          class="v3d-hud v3d-surface"
          aria-label="측정"
          aria-live="polite"
        >
          <p v-if="!measureResult" class="v3d-hud__hint">{{ measureHint }}</p>
          <dl v-else class="v3d-hud__values">
            <div v-for="row in measureRows" :key="row.name">
              <dt>{{ row.name }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
          <button
            type="button"
            class="v3d-button"
            :disabled="measurePointCount === 0"
            @click="canvas?.clearMeasure()"
          >
            초기화
          </button>
          <button
            type="button"
            class="v3d-button"
            @click="measureMode = false"
          >
            측정 끝내기
          </button>
        </section>
        </div>

        <button
          v-if="spin && hasModel"
          type="button"
          class="v3d-button v3d-spin-stop v3d-surface"
          @click="spin = false"
        >
          <Model3DIcon name="spin" :size="14" />
          회전 정지
        </button>

        <div v-if="loading" class="v3d-progress v3d-surface" role="status" aria-live="polite">
          <span>{{ progressLabel }}</span>
          <progress :value="progressPercent" max="100" :aria-label="progressLabel" />
          <small>{{ progressPercent }}%</small>
        </div>

        <div v-if="dropActive" class="v3d-drop" aria-hidden="true">
          3D 모델 파일을 놓으세요
        </div>
      </main>

      <div
        v-if="mainFilePrompt"
        class="v3d-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="v3d-main-file-title"
      >
        <div ref="dialogPanel" class="v3d-modal__panel v3d-surface">
          <h2 id="v3d-main-file-title" class="v3d-modal__title">주 파일 선택</h2>
          <p class="v3d-modal__text">
            여러 모델 파일이 있습니다. 열 파일을 고르세요.
          </p>
          <button
            v-for="(name, index) in mainFilePrompt.names"
            :key="name"
            type="button"
            class="v3d-button v3d-button--block"
            @click="chooseMainFile(index)"
          >
            {{ name }}
          </button>
          <button type="button" class="v3d-button v3d-button--block" @click="cancelMainFile">
            취소
          </button>
        </div>
      </div>
    </div>
  </AppShell>
</template>

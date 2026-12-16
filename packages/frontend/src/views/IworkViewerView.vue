<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onMounted,
  ref,
} from 'vue';
import { useRouter } from 'vue-router';
import AppShell from '@/components/AppShell.vue';
import EditorToolbar from '@/components/EditorToolbar.vue';
import { officeOpenToken, stageOfficeBuffer } from '@/composables/officeSession';
import { useDesktopTitleBar } from '@/composables/useDesktopTitleBar';
import { useFileDropZone } from '@/composables/useFileDropZone';
import { usePageTitle } from '@/composables/usePageTitle';
import { consumeViewerFiles } from '@/composables/viewerSession';
import { isIwork } from '@/config/app';
import { convertIworkToOffice } from '@/integrations/iwork/convertToOffice';
import {
  formatIworkError,
  iworkKindLabel,
  iworkTargetOfficeFormat,
  openIworkInContainer,
  type IworkKind,
  type IworkViewerInstance,
} from '@/integrations/iwork/loadIwork';
import { createDesktopFileHandle } from '@/pwa/fileLaunch';
import { bindFileHandle, handleOf, readFromDisk, saveFile } from '@/utils/fileAccess';

defineOptions({ name: 'IworkViewerView' });

const router = useRouter();
const fileInput = ref<HTMLInputElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
const filename = ref('Apple iWork');
const error = ref('');
const notice = ref('');
const busy = ref(false);
const converting = ref(false);
const hasDoc = ref(false);
const docKind = ref<IworkKind>('pages');
const sceneCount = ref(0);
const limitedPreview = ref(false);
const zoomLabel = ref('100%');
const canZoomIn = ref(true);
const canZoomOut = ref(true);

const darkMedia =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;
const isDark = ref(Boolean(darkMedia?.matches));

let viewer: IworkViewerInstance | null = null;
let loadAbort: AbortController | null = null;
let loadSeq = 0;

usePageTitle(filename);
useDesktopTitleBar(() => ({ title: filename.value, showHome: true, onHome: onClose }));

const kindBadge = computed(() => iworkKindLabel(docKind.value));
const targetFormat = computed(() => iworkTargetOfficeFormat(docKind.value));
const sceneUnitLabel = computed(() => {
  if (docKind.value === 'numbers') return '시트';
  if (docKind.value === 'keynote') return '슬라이드';
  return '페이지';
});

function onColorSchemeChange(event: MediaQueryListEvent) {
  isDark.value = event.matches;
}

function syncZoomState() {
  if (!viewer) return;
  const state = viewer.getZoomState();
  zoomLabel.value = state.label;
  canZoomIn.value = state.canZoomIn;
  canZoomOut.value = state.canZoomOut;
}

function disposeViewer() {
  loadSeq += 1;
  loadAbort?.abort();
  loadAbort = null;
  if (viewer) {
    viewer.destroy();
    viewer = null;
  }
  hasDoc.value = false;
  sceneCount.value = 0;
  limitedPreview.value = false;
}

async function resolveInputFile(file: File): Promise<File> {
  if (file.size === 0 && window.sejongDesktop) {
    let handle = handleOf(file);
    if (!handle && window.sejongDesktop.getFilePath) {
      const desktopPath = window.sejongDesktop.getFilePath(file);
      if (desktopPath) {
        const nextHandle = createDesktopFileHandle(window.sejongDesktop, desktopPath);
        bindFileHandle(file, nextHandle);
        handle = nextHandle;
      }
    }
    if (handle) {
      return readFromDisk(handle);
    }
  }
  return file;
}

async function loadFile(rawFile: File) {
  if (!isIwork(rawFile.name)) {
    error.value = '.pages, .numbers 또는 .key 파일을 선택해 주세요.';
    return;
  }

  disposeViewer();
  const seq = loadSeq;
  const controller = new AbortController();
  loadAbort = controller;

  busy.value = true;
  error.value = '';
  notice.value = '';
  filename.value = rawFile.name;

  try {
    const file = await resolveInputFile(rawFile);
    const buffer = await file.arrayBuffer();
    if (seq !== loadSeq || controller.signal.aborted) return;

    await nextTick();
    const target = containerRef.value;
    if (!target) {
      throw new Error('뷰어 영역을 초기화하지 못했습니다.');
    }

    const instance = await openIworkInContainer(
      buffer,
      target,
      file.name,
      controller.signal,
    );
    if (seq !== loadSeq || controller.signal.aborted) {
      instance.destroy();
      return;
    }

    viewer = instance;
    hasDoc.value = true;
    docKind.value = instance.model.kind;
    sceneCount.value = instance.model.scenes.length;
    limitedPreview.value = Boolean(
      instance.model.limitedPreview || instance.captureSource === 'embedded',
    );

    await nextTick();
    const stageEl = target.querySelector('.iwork-stage');
    const stageWidth = stageEl instanceof HTMLElement ? stageEl.clientWidth - 48 : target.clientWidth - 260;
    const stageHeight = stageEl instanceof HTMLElement ? stageEl.clientHeight - 48 : target.clientHeight - 48;
    const fitMode = docKind.value === 'pages' ? 'width' : 'contain';
    instance.fit(fitMode, {
      width: Math.max(320, stageWidth),
      height: Math.max(240, stageHeight),
    });
    syncZoomState();

    if (limitedPreview.value) {
      notice.value =
        '일부 레이아웃은 내장 Quick Look 미리보기로 표시됩니다. 편집이 필요하면 오피스 형식으로 변환해 열어 보세요.';
    }
  } catch (reason) {
    if (reason instanceof DOMException && reason.name === 'AbortError') return;
    if (seq !== loadSeq) return;
    error.value = formatIworkError(reason);
    if (viewer) {
      viewer.destroy();
      viewer = null;
    }
    hasDoc.value = false;
  } finally {
    if (seq === loadSeq) {
      busy.value = false;
      if (loadAbort === controller) {
        loadAbort = null;
      }
    }
  }
}

function applyFiles(files: File[]) {
  const file = files.find((item) => isIwork(item.name));
  if (!file) {
    if (files.length) {
      error.value = '.pages, .numbers 또는 .key 파일을 선택해 주세요.';
    }
    return;
  }
  void loadFile(file);
}

const {
  dropActive,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
} = useFileDropZone(applyFiles);

onMounted(() => {
  darkMedia?.addEventListener('change', onColorSchemeChange);
  applyFiles(consumeViewerFiles('iwork'));
});

onActivated(() => {
  const files = consumeViewerFiles('iwork');
  if (files.length) applyFiles(files);
});

onBeforeUnmount(() => {
  darkMedia?.removeEventListener('change', onColorSchemeChange);
  disposeViewer();
});

function onOpen() {
  fileInput.value?.click();
}

function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (files.length) applyFiles(files);
}

function onClose() {
  void router.push({ name: 'home' });
}

function zoomOut() {
  if (!viewer) return;
  viewer.zoomOut();
  syncZoomState();
}

function zoomIn() {
  if (!viewer) return;
  viewer.zoomIn();
  syncZoomState();
}

function zoomFit(mode: 'width' | 'contain') {
  if (!viewer || !containerRef.value) return;
  const stageEl = containerRef.value.querySelector('.iwork-stage');
  const width = stageEl instanceof HTMLElement ? stageEl.clientWidth - 48 : containerRef.value.clientWidth - 260;
  const height = stageEl instanceof HTMLElement ? stageEl.clientHeight - 48 : containerRef.value.clientHeight - 48;
  viewer.fit(mode, {
    width: Math.max(320, width),
    height: Math.max(240, height),
  });
  syncZoomState();
}

function zoomReset() {
  if (!viewer) return;
  viewer.resetZoom();
  syncZoomState();
}

async function onEditInOffice() {
  if (!viewer || converting.value || busy.value) return;
  converting.value = true;
  error.value = '';
  try {
    const result = await convertIworkToOffice(viewer.model, filename.value);
    // Pass handle = null so saving inside OnlyOffice never overwrites the original iWork file.
    stageOfficeBuffer(result.filename, result.buffer, null);
    await router.push({ name: 'office-editor', query: { d: String(officeOpenToken()) } });
  } catch (reason) {
    error.value =
      reason instanceof Error ? reason.message : '오피스 형식으로 변환하지 못했습니다.';
  } finally {
    converting.value = false;
  }
}

async function onSaveAsOffice() {
  if (!viewer || converting.value || busy.value) return;
  converting.value = true;
  error.value = '';
  try {
    const result = await convertIworkToOffice(viewer.model, filename.value);
    await saveFile({ suggestedName: result.filename }, () => result.blob);
  } catch (reason) {
    error.value =
      reason instanceof Error ? reason.message : '오피스 파일로 저장하지 못했습니다.';
  } finally {
    converting.value = false;
  }
}

function onPrint() {
  if (!viewer) return;
  const htmlBody = viewer.toHtml();
  const printCss = viewer.printStyle;
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(
    `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title></title><style>${printCss}</style></head><body>${htmlBody}</body></html>`,
  );
  doc.close();
  doc.title = filename.value;

  const cleanup = () => {
    setTimeout(() => iframe.remove(), 500);
  };
  win.onafterprint = cleanup;
  setTimeout(() => {
    win.focus();
    win.print();
  }, 150);
}
</script>

<template>
  <AppShell :editor="true">
    <div
      class="iwork-page"
      :class="{ 'is-drop-active': dropActive }"
      @dragenter="onDragEnter"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <EditorToolbar
        :filename="filename"
        :show-open="false"
        :show-save="false"
        :show-utility-links="false"
        :busy="busy || converting"
        @close="onClose"
      >
        <template #left>
          <span v-if="hasDoc" class="iwork-badge">{{ kindBadge }}</span>
        </template>

        <template #right>
          <template v-if="hasDoc">
            <button
              type="button"
              class="iwork-btn iwork-btn--primary"
              :disabled="busy || converting"
              @click="onEditInOffice"
            >
              {{ converting ? '변환 중…' : `${targetFormat.label}로 편집` }}
            </button>
            <button
              type="button"
              class="iwork-btn"
              :disabled="busy || converting"
              @click="onSaveAsOffice"
            >
              변환 저장 (.{{ targetFormat.ext }})
            </button>
            <button
              type="button"
              class="iwork-btn"
              :disabled="busy || converting"
              @click="onPrint"
            >
              인쇄 / PDF
            </button>
          </template>
        </template>
      </EditorToolbar>
      <input
        ref="fileInput"
        class="sr-only"
        type="file"
        accept=".pages,.numbers,.key"
        @change="onFileSelected"
      />

      <div v-if="hasDoc" class="iwork-controls">
        <div class="iwork-controls__meta">
          <span v-if="sceneCount > 0" class="iwork-controls__count">
            {{ sceneCount }} {{ sceneUnitLabel }}
          </span>
        </div>

        <div class="iwork-controls__zoom">
          <button
            type="button"
            class="iwork-btn"
            :disabled="busy || !canZoomOut"
            @click="zoomOut"
          >
            −
          </button>
          <span class="iwork-controls__label">{{ zoomLabel }}</span>
          <button
            type="button"
            class="iwork-btn"
            :disabled="busy || !canZoomIn"
            @click="zoomIn"
          >
            +
          </button>
          <button
            type="button"
            class="iwork-btn"
            :disabled="busy"
            @click="zoomFit('width')"
          >
            너비 맞춤
          </button>
          <button
            type="button"
            class="iwork-btn"
            :disabled="busy"
            @click="zoomFit('contain')"
          >
            화면 맞춤
          </button>
          <button
            type="button"
            class="iwork-btn"
            :disabled="busy"
            @click="zoomReset"
          >
            100%
          </button>
        </div>
      </div>

      <p v-if="error" class="viewer-message viewer-message--error" role="alert">
        {{ error }}
      </p>
      <p v-else-if="notice" class="viewer-message">{{ notice }}</p>

      <div class="iwork-stage-wrap">
        <div
          v-show="hasDoc && !error"
          ref="containerRef"
          class="iwork-container"
          :data-viewer-theme="isDark ? 'dark' : 'light'"
        />

        <div v-if="busy" class="loading-state" role="status" aria-live="polite">
          <span>Apple iWork 문서를 불러오는 중…</span>
          <progress />
        </div>

        <div v-else-if="!hasDoc && !error" class="empty-state">
          <strong>Apple iWork (.pages · .numbers · .key) 파일을 선택해 주세요.</strong>
          <span>
            Pages, Numbers, Keynote 문서를 서버 전송 없이 브라우저와 앱 안에서 바로 봅니다.
            열어 본 뒤에는 Word(.docx)·Excel(.xlsx)·PowerPoint(.pptx)로 변환해 편집할 수도 있습니다.
          </span>
          <button type="button" @click="onOpen">파일 열기</button>
        </div>

        <div v-if="dropActive" class="drop-overlay" aria-hidden="true">
          .pages · .numbers · .key 파일을 놓으세요
        </div>
      </div>
    </div>
  </AppShell>
</template>

<style scoped>
.iwork-page {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--canvas);
  position: relative;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.iwork-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  padding: 0.35rem 0.85rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.iwork-controls__meta,
.iwork-controls__zoom {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.iwork-controls__zoom {
  margin-left: auto;
}

.iwork-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}

.iwork-controls__count {
  font-size: 0.8rem;
  color: var(--ink-soft);
}

.iwork-controls__label {
  min-width: 3.3rem;
  text-align: center;
  font-size: 0.82rem;
  font-variant-numeric: tabular-nums;
  color: var(--ink-soft);
}

.iwork-btn {
  font: inherit;
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
  padding: 0.28rem 0.65rem;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--card);
  color: var(--ink);
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.iwork-btn:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
  background: var(--card-hover);
}

.iwork-btn--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.iwork-btn--primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--accent);
  border-color: var(--accent);
}

.iwork-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.viewer-message {
  margin: 0;
  padding: 0.45rem 0.85rem;
  font-size: 0.82rem;
  color: var(--ink-soft);
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.viewer-message--error {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
}

.iwork-stage-wrap {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
}

.iwork-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.loading-state {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.75rem;
  color: var(--ink);
  font-size: 0.86rem;
}

.loading-state progress {
  width: min(16rem, calc(100% - 2rem));
  accent-color: var(--accent);
}

.empty-state {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.55rem;
  max-width: 30rem;
  padding: 1.25rem 1.35rem;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink);
}

.empty-state strong {
  font-size: 1rem;
}

.empty-state span {
  font-size: 0.88rem;
  color: var(--muted);
  line-height: 1.45;
}

.empty-state button {
  font: inherit;
  font-size: 0.86rem;
  font-weight: 600;
  margin-top: 0.25rem;
  padding: 0.4rem 0.85rem;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  cursor: pointer;
}

.drop-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--ink);
  font-weight: 650;
  font-size: 1.05rem;
  pointer-events: none;
  z-index: 2;
}

.iwork-page.is-drop-active .iwork-stage-wrap {
  outline: 2px dashed var(--accent);
  outline-offset: -8px;
}
</style>

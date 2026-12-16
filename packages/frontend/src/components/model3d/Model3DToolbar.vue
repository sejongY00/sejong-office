<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
} from 'vue';
import DesktopWindowControls from '@/components/DesktopWindowControls.vue';
import { useDesktopTitleBar } from '@/composables/useDesktopTitleBar';
import { APP_LATEST_RELEASE_URL } from '@/config/app';
import { SCENE_PRESETS } from '@/integrations/model3d/o3dv';
import type {
  CameraPresetId,
  ExportFormatId,
  LightingSettings,
  ProjectionMode,
  RenderMode,
  ScenePresetId,
  SectionAxis,
  SectionSettings,
  UpAxis,
} from '@/integrations/model3d/types';
import {
  DEFAULT_LIGHTING,
  EXPORT_OPTIONS,
} from '@/integrations/model3d/types';
import {
  BACKGROUND_SWATCHES,
  CAMERA_PRESETS,
  MODEL_SWATCHES,
} from '@/integrations/model3d/uiOptions';
import Model3DIcon from './Model3DIcon.vue';
import type { Model3DIconName } from './Model3DIcon.vue';
import Model3DToolButton from './Model3DToolButton.vue';

type MenuId =
  | 'model-color'
  | 'bg-color'
  | 'scene'
  | 'light'
  | 'camera'
  | 'section'
  | 'export'
  | 'more';

interface ToolDef {
  id: string;
  icon: Model3DIconName;
  label: string;
  kind: 'menu' | 'toggle' | 'action';
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  reason?: string;
}

const MENU_TITLES: Record<MenuId, string> = {
  'model-color': '모델 색상',
  'bg-color': '배경 색상',
  scene: '환경',
  light: '조명',
  camera: '시점',
  section: '단면',
  export: '내보내기',
  more: '더보기',
};

const POINT_CLOUD_REASON = '포인트 클라우드에서는 사용할 수 없습니다';
const PRIMARY_EXPORTS: ExportFormatId[] = ['stl-binary', 'glb'];
/** Below this width the secondary tools fold into one "more" menu. */
const COMPACT_QUERY = '(max-width: 1100px)';

const props = defineProps<{
  filename: string;
  hasModel: boolean;
  busy: boolean;
  /** Point clouds have no faces, so mesh-only tools are switched off. */
  pointCloud: boolean;
}>();

const emit = defineEmits<{
  open: [];
  reset: [];
  cameraPreset: [preset: CameraPresetId];
  capture: [];
  export: [id: ExportFormatId];
  home: [];
}>();

const renderMode = defineModel<RenderMode>('renderMode', { required: true });
const edges = defineModel<boolean>('edges', { required: true });
const gridVisible = defineModel<boolean>('gridVisible', { required: true });
const spin = defineModel<boolean>('spin', { required: true });
const measureMode = defineModel<boolean>('measureMode', { required: true });
const projection = defineModel<ProjectionMode>('projection', { required: true });
const upAxis = defineModel<UpAxis>('upAxis', { required: true });
const modelColor = defineModel<string | null>('modelColor', { required: true });
const backgroundColor = defineModel<string | null>('backgroundColor', {
  required: true,
});
const scenePreset = defineModel<ScenePresetId>('scenePreset', { required: true });
const lighting = defineModel<LightingSettings>('lighting', { required: true });
const section = defineModel<SectionSettings>('section', { required: true });
const infoOpen = defineModel<boolean>('infoOpen', { required: true });
const printOpen = defineModel<boolean>('printOpen', { required: true });

const isDesktop = computed(() => Boolean(window.sejongDesktop));

// Desktop: the integrated titlebar carries the file name and the home chip.
useDesktopTitleBar(
  () => ({ title: props.filename, showHome: true, onHome: () => emit('home') }),
  { priority: -1 },
);

const popover = ref<HTMLElement | null>(null);
const openMenu = ref<MenuId | null>(null);
const menuPosition = ref({ left: 0, top: 0 });
const compact = ref(false);
let anchor: HTMLElement | null = null;
let compactQuery: MediaQueryList | null = null;

const menuDomId = (id: MenuId) => `v3d-menu-${id}`;
const menuTitleId = (id: MenuId) => `${menuDomId(id)}-title`;

const toolGroups = computed<ToolDef[][]>(() => [
  [
    { id: 'model-color', icon: 'model-color', label: '모델', kind: 'menu' },
    { id: 'bg-color', icon: 'bg-color', label: '배경', kind: 'menu' },
    { id: 'scene', icon: 'scene', label: '환경', kind: 'menu' },
    { id: 'light', icon: 'light', label: '조명', kind: 'menu' },
  ],
  [
    { id: 'spin', icon: 'spin', label: '회전', kind: 'toggle', pressed: spin.value },
    { id: 'camera', icon: 'camera', label: '시점', kind: 'menu' },
    {
      id: 'measure',
      icon: 'measure',
      label: '측정',
      kind: 'toggle',
      shortcut: 'M',
      pressed: measureMode.value,
      disabled: props.pointCloud,
      reason: POINT_CLOUD_REASON,
    },
    {
      id: 'section',
      icon: 'section',
      label: '단면',
      kind: 'menu',
      pressed: section.value.enabled,
    },
  ],
  [
    {
      id: 'print',
      icon: 'print',
      label: '프린트',
      kind: 'toggle',
      pressed: printOpen.value,
      disabled: props.pointCloud,
      reason: POINT_CLOUD_REASON,
    },
    { id: 'info', icon: 'info', label: '정보', kind: 'toggle', pressed: infoOpen.value },
    { id: 'export', icon: 'download', label: '내보내기', kind: 'menu', disabled: props.busy },
    { id: 'capture', icon: 'capture', label: '캡처', kind: 'action', shortcut: 'S' },
  ],
]);

const primaryExports = computed(() =>
  PRIMARY_EXPORTS.map((id) => EXPORT_OPTIONS.find((option) => option.id === id)).filter(
    (option) => option !== undefined,
  ),
);
const otherExports = computed(() =>
  EXPORT_OPTIONS.filter((option) => !PRIMARY_EXPORTS.includes(option.id)),
);

const lightingSliders = [
  { key: 'ambient', label: 'Ambient', max: 2 },
  { key: 'hemisphere', label: 'Hemisphere', max: 2 },
  { key: 'directional', label: 'Directional', max: 3 },
  { key: 'envIntensity', label: '환경광 강도', max: 2 },
] as const;

const lightingIsDefault = computed(() =>
  lightingSliders.every(
    ({ key }) => lighting.value[key] === DEFAULT_LIGHTING[key],
  ),
);

const moreExpanded = computed(() => openMenu.value !== null && compact.value);

async function placeMenu(focusFirst = false) {
  await nextTick();
  if (!anchor || !popover.value) return;
  const rect = anchor.getBoundingClientRect();
  const width = popover.value.offsetWidth;
  const height = popover.value.offsetHeight;
  const margin = 8;
  const left = Math.min(
    Math.max(margin, rect.left),
    Math.max(margin, window.innerWidth - width - margin),
  );
  const top = Math.min(
    rect.bottom + 4,
    Math.max(margin, window.innerHeight - height - margin),
  );
  menuPosition.value = { left, top };
  if (focusFirst) {
    popover.value
      .querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')
      ?.focus();
  }
}

function toggleMenu(id: MenuId, event: Event) {
  if (openMenu.value === id) {
    closeMenu(true);
    return;
  }
  anchor = event.currentTarget as HTMLElement;
  openMenu.value = id;
  void placeMenu(true);
}

/** Returns true when a menu was open. Esc handling in the page relies on this. */
function closeMenu(restoreFocus = true) {
  if (!openMenu.value) return false;
  openMenu.value = null;
  if (restoreFocus) anchor?.focus();
  anchor = null;
  return true;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!openMenu.value) return;
  const target = event.target as Node | null;
  if (target && (popover.value?.contains(target) || anchor?.contains(target))) {
    return;
  }
  closeMenu(false);
}

function onWindowResize() {
  if (openMenu.value) void placeMenu();
}

function onCompactChange(event: MediaQueryListEvent) {
  compact.value = event.matches;
  if (openMenu.value) closeMenu(false);
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  window.addEventListener('resize', onWindowResize);
  compactQuery = window.matchMedia(COMPACT_QUERY);
  compact.value = compactQuery.matches;
  compactQuery.addEventListener('change', onCompactChange);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  window.removeEventListener('resize', onWindowResize);
  compactQuery?.removeEventListener('change', onCompactChange);
});

function runTool(tool: ToolDef, event: Event, fromMore = false) {
  if (tool.kind === 'menu') {
    if (fromMore) {
      // Keep the "more" button as the anchor and swap the menu content.
      openMenu.value = tool.id as MenuId;
      void placeMenu(true);
    } else {
      toggleMenu(tool.id as MenuId, event);
    }
    return;
  }
  if (tool.id === 'spin') spin.value = !spin.value;
  else if (tool.id === 'measure') measureMode.value = !measureMode.value;
  else if (tool.id === 'print') printOpen.value = !printOpen.value;
  else if (tool.id === 'info') infoOpen.value = !infoOpen.value;
  else if (tool.id === 'capture') emit('capture');
  if (fromMore) closeMenu(true);
}

function setLighting(key: keyof LightingSettings, event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  lighting.value = { ...lighting.value, [key]: value };
}

function resetLighting() {
  lighting.value = { ...DEFAULT_LIGHTING };
}

function pickSectionAxis(axis: SectionAxis) {
  section.value = { ...section.value, enabled: true, axis };
}

function setSectionPosition(event: Event) {
  section.value = {
    ...section.value,
    enabled: true,
    position: Number((event.target as HTMLInputElement).value),
  };
}

function toggleSectionFlip() {
  section.value = { ...section.value, flip: !section.value.flip };
}

function disableSection() {
  section.value = { ...section.value, enabled: false };
}

function pickExport(id: ExportFormatId) {
  closeMenu(true);
  emit('export', id);
}

defineExpose({ closeMenu });
</script>

<template>
  <header class="v3d-toolbar">
    <div class="v3d-toolbar__tools" role="toolbar" aria-label="3D 뷰어 도구">
      <button
        type="button"
        class="tool tool--primary"
        data-open-button
        :disabled="busy"
        title="열기"
        aria-label="열기"
        @click="emit('open')"
      >
        <Model3DIcon name="open" />
        <span class="tool__label">열기</span>
      </button>

      <template v-if="hasModel">
        <span class="v3d-toolbar__sep" aria-hidden="true" />

        <Model3DToolButton
          icon="reset"
          label="초기화"
          shortcut="R"
          @click="emit('reset')"
        />

        <span class="v3d-toolbar__sep" aria-hidden="true" />

        <div class="v3d-toolbar__group" role="group" aria-label="렌더 모드">
          <Model3DToolButton
            icon="solid"
            label="솔리드"
            :pressed="renderMode === 'solid'"
            @click="renderMode = 'solid'"
          />
          <Model3DToolButton
            icon="wire"
            label="와이어"
            :pressed="renderMode === 'wireframe'"
            :disabled="pointCloud"
            :disabled-reason="POINT_CLOUD_REASON"
            @click="renderMode = 'wireframe'"
          />
          <Model3DToolButton
            icon="xray"
            label="X-ray"
            :pressed="renderMode === 'xray'"
            :disabled="pointCloud"
            :disabled-reason="POINT_CLOUD_REASON"
            @click="renderMode = 'xray'"
          />
          <Model3DToolButton
            icon="edges"
            label="에지"
            :pressed="edges"
            :disabled="pointCloud"
            :disabled-reason="POINT_CLOUD_REASON"
            @click="edges = !edges"
          />
        </div>

        <Model3DToolButton
          icon="grid"
          label="그리드"
          shortcut="G"
          :pressed="gridVisible"
          @click="gridVisible = !gridVisible"
        />

        <template v-if="!compact">
          <template v-for="(group, index) in toolGroups" :key="index">
            <span class="v3d-toolbar__sep" aria-hidden="true" />
            <Model3DToolButton
              v-for="tool in group"
              :key="tool.id"
              :icon="tool.icon"
              :label="tool.label"
              :shortcut="tool.shortcut"
              :pressed="tool.pressed"
              :menu="tool.kind === 'menu'"
              :expanded="openMenu === tool.id"
              :controls="menuDomId(tool.id as MenuId)"
              :disabled="tool.disabled"
              :disabled-reason="tool.reason"
              @click="runTool(tool, $event)"
            />
          </template>
        </template>
        <template v-else>
          <span class="v3d-toolbar__sep" aria-hidden="true" />
          <Model3DToolButton
            icon="more"
            label="더보기"
            menu
            :expanded="moreExpanded"
            :controls="menuDomId(openMenu ?? 'more')"
            @click="toggleMenu('more', $event)"
          />
        </template>
      </template>
    </div>

    <p
      class="v3d-toolbar__title"
      :title="!isDesktop ? props.filename : undefined"
      :aria-hidden="isDesktop || undefined"
    >
      {{ !isDesktop ? props.filename : '' }}
    </p>

    <div class="v3d-toolbar__links">
      <a
        v-if="!isDesktop"
        class="v3d-icon-link"
        :href="APP_LATEST_RELEASE_URL"
        target="_blank"
        rel="noopener noreferrer"
        data-download-release-link
        title="데스크톱 앱 다운로드 (GitHub 최신 릴리즈)"
        aria-label="데스크톱 앱 다운로드"
      >
        <Model3DIcon name="download-app" :size="14" />
      </a>
      <RouterLink
        class="v3d-icon-link"
        to="/licenses"
        title="오픈소스 라이선스"
        aria-label="라이선스"
      >
        <Model3DIcon name="license" :size="14" />
      </RouterLink>
      <DesktopWindowControls @home="emit('home')" />
    </div>

    <div
      v-if="openMenu"
      :id="menuDomId(openMenu)"
      ref="popover"
      class="v3d-popover v3d-surface"
      :class="`v3d-popover--${openMenu}`"
      role="group"
      :aria-labelledby="menuTitleId(openMenu)"
      :style="{ left: `${menuPosition.left}px`, top: `${menuPosition.top}px` }"
      @keydown.esc.stop.prevent="closeMenu(true)"
    >
      <p :id="menuTitleId(openMenu)" class="v3d-popover__title">
        {{ MENU_TITLES[openMenu] }}
      </p>

      <template v-if="openMenu === 'more'">
        <ul class="v3d-list">
          <template v-for="(group, index) in toolGroups" :key="index">
            <li v-if="index > 0" role="presentation">
              <hr class="v3d-popover__rule" />
            </li>
            <li v-for="tool in group" :key="tool.id">
              <button
                type="button"
                class="v3d-option v3d-option--tool"
                :disabled="tool.disabled"
                :title="tool.disabled ? tool.reason : undefined"
                :aria-pressed="tool.kind === 'toggle' || tool.id === 'section' ? Boolean(tool.pressed) : undefined"
                :aria-haspopup="tool.kind === 'menu' ? 'true' : undefined"
                @click="runTool(tool, $event, true)"
              >
                <Model3DIcon :name="tool.icon" :size="16" />
                <span>{{ tool.label }}</span>
                <Model3DIcon
                  v-if="tool.kind === 'menu'"
                  class="v3d-option__chevron"
                  name="chevron"
                  :size="12"
                />
              </button>
            </li>
          </template>
        </ul>
      </template>

      <template v-else-if="openMenu === 'model-color'">
        <button
          type="button"
          class="v3d-chip"
          :aria-pressed="modelColor === null"
          @click="modelColor = null"
        >
          원본 색상으로 복원
        </button>
        <div class="v3d-swatches">
          <button
            v-for="swatch in MODEL_SWATCHES"
            :key="swatch.id"
            type="button"
            class="v3d-swatch"
            :style="{ backgroundColor: `var(--v3d-swatch-${swatch.id})` }"
            :title="swatch.label"
            :aria-label="swatch.label"
            :aria-pressed="modelColor === swatch.hex"
            @click="modelColor = swatch.hex"
          />
        </div>
      </template>

      <template v-else-if="openMenu === 'bg-color'">
        <button
          type="button"
          class="v3d-chip"
          :aria-pressed="backgroundColor === null"
          @click="backgroundColor = null"
        >
          테마 기본색으로 복원
        </button>
        <div class="v3d-swatches">
          <button
            v-for="swatch in BACKGROUND_SWATCHES"
            :key="swatch.id"
            type="button"
            class="v3d-swatch"
            :style="{ backgroundColor: `var(--v3d-swatch-${swatch.id})` }"
            :title="swatch.label"
            :aria-label="swatch.label"
            :aria-pressed="backgroundColor === swatch.hex"
            @click="backgroundColor = swatch.hex"
          />
        </div>
      </template>

      <template v-else-if="openMenu === 'scene'">
        <ul class="v3d-list">
          <li v-for="preset in SCENE_PRESETS" :key="preset.id">
            <button
              type="button"
              class="v3d-option"
              :aria-pressed="scenePreset === preset.id"
              @click="scenePreset = preset.id"
            >
              {{ preset.label }}
            </button>
          </li>
        </ul>
      </template>

      <template v-else-if="openMenu === 'light'">
        <label
          v-for="slider in lightingSliders"
          :key="slider.key"
          class="v3d-slider"
        >
          <span class="v3d-slider__label">{{ slider.label }}</span>
          <input
            type="range"
            min="0"
            :max="slider.max"
            step="0.05"
            :value="lighting[slider.key]"
            @input="setLighting(slider.key, $event)"
          />
          <output class="v3d-slider__value">
            {{ lighting[slider.key].toFixed(2) }}
          </output>
        </label>
        <button
          type="button"
          class="v3d-chip"
          :disabled="lightingIsDefault"
          @click="resetLighting"
        >
          기본값 복원
        </button>
      </template>

      <template v-else-if="openMenu === 'camera'">
        <div class="v3d-grid">
          <button
            v-for="preset in CAMERA_PRESETS"
            :key="preset.id"
            type="button"
            class="v3d-chip"
            @click="emit('cameraPreset', preset.id)"
          >
            {{ preset.label }}
          </button>
        </div>
        <div class="v3d-segment" role="group" aria-label="투영 방식">
          <button
            type="button"
            :aria-pressed="projection === 'perspective'"
            @click="projection = 'perspective'"
          >
            원근
          </button>
          <button
            type="button"
            :aria-pressed="projection === 'orthographic'"
            @click="projection = 'orthographic'"
          >
            직교
          </button>
        </div>
        <div class="v3d-segment" role="group" aria-label="위 방향 축">
          <button
            type="button"
            :aria-pressed="upAxis === 'y'"
            @click="upAxis = 'y'"
          >
            Up Y
          </button>
          <button
            type="button"
            :aria-pressed="upAxis === 'z'"
            @click="upAxis = 'z'"
          >
            Up Z
          </button>
        </div>
      </template>

      <template v-else-if="openMenu === 'section'">
        <div class="v3d-segment" role="group" aria-label="절단 축">
          <button
            v-for="axis in (['x', 'y', 'z'] as const)"
            :key="axis"
            type="button"
            :aria-pressed="section.enabled && section.axis === axis"
            @click="pickSectionAxis(axis)"
          >
            {{ axis.toUpperCase() }}
          </button>
        </div>
        <label class="v3d-slider">
          <span class="v3d-slider__label">위치</span>
          <input
            type="range"
            min="-100"
            max="100"
            step="1"
            :value="section.position"
            :disabled="!section.enabled"
            @input="setSectionPosition"
          />
          <output class="v3d-slider__value">{{ section.position }}</output>
        </label>
        <div class="v3d-row">
          <button
            type="button"
            class="v3d-chip"
            :aria-pressed="section.flip"
            :disabled="!section.enabled"
            @click="toggleSectionFlip"
          >
            방향 반전
          </button>
          <button
            type="button"
            class="v3d-chip"
            :disabled="!section.enabled"
            @click="disableSection"
          >
            끄기
          </button>
        </div>
      </template>

      <template v-else-if="openMenu === 'export'">
        <ul class="v3d-list">
          <li v-for="option in primaryExports" :key="option.id">
            <button
              type="button"
              class="v3d-option"
              :disabled="busy"
              @click="pickExport(option.id)"
            >
              {{ option.label }}
            </button>
          </li>
        </ul>
        <hr class="v3d-popover__rule" />
        <ul class="v3d-list">
          <li v-for="option in otherExports" :key="option.id">
            <button
              type="button"
              class="v3d-option"
              :disabled="busy"
              @click="pickExport(option.id)"
            >
              {{ option.label }}
            </button>
          </li>
        </ul>
      </template>
    </div>
  </header>
</template>

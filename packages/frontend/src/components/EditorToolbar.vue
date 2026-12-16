<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted } from 'vue';
import DesktopWindowControls from '@/components/DesktopWindowControls.vue';
import { APP_LATEST_RELEASE_URL } from '@/config/app';
import { useDesktopTitleBar } from '@/composables/useDesktopTitleBar';
import {
  formatFilenameWithStatus,
  type DocumentSaveStatus,
} from '@/composables/usePageTitle';
import {
  confirmUnsavedChanges,
  registerUnsavedChecker,
  type UnsavedConfirmAction,
} from '@/composables/useUnsavedGuard';

const isDesktop = computed(() => Boolean(window.sejongDesktop));

const props = withDefaults(
  defineProps<{
    filename: string;
    saveStatus?: DocumentSaveStatus;
    saveLabel?: string;
    showOpen?: boolean;
    showSave?: boolean;
    showExportActions?: boolean;
    showFilename?: boolean;
    showUtilityLinks?: boolean;
    busy?: boolean;
  }>(),
  {
    saveStatus: 'pristine',
    saveLabel: '다운로드',
    showOpen: true,
    showSave: true,
    showExportActions: false,
    showFilename: true,
    showUtilityLinks: true,
    busy: false,
  },
);

const displayFilename = computed(() =>
  formatFilenameWithStatus(props.filename, props.saveStatus),
);

const emit = defineEmits<{
  open: [];
  save: [];
  exportSvg: [];
  exportPng: [];
  close: [];
}>();

async function confirmIfModified(
  action: UnsavedConfirmAction = 'leave',
): Promise<boolean> {
  if (props.saveStatus !== 'modified') return true;
  return confirmUnsavedChanges(action);
}

async function onRequestHome() {
  if (!(await confirmIfModified('leave'))) return;
  emit('close');
}

// Desktop: the integrated titlebar shows the file name and the home chip. Views with their own
// titlebar state (priority 0) override this default.
useDesktopTitleBar(
  () => ({
    title: props.filename,
    saveStatus: props.saveStatus,
    showHome: true,
    onHome: onRequestHome,
  }),
  { priority: -1 },
);

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (props.saveStatus !== 'modified') return;
  event.preventDefault();
  event.returnValue = '';
}

let unregisterUnsaved: (() => void) | undefined;
let listeningBeforeUnload = false;

function startGuard() {
  if (!unregisterUnsaved) {
    unregisterUnsaved = registerUnsavedChecker(() => props.saveStatus === 'modified');
  }
  if (!listeningBeforeUnload) {
    window.addEventListener('beforeunload', onBeforeUnload);
    listeningBeforeUnload = true;
  }
}

function stopGuard() {
  unregisterUnsaved?.();
  unregisterUnsaved = undefined;
  if (listeningBeforeUnload) {
    window.removeEventListener('beforeunload', onBeforeUnload);
    listeningBeforeUnload = false;
  }
}

onMounted(startGuard);
onActivated(startGuard);
onDeactivated(stopGuard);
onUnmounted(stopGuard);
</script>

<template>
  <header class="toolbar" :class="{ 'toolbar--actions-right': Boolean($slots.right) }">
    <div class="toolbar__left">
      <button
        v-if="showOpen"
        type="button"
        class="toolbar__btn"
        data-open-button
        :disabled="busy"
        @click="$emit('open')"
      >
        열기
      </button>
      <slot name="left" />
      <button
        v-if="showSave"
        type="button"
        class="toolbar__btn"
        data-save-button
        :disabled="busy"
        @click="$emit('save')"
      >
        {{ saveLabel }}
      </button>
      <button
        v-if="showExportActions"
        type="button"
        class="toolbar__btn"
        :disabled="busy"
        @click="$emit('exportSvg')"
      >
        SVG
      </button>
      <button
        v-if="showExportActions"
        type="button"
        class="toolbar__btn"
        :disabled="busy"
        @click="$emit('exportPng')"
      >
        PNG
      </button>
    </div>
    <p
      class="toolbar__title"
      :title="showFilename && !isDesktop ? displayFilename : undefined"
      :aria-hidden="!showFilename || isDesktop"
    >
      {{ showFilename && !isDesktop ? displayFilename : '' }}
    </p>
    <div class="toolbar__right">
      <div v-if="$slots.right" class="toolbar__right-actions">
        <slot name="right" />
      </div>
      <a
        v-if="showUtilityLinks && !isDesktop"
        class="toolbar__icon-link"
        :href="APP_LATEST_RELEASE_URL"
        target="_blank"
        rel="noopener noreferrer"
        data-download-release-link
        title="데스크톱 앱 다운로드 (GitHub 최신 릴리즈)"
        aria-label="데스크톱 앱 다운로드"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M8 2.5v7" />
          <path d="M5.25 7.25L8 10l2.75-2.75" />
          <path d="M2.5 11.25v1.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.25" />
        </svg>
      </a>
      <RouterLink
        v-if="showUtilityLinks"
        class="toolbar__icon-link"
        to="/licenses"
        title="오픈소스 라이선스"
        aria-label="라이선스"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 7.2v3.6M8 4.9h.01" />
        </svg>
      </RouterLink>
      <DesktopWindowControls @home="onRequestHome" />
    </div>
  </header>
</template>

<style scoped>
.toolbar {
  flex: 0 0 auto;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 0.5rem;
  min-height: 40px;
  padding: 0.35rem 0.75rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  z-index: 2;
  user-select: none;
}

.toolbar__left {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  justify-self: start;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}

.toolbar__left:empty {
  display: none;
}

.toolbar__left::-webkit-scrollbar {
  display: none;
}

.toolbar__right {
  display: flex;
  gap: 2px;
  align-items: center;
  justify-self: end;
}

.toolbar__right-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  margin-right: 0.35rem;
  padding-right: 0.5rem;
  border-right: 1px solid var(--border);
  -webkit-app-region: no-drag;
}

.toolbar__right-actions:empty {
  display: none;
}

.toolbar__right-actions :deep(button),
.toolbar__right-actions :deep(a) {
  -webkit-app-region: no-drag;
}

.toolbar--actions-right {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}

.toolbar--actions-right .toolbar__title {
  flex: 1 1 auto;
  min-width: 0;
  max-width: none;
  text-align: left;
}

.toolbar--actions-right .toolbar__right {
  margin-left: auto;
  flex: 0 0 auto;
}

.toolbar__title {
  margin: 0;
  max-width: min(40vw, 28rem);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--ink);
}

.toolbar__btn {
  border: 1px solid var(--border);
  padding: 0.3rem 0.7rem;
  border-radius: 4px;
  font-weight: 600;
  font-size: 0.8rem;
  cursor: pointer;
  font-family: inherit;
  background: var(--surface);
  color: var(--ink);
  -webkit-app-region: no-drag;
}

.toolbar__btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.toolbar__btn:disabled {
  opacity: 0.55;
  cursor: wait;
}

.toolbar__icon-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 26px;
  border-radius: 4px;
  color: var(--ink);
  opacity: 0.75;
  text-decoration: none;
  transition: background-color 0.12s ease, opacity 0.12s ease;
  -webkit-app-region: no-drag;
}

.toolbar__icon-link:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--ink) 8%, transparent);
}

@media (max-width: 640px) {
  .toolbar {
    grid-template-columns: minmax(0, 1fr) auto;
    min-height: 48px;
    padding: 0.4rem 0.55rem;
  }

  .toolbar__title {
    display: none;
  }

  .toolbar__link {
    display: none;
  }

  .toolbar__btn {
    min-height: 2.5rem;
    padding: 0.4rem 0.75rem;
  }

  .toolbar--actions-right {
    flex-wrap: wrap;
  }

  .toolbar--actions-right .toolbar__right {
    max-width: 100%;
    flex-wrap: wrap;
    justify-content: flex-end;
    row-gap: 0.35rem;
  }

  .toolbar__right-actions {
    flex-wrap: wrap;
    border-right: none;
    padding-right: 0;
    margin-right: 0.15rem;
  }
}
</style>

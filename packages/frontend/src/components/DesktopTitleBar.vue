<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { APP_DISPLAY_NAME } from '@/config/app';
import { useDesktopTitleBarState } from '@/composables/useDesktopTitleBar';
import { useDesktopUpdate } from '@/composables/useDesktopUpdate';

const isDesktop = computed(() => Boolean(window.sejongDesktop));
const router = useRouter();
const logoUrl = '/icons/icon.svg';

const {
  title,
  saveStatus,
  showHome,
  isHome,
  onHome,
  quickActions,
  theme,
  isFullScreen,
  isMac,
} = useDesktopTitleBarState();
const { updateState, isChecking: checkingUpdate, checkForUpdates } = useDesktopUpdate();

const barStyle = computed(() => ({
  '--titlebar-bg': theme.value.backgroundColor,
  '--titlebar-fg': theme.value.color,
}));

const appVersion = computed(() => {
  const raw =
    updateState.value?.currentVersion ||
    (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '');
  const trimmed = raw.trim().replace(/^v/i, '');
  return trimmed ? `v${trimmed}` : '';
});

function formatDateYmd(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

const versionMetaLine = computed(() => {
  const updated =
    typeof __APP_UPDATED_AT__ === 'string' ? formatDateYmd(__APP_UPDATED_AT__) : '';
  return [appVersion.value, updated ? `마지막 배포 ${updated}` : '']
    .filter(Boolean)
    .join(' · ');
});

const updateButtonAriaLabel = computed(() =>
  versionMetaLine.value ? `업데이트 확인 (${versionMetaLine.value})` : '업데이트 확인',
);

const statusLabel = computed(() => {
  if (saveStatus.value === 'modified') return '수정됨';
  if (saveStatus.value === 'saved') return '저장됨';
  return '';
});

function goHome() {
  if (onHome.value) {
    onHome.value();
    return;
  }
  void router?.push({ name: 'home' });
}
</script>

<template>
  <header
    v-if="isDesktop"
    class="titlebar"
    :class="{
      'titlebar--mac': isMac,
      'titlebar--mac-fullscreen': isMac && isFullScreen,
      'titlebar--win-fullscreen': !isMac && isFullScreen,
      'titlebar--light': theme.isLight,
      'titlebar--bordered': theme.borderBottom,
    }"
    :style="barStyle"
    role="banner"
  >
    <div class="titlebar__left">
      <button
        v-if="showHome"
        type="button"
        class="titlebar__chip"
        data-titlebar-action="home"
        title="홈으로 이동"
        aria-label="홈"
        @click="goHome"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2.5 6.8L8 2.2l5.5 4.6v6.2a1 1 0 0 1-1 1h-3v-4h-3v4h-3a1 1 0 0 1-1-1V6.8z" />
        </svg>
        <span>홈</span>
      </button>
      <div v-if="isHome" class="titlebar__brand">
        <img :src="logoUrl" alt="" width="16" height="16" draggable="false" />
        <span>{{ APP_DISPLAY_NAME }}</span>
      </div>
      <div
        v-if="quickActions.showSave || quickActions.showUndoRedo"
        class="titlebar__quick"
        role="group"
        aria-label="빠른 실행"
      >
        <button
          v-if="quickActions.showSave"
          type="button"
          class="titlebar__icon-btn"
          data-titlebar-action="save"
          title="저장 (Ctrl/Cmd+S)"
          aria-label="저장"
          :disabled="quickActions.saving"
          @click="quickActions.onSave?.()"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 2.5h8.2L13.5 4.8V12.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
            <path d="M5 2.5v3.2h5V2.5M5 13.5V9.5h6v4" />
          </svg>
        </button>
        <template v-if="quickActions.showUndoRedo">
          <button
            type="button"
            class="titlebar__icon-btn"
            data-titlebar-action="undo"
            title="실행 취소"
            aria-label="실행 취소"
            :disabled="!quickActions.canUndo"
            @click="quickActions.onUndo?.()"
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5.5 3.5L2.8 6.2l2.7 2.7" />
              <path d="M3 6.2h5.6a3.9 3.9 0 0 1 0 7.8H6.5" />
            </svg>
          </button>
          <button
            type="button"
            class="titlebar__icon-btn"
            data-titlebar-action="redo"
            title="다시 실행"
            aria-label="다시 실행"
            :disabled="!quickActions.canRedo"
            @click="quickActions.onRedo?.()"
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M10.5 3.5l2.7 2.7-2.7 2.7" />
              <path d="M13 6.2H7.4a3.9 3.9 0 0 0 0 7.8h2.1" />
            </svg>
          </button>
        </template>
      </div>
    </div>

    <div class="titlebar__center">
      <template v-if="!isHome">
        <span v-if="title" class="titlebar__title">{{ title }}</span>
        <span
          v-if="statusLabel"
          class="titlebar__badge"
          :class="`titlebar__badge--${saveStatus}`"
        >{{ statusLabel }}</span>
      </template>
    </div>

    <div class="titlebar__right">
      <template v-if="isHome">
        <span class="titlebar__tooltip-wrap">
          <button
            type="button"
            class="titlebar__icon-btn"
            :class="{ 'titlebar__icon-btn--spin': checkingUpdate }"
            data-titlebar-action="update-check"
            :disabled="checkingUpdate"
            :aria-label="updateButtonAriaLabel"
            @click="checkForUpdates"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65" />
              <path d="M13.5 2.5v2.75h-2.75" />
            </svg>
          </button>
          <span class="titlebar__tooltip" role="tooltip">
            <strong>{{ checkingUpdate ? '업데이트 확인 중…' : '업데이트 확인' }}</strong>
            <span v-if="versionMetaLine">{{ versionMetaLine }}</span>
          </span>
        </span>
        <span class="titlebar__tooltip-wrap">
          <RouterLink
            class="titlebar__icon-btn"
            to="/licenses"
            data-titlebar-action="licenses"
            aria-label="오픈소스 라이선스"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 7.2v3.6M8 4.9h.01" />
            </svg>
          </RouterLink>
          <span class="titlebar__tooltip" role="tooltip">
            <strong>오픈소스 라이선스</strong>
          </span>
        </span>
      </template>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1000;
  height: 36px;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  padding-left: max(10px, env(titlebar-area-x, 0px));
  /* Leave room for the Windows caption buttons (titleBarOverlay), which `titlebar-area-width` reports. */
  padding-right: max(138px, calc(100vw - env(titlebar-area-width, calc(100vw - 138px))));
  background: var(--titlebar-bg, var(--surface));
  color: var(--titlebar-fg, var(--ink));
  user-select: none;
  -webkit-user-select: none;
  -webkit-app-region: drag;
  transition: background-color 0.18s ease, color 0.18s ease, padding-left 0.18s ease, padding-right 0.18s ease;
}

.titlebar--bordered {
  box-shadow: inset 0 -1px 0 var(--border, rgba(128, 128, 128, 0.25));
}

/* Windows/Linux fullscreen hides the caption overlay buttons, so drop the reserved right inset. */
.titlebar--win-fullscreen {
  padding-right: 12px;
}

/* Leave room for the macOS traffic lights; they move away in fullscreen. */
.titlebar--mac {
  padding-left: 78px;
  padding-right: 12px;
}

.titlebar--mac-fullscreen {
  padding-left: 12px;
}

.titlebar__left,
.titlebar__right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.titlebar__right {
  justify-content: flex-end;
}

/* Never block native drag / double-click maximize with the title text. */
.titlebar__center {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  max-width: min(46vw, 36rem);
  pointer-events: none;
}

.titlebar__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8rem;
  font-weight: 600;
}

.titlebar__badge {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 0.68rem;
  font-weight: 600;
  line-height: 1.5;
  background: color-mix(in srgb, currentColor 16%, transparent);
}

.titlebar__badge--modified {
  background: color-mix(in srgb, currentColor 24%, transparent);
}

.titlebar__brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
}

.titlebar__brand img {
  display: block;
}

.titlebar__quick {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  -webkit-app-region: no-drag;
}

.titlebar__chip,
.titlebar__icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-decoration: none;
  font: inherit;
  transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
  -webkit-app-region: no-drag;
}

.titlebar__chip {
  gap: 5px;
  height: 24px;
  padding: 0 9px 0 7px;
  border-radius: 6px;
  border-color: color-mix(in srgb, currentColor 22%, transparent);
  font-size: 0.76rem;
  font-weight: 600;
}

.titlebar__icon-btn {
  width: 28px;
  height: 24px;
  padding: 0;
  border-radius: 5px;
  opacity: 0.88;
}

.titlebar__chip:hover:not(:disabled),
.titlebar__icon-btn:hover:not(:disabled) {
  opacity: 1;
  background: color-mix(in srgb, currentColor 16%, transparent);
}

.titlebar__chip:focus-visible,
.titlebar__icon-btn:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

.titlebar__icon-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.titlebar__icon-btn--spin svg {
  animation: titlebar-spin 0.9s linear infinite;
}

@keyframes titlebar-spin {
  to {
    transform: rotate(360deg);
  }
}

.titlebar__tooltip-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  -webkit-app-region: no-drag;
}

.titlebar__tooltip {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--card);
  color: var(--ink);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.14);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 0.14s ease, transform 0.14s ease;
  font-variant-numeric: tabular-nums;
}

.titlebar__tooltip strong {
  font-size: 0.76rem;
  font-weight: 600;
}

.titlebar__tooltip span {
  font-size: 0.72rem;
  color: var(--muted);
}

.titlebar__tooltip-wrap:hover .titlebar__tooltip,
.titlebar__tooltip-wrap:focus-within .titlebar__tooltip {
  opacity: 1;
  transform: translateY(0);
}
</style>

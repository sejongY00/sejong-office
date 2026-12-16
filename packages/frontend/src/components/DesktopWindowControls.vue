<script setup lang="ts">
import { computed } from 'vue';

withDefaults(
  defineProps<{
    /** Kept for call-site compatibility; desktop home navigation lives in the integrated titlebar. */
    showHome?: boolean;
    /** Show the close (go home) icon button when running in a standard web browser. */
    showBrowserClose?: boolean;
    /** Kept for call-site compatibility; the native close button is guarded in the main process. */
    beforeCloseApp?: () => boolean | Promise<boolean>;
  }>(),
  {
    showHome: true,
    showBrowserClose: true,
    beforeCloseApp: undefined,
  },
);

const emit = defineEmits<{
  home: [];
}>();

// Desktop mode renders nothing: OS-native window buttons plus the integrated DesktopTitleBar
// own window controls, so there are no duplicate [홈 최소화 최대화 닫기] buttons.
const isDesktop = computed(() => Boolean(window.sejongDesktop));

function onHome() {
  emit('home');
}
</script>

<template>
  <button
    v-if="!isDesktop && showBrowserClose"
    type="button"
    class="win-controls__btn"
    data-win-action="browser-close"
    title="닫기"
    aria-label="닫기"
    @click="onHome"
  >
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  </button>
</template>

<style scoped>
.win-controls__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  background: transparent;
  color: var(--ink);
  opacity: 0.82;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease,
    opacity 0.12s ease;
  -webkit-app-region: no-drag;
}

.win-controls__btn svg {
  display: block;
  pointer-events: none;
}

.win-controls__btn:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--ink) 8%, transparent);
}
</style>

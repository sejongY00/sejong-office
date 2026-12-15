<script setup lang="ts">
export type Model3DIconName =
  | 'open'
  | 'reset'
  | 'solid'
  | 'wire'
  | 'xray'
  | 'edges'
  | 'grid'
  | 'model-color'
  | 'bg-color'
  | 'scene'
  | 'light'
  | 'spin'
  | 'camera'
  | 'measure'
  | 'section'
  | 'print'
  | 'info'
  | 'download'
  | 'capture'
  | 'eye'
  | 'eye-off'
  | 'close'
  | 'chevron'
  | 'download-app'
  | 'license'
  | 'more';

defineProps<{ name: Model3DIconName; size?: number }>();
</script>

<template>
  <svg
    viewBox="0 0 16 16"
    :width="size ?? 16"
    :height="size ?? 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'open'">
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7z" />
    </template>
    <template v-else-if="name === 'reset'">
      <path d="M2.5 8a5.5 5.5 0 1 0 1.8-4.07" />
      <path d="M2.5 2.5v3h3" />
    </template>
    <template v-else-if="name === 'solid'">
      <path d="M8 1.8l5.2 2.9v6.6L8 14.2l-5.2-2.9V4.7L8 1.8z" />
      <path d="M2.8 4.7L8 7.6l5.2-2.9M8 7.6v6.6" />
    </template>
    <template v-else-if="name === 'wire'">
      <path d="M8 1.8l5.2 2.9v6.6L8 14.2l-5.2-2.9V4.7L8 1.8z" />
      <path d="M2.8 4.7L8 7.6l5.2-2.9M8 7.6v6.6" stroke-dasharray="1.6 1.6" />
    </template>
    <template v-else-if="name === 'xray'">
      <rect x="2.5" y="5.5" width="8" height="8" rx="1" />
      <path d="M5.5 5.5V3.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2" stroke-dasharray="1.8 1.6" />
    </template>
    <template v-else-if="name === 'edges'">
      <path d="M8 1.8l5.2 2.9v6.6L8 14.2l-5.2-2.9V4.7L8 1.8z" stroke-width="2.1" />
      <path d="M2.8 4.7L8 7.6l5.2-2.9M8 7.6v6.6" stroke-width="1" />
    </template>
    <template v-else-if="name === 'grid'">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
      <path d="M2.5 6.2h11M2.5 9.8h11M6.2 2.5v11M9.8 2.5v11" />
    </template>
    <template v-else-if="name === 'model-color'">
      <path d="M8 1.8l5.2 2.9v6.6L8 14.2l-5.2-2.9V4.7L8 1.8z" />
      <path d="M8 7.6l5.2-2.9v6.6L8 14.2V7.6z" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'bg-color'">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M2.5 13.5l11-11v9.5a1.5 1.5 0 0 1-1.5 1.5H2.5z" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'scene'">
      <circle cx="5.2" cy="5.2" r="1.6" />
      <path d="M1.8 13.2l4-4.6 2.6 2.8 2-2.2 3.8 4" />
      <rect x="1.8" y="2" width="12.4" height="12" rx="1.5" />
    </template>
    <template v-else-if="name === 'light'">
      <path d="M5.5 11.2c0-.8-.2-1-.8-1.7A4 4 0 1 1 11.3 9.5c-.6.7-.8.9-.8 1.7" />
      <path d="M6 13.2h4M6.8 14.6h2.4" />
    </template>
    <template v-else-if="name === 'spin'">
      <path d="M13.5 8a5.5 5.5 0 0 1-9.4 3.9" />
      <path d="M2.5 8a5.5 5.5 0 0 1 9.4-3.9" />
      <path d="M12.2 1.8v2.6H9.6M3.8 14.2v-2.6h2.6" />
    </template>
    <template v-else-if="name === 'camera'">
      <path d="M2 5.2A1.2 1.2 0 0 1 3.2 4h1.5l1-1.5h4.6l1 1.5h1.5A1.2 1.2 0 0 1 14 5.2v6.6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V5.2z" />
      <circle cx="8" cy="8.4" r="2.4" />
    </template>
    <template v-else-if="name === 'measure'">
      <path d="M1.8 10.4l8.6-8.6 3.8 3.8-8.6 8.6-3.8-3.8z" />
      <path d="M5 7.2l1.6 1.6M7 5.2l1 1M3.4 8.8l1 1M9 3.2l1.6 1.6" />
    </template>
    <template v-else-if="name === 'section'">
      <path d="M2.5 6.2L8 3l5.5 3.2v5.1L8 14.5l-5.5-3.2V6.2z" />
      <path d="M1.5 9.2L8 5.6l6.5 3.6" stroke-dasharray="1.8 1.4" />
    </template>
    <template v-else-if="name === 'print'">
      <path d="M4.5 6V2.5h7V6M4.5 11.5h-1A1.5 1.5 0 0 1 2 10V7.5A1.5 1.5 0 0 1 3.5 6h9A1.5 1.5 0 0 1 14 7.5V10a1.5 1.5 0 0 1-1.5 1.5h-1" />
      <rect x="4.5" y="9.5" width="7" height="4.2" rx=".6" />
    </template>
    <template v-else-if="name === 'info'">
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.4v3.6M8 5h.01" />
    </template>
    <template v-else-if="name === 'download'">
      <path d="M8 2v7.5M5 6.8l3 3 3-3M2.5 11.5v1a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-1" />
    </template>
    <template v-else-if="name === 'capture'">
      <path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2" />
      <circle cx="8" cy="8" r="2" />
    </template>
    <template v-else-if="name === 'eye'">
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </template>
    <template v-else-if="name === 'eye-off'">
      <path d="M6.4 3.7A6.6 6.6 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a11 11 0 0 1-1.7 2.2M9.7 12.2a6.4 6.4 0 0 1-1.7.3C4 12.5 1.5 8 1.5 8a11 11 0 0 1 2.4-2.9" />
      <path d="M6.6 6.6a1.9 1.9 0 0 0 2.8 2.6M2.5 2.5l11 11" />
    </template>
    <template v-else-if="name === 'close'">
      <path d="M4 4l8 8M12 4l-8 8" />
    </template>
    <template v-else-if="name === 'chevron'">
      <path d="M6 3.5L10.5 8 6 12.5" />
    </template>
    <template v-else-if="name === 'download-app'">
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.2" />
      <path d="M6 14h4M8 11v3" />
    </template>
    <template v-else-if="name === 'license'">
      <path d="M4 1.8h5.2L12.5 5v8.2a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z" />
      <path d="M9 1.8V5h3.5M5.5 8h5M5.5 10.5h5" />
    </template>
    <template v-else-if="name === 'more'">
      <circle cx="3.5" cy="8" r="1" fill="currentColor" />
      <circle cx="8" cy="8" r="1" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" />
    </template>
  </svg>
</template>

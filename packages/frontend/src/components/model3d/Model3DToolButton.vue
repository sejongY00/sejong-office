<script setup lang="ts">
import { computed } from 'vue';
import type { Model3DIconName } from './Model3DIcon.vue';
import Model3DIcon from './Model3DIcon.vue';

const props = withDefaults(
  defineProps<{
    icon: Model3DIconName;
    label: string;
    shortcut?: string;
    pressed?: boolean;
    menu?: boolean;
    expanded?: boolean;
    controls?: string;
    disabled?: boolean;
    /** Why the tool is off; shown as the tooltip while disabled. */
    disabledReason?: string;
  }>(),
  // Without this Vue casts an absent boolean to false and every button reports aria-pressed.
  { pressed: undefined },
);

const tooltip = computed(() => {
  if (props.disabled && props.disabledReason) {
    return `${props.label}: ${props.disabledReason}`;
  }
  return props.shortcut ? `${props.label} (${props.shortcut})` : props.label;
});
</script>

<template>
  <button
    type="button"
    class="tool"
    :class="{ 'is-open': expanded, 'tool--menu': menu }"
    :title="tooltip"
    :aria-label="label"
    :aria-pressed="pressed === undefined ? undefined : pressed"
    :aria-haspopup="menu ? 'true' : undefined"
    :aria-expanded="menu ? Boolean(expanded) : undefined"
    :aria-controls="expanded ? controls : undefined"
    :aria-keyshortcuts="shortcut"
    :disabled="disabled"
  >
    <Model3DIcon :name="icon" />
    <span class="tool__label">{{ label }}</span>
    <Model3DIcon v-if="menu" class="tool__chevron" name="chevron" :size="10" />
  </button>
</template>

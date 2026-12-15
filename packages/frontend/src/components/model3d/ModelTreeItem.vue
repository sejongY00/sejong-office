<script setup lang="ts">
import type { ModelTreeNode } from '@/integrations/model3d/types';
import Model3DIcon from './Model3DIcon.vue';

defineOptions({ name: 'ModelTreeItem' });

const props = defineProps<{
  node: ModelTreeNode;
  depth?: number;
  selectedKey?: string | null;
  hiddenKeys?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  select: [key: string | null];
  toggleVisible: [key: string];
}>();

function isHidden(node: ModelTreeNode) {
  if (!node.meshInstanceKey || !props.hiddenKeys) return false;
  return props.hiddenKeys.has(node.meshInstanceKey);
}

function onSelect(node: ModelTreeNode) {
  if (node.meshInstanceKey) emit('select', node.meshInstanceKey);
}
</script>

<template>
  <li class="tree-item">
    <details :open="(depth ?? 0) < 1 && node.children.length > 0">
      <summary
        :class="{
          'tree-leaf': !node.children.length,
          'tree-selected':
            node.meshInstanceKey && node.meshInstanceKey === selectedKey,
          'tree-hidden': isHidden(node),
        }"
        @click.stop="onSelect(node)"
      >
        <button
          v-if="node.meshInstanceKey"
          type="button"
          class="tree-vis"
          :title="isHidden(node) ? '표시' : '숨기기'"
          :aria-label="isHidden(node) ? '표시' : '숨기기'"
          @click.stop.prevent="emit('toggleVisible', node.meshInstanceKey!)"
        >
          <Model3DIcon :name="isHidden(node) ? 'eye-off' : 'eye'" :size="14" />
        </button>
        <span class="tree-name">{{ node.name }}</span>
        <small class="tree-type">{{ node.type }}</small>
      </summary>
      <ul v-if="node.children.length">
        <ModelTreeItem
          v-for="child in node.children"
          :key="child.id"
          :node="child"
          :depth="(depth ?? 0) + 1"
          :selected-key="selectedKey"
          :hidden-keys="hiddenKeys"
          @select="emit('select', $event)"
          @toggle-visible="emit('toggleVisible', $event)"
        />
      </ul>
    </details>
  </li>
</template>

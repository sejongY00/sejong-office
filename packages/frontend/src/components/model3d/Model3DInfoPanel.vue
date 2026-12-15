<script setup lang="ts">
import { computed, ref } from 'vue';
import { formatNumber, toWidthDepthHeight } from '@/integrations/model3d/format';
import type {
  ModelPropertyGroup,
  ModelStats,
  ModelTreeNode,
  UpAxis,
} from '@/integrations/model3d/types';
import Model3DIcon from './Model3DIcon.vue';
import ModelTreeItem from './ModelTreeItem.vue';

type TabId = 'overview' | 'structure' | 'properties';

const props = defineProps<{
  stats: ModelStats | null;
  size: { x: number; y: number; z: number };
  upAxis: UpAxis;
  tree: ModelTreeNode | null;
  selectedKey: string | null;
  hiddenKeys: ReadonlySet<string>;
  propertyGroups: ModelPropertyGroup[];
}>();

const emit = defineEmits<{
  close: [];
  select: [key: string | null];
  toggleVisible: [key: string];
}>();

const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: '개요' },
  { id: 'structure', label: '구조' },
  { id: 'properties', label: '속성' },
];

const tab = ref<TabId>('overview');
const tabButtons = ref<HTMLButtonElement[]>([]);

const dimensions = computed(() => toWidthDepthHeight(props.size, props.upAxis));

const rows = computed(() => {
  const stats = props.stats;
  if (!stats) return [];
  const { w, d, h } = dimensions.value;
  return [
    {
      name: '치수 (W×D×H)',
      value: `${formatNumber(w)} × ${formatNumber(d)} × ${formatNumber(h)}`,
    },
    { name: '노드', value: stats.nodes.toLocaleString() },
    { name: '메시', value: stats.meshes.toLocaleString() },
    { name: '인스턴스', value: stats.meshInstances.toLocaleString() },
    { name: '정점', value: stats.vertices.toLocaleString() },
    { name: '삼각형', value: Math.round(stats.triangles).toLocaleString() },
    { name: '재질', value: stats.materials.toLocaleString() },
  ];
});

function onTabKeydown(event: KeyboardEvent, index: number) {
  let next = index;
  if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
  else if (event.key === 'ArrowLeft') next = (index + TABS.length - 1) % TABS.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = TABS.length - 1;
  else return;
  event.preventDefault();
  tab.value = TABS[next].id;
  tabButtons.value[next]?.focus();
}
</script>

<template>
  <section class="v3d-panel v3d-surface v3d-panel--info" aria-label="모델 정보">
    <header class="v3d-panel__head">
      <div class="v3d-tabs" role="tablist" aria-label="모델 정보 보기">
        <button
          v-for="(item, index) in TABS"
          :id="`v3d-tab-${item.id}`"
          :key="item.id"
          :ref="(el) => { if (el) tabButtons[index] = el as HTMLButtonElement; }"
          type="button"
          class="v3d-tab"
          role="tab"
          :aria-selected="tab === item.id"
          :aria-controls="`v3d-tabpanel-${item.id}`"
          :tabindex="tab === item.id ? 0 : -1"
          @click="tab = item.id"
          @keydown="onTabKeydown($event, index)"
        >
          {{ item.label }}
        </button>
      </div>
      <button
        type="button"
        class="v3d-panel__close"
        title="정보 패널 닫기"
        aria-label="정보 패널 닫기"
        @click="emit('close')"
      >
        <Model3DIcon name="close" :size="14" />
      </button>
    </header>

    <div
      :id="`v3d-tabpanel-${tab}`"
      class="v3d-panel__body"
      role="tabpanel"
      :aria-labelledby="`v3d-tab-${tab}`"
    >
      <template v-if="tab === 'overview'">
        <dl v-if="stats" class="v3d-facts">
          <div v-for="row in rows" :key="row.name">
            <dt>{{ row.name }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
        </dl>
        <p v-else class="v3d-muted">모델을 열면 정보를 표시합니다.</p>
      </template>

      <template v-else-if="tab === 'structure'">
        <ul v-if="tree" class="v3d-tree">
          <ModelTreeItem
            :node="tree"
            :selected-key="selectedKey"
            :hidden-keys="hiddenKeys"
            @select="emit('select', $event)"
            @toggle-visible="emit('toggleVisible', $event)"
          />
        </ul>
        <p v-else class="v3d-muted">모델 구조가 없습니다.</p>
      </template>

      <template v-else>
        <h2 class="v3d-panel__subtitle">
          {{ selectedKey ? '선택한 메시 속성' : '모델 속성' }}
        </h2>
        <template v-if="propertyGroups.length">
          <div
            v-for="group in propertyGroups"
            :key="group.name"
            class="v3d-prop-group"
          >
            <h3>{{ group.name }}</h3>
            <dl class="v3d-facts">
              <div v-for="row in group.properties" :key="row.name">
                <dt>{{ row.name }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </div>
        </template>
        <p v-else class="v3d-muted">속성 정보가 없습니다.</p>
      </template>
    </div>
  </section>
</template>

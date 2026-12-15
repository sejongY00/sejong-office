<script setup lang="ts">
import { computed } from 'vue';
import { formatNumber, toWidthDepthHeight } from '@/integrations/model3d/format';
import {
  evaluateBuildPlates,
  TOPOLOGY_TRIANGLE_LIMIT,
  type BuildPlateStatus,
  type ModelPrintReport,
} from '@/integrations/model3d/printCheck';
import type { UpAxis } from '@/integrations/model3d/types';
import Model3DIcon from './Model3DIcon.vue';

const props = defineProps<{
  report: ModelPrintReport | null;
  busy: boolean;
  upAxis: UpAxis;
}>();

const emit = defineEmits<{ close: [] }>();

const dimensions = computed(() =>
  props.report ? toWidthDepthHeight(props.report.size, props.upAxis) : null,
);

const plates = computed(() =>
  props.report ? evaluateBuildPlates(props.report.size, props.upAxis) : [],
);

const PLATE_LABEL: Record<BuildPlateStatus, string> = {
  fits: '적합',
  'fits-rotated': '회전 시 적합',
  exceeds: '초과',
};

type ResultTone = 'plain' | 'fail' | 'muted';

function checkResult(passed: boolean, skipped: boolean, empty: boolean) {
  if (empty) return { label: '해당 없음', tone: 'muted' as ResultTone };
  if (skipped) return { label: '생략', tone: 'muted' as ResultTone };
  return passed
    ? { label: '통과', tone: 'plain' as ResultTone }
    : { label: '실패', tone: 'fail' as ResultTone };
}

const checks = computed(() => {
  const report = props.report;
  if (!report) return [];
  const empty = report.triangleCount === 0;
  const skipped = report.topologySkipped;
  return [
    {
      name: '밀폐(Watertight)',
      ...checkResult(report.isWatertight, skipped, empty),
    },
    {
      name: '다양체(Manifold)',
      ...checkResult(report.isManifold, skipped, empty),
    },
  ];
});
</script>

<template>
  <section class="v3d-panel v3d-surface v3d-panel--print" aria-label="3D 프린트 체크">
    <header class="v3d-panel__head">
      <h2 class="v3d-panel__title">3D 프린트 체크</h2>
      <button
        type="button"
        class="v3d-panel__close"
        title="프린트 패널 닫기"
        aria-label="프린트 패널 닫기"
        @click="emit('close')"
      >
        <Model3DIcon name="close" :size="14" />
      </button>
    </header>

    <div class="v3d-panel__body">
      <p v-if="busy" class="v3d-muted" role="status">모델을 분석하는 중입니다.</p>
      <p v-else-if="!report" class="v3d-muted">모델을 열면 분석 결과를 표시합니다.</p>
      <template v-else>
        <dl class="v3d-facts">
          <div v-if="dimensions">
            <dt>치수 (W×D×H)</dt>
            <dd>
              {{ formatNumber(dimensions.w) }} × {{ formatNumber(dimensions.d) }}
              × {{ formatNumber(dimensions.h) }}
            </dd>
          </div>
          <div>
            <dt>표면적</dt>
            <dd>{{ formatNumber(report.surfaceArea, 2) }}</dd>
          </div>
          <div>
            <dt>부피</dt>
            <dd>{{ formatNumber(report.volume, 2) }}</dd>
          </div>
          <div>
            <dt>삼각형</dt>
            <dd>{{ report.triangleCount.toLocaleString() }}</dd>
          </div>
        </dl>
        <p class="v3d-note">단위는 모델 단위(mm로 가정)입니다.</p>

        <h3 class="v3d-panel__subtitle">토폴로지 검사</h3>
        <table class="v3d-table">
          <thead>
            <tr>
              <th scope="col">항목</th>
              <th scope="col">결과</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="check in checks" :key="check.name">
              <th scope="row">{{ check.name }}</th>
              <td>
                <span class="v3d-result" :class="`v3d-result--${check.tone}`">
                  {{ check.label }}
                </span>
              </td>
            </tr>
            <tr v-if="!report.topologySkipped">
              <th scope="row">열린 에지</th>
              <td>{{ report.openEdges.toLocaleString() }}</td>
            </tr>
            <tr v-if="!report.topologySkipped">
              <th scope="row">비다양체 에지</th>
              <td>{{ report.nonManifoldEdges.toLocaleString() }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="report.topologySkipped" class="v3d-note">
          삼각형이 {{ TOPOLOGY_TRIANGLE_LIMIT.toLocaleString() }}개를 넘어
          토폴로지 검사를 생략했습니다.
        </p>

        <h3 class="v3d-panel__subtitle">표준 빌드 플레이트</h3>
        <table class="v3d-table">
          <thead>
            <tr>
              <th scope="col">플레이트</th>
              <th scope="col">결과</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="plate in plates" :key="plate.id">
              <th scope="row">{{ plate.label }}</th>
              <td>
                <span
                  class="v3d-result"
                  :class="plate.status === 'exceeds' ? 'v3d-result--fail' : 'v3d-result--plain'"
                >
                  {{ PLATE_LABEL[plate.status] }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useId } from 'vue';
import { apiSettings, RECALL_DEFAULTS, type VectorRecallSettings } from '@/api/settings';

type NumberKey = {
  [K in keyof VectorRecallSettings]: VectorRecallSettings[K] extends number ? K : never
}[keyof VectorRecallSettings];

const props = withDefaults(defineProps<{
  field: NumberKey;
  label: string;
  min?: number;
  max?: number;
  step?: number;
}>(), { min: 0, step: 1 });
const hint = useId();

// Let the user clear a field while typing without saving an empty string or
// closing the section below it. On blur, restore the last valid value or clamp.
function edit(event: Event, finish = false) {
  const input = event.target as HTMLInputElement;
  const cfg = apiSettings.vector.recall;
  const value = input.valueAsNumber;
  if (Number.isFinite(value)) {
    const bounded = Math.min(props.max ?? Infinity, Math.max(props.min, props.step === 1 ? Math.floor(value) : value));
    if (finish || bounded === value) cfg[props.field] = bounded;
  }
  if (finish) input.value = String(cfg[props.field]);
}
</script>

<template>
  <div class="recall-number">
    <label>
      <span>{{ label }}</span>
      <input :value="apiSettings.vector.recall[field]" :name="field" class="bbs-input" type="number"
        :min="min" :max="max" :step="step" :inputmode="step === 1 ? 'numeric' : 'decimal'"
        :aria-describedby="hint" @input="edit($event)" @blur="edit($event, true)" />
    </label>
    <p :id="hint"><slot /> <span class="default">默认: {{ RECALL_DEFAULTS[field] }}</span></p>
  </div>
</template>

<style scoped>
.recall-number { min-width: 0; }
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 550;
  line-height: 1.45;
}
input.bbs-input {
  flex: 0 0 78px;
  width: 78px;
  min-width: 0;
  padding: 6px 8px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
p {
  margin: 4px 0 0;
  color: var(--bbs-ink-soft);
  font-size: 12px;
  line-height: 1.55;
}
.default { white-space: nowrap; }
</style>

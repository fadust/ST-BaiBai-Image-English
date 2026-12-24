<script setup lang="ts">
import { computed, ref } from 'vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import ModalMask from '@/components/ModalMask.vue';
import {
  BUILTIN_COMFY_PROMPT_SETS, builtinComfyPromptSet, comfyPromptSetFor, effectiveComfyFormats,
  newComfyPromptSet, settings, type ComfyFormats, type ComfyWorkflowPreset,
} from '@/state/settings';
import { attachSet } from './comfyModes';

const props = defineProps<{ plan: ComfyWorkflowPreset }>();
const emit = defineEmits<{ close: [] }>();
const sets = computed(() => [...BUILTIN_COMFY_PROMPT_SETS, ...settings.comfyui.promptSets]
  .filter(s => s.kind === props.plan.kind));
function load(id: string) {
  const set = sets.value.find(s => s.id === id)!;
  const base = builtinComfyPromptSet(set.kind, set.baseId ?? set.id);
  const plan = props.plan;
  const formats = effectiveComfyFormats(id === plan.promptSetId ? plan : { ...plan, promptSetId: id, formatsByMode: {} }, set);
  return { id, spec: set.spec || base.spec, thinking: set.thinking || base.thinking, formats: { ...formats } };
}
const refine = ref(!!props.plan.refineNativeScenes);
const camera = ref(props.plan.cameraGuidance ?? '');
const draft = ref(load(comfyPromptSetFor(props.plan).id));
const formats = computed(() => draft.value.formats);
const fields = [
  ['tags', 'Tags'], ['nl', 'Natural language'], ['json', 'JSON'], ['bbox', 'BBOX'],
] as const;
function toggle(key: keyof ComfyFormats) {
  const f = formats.value;
  f[key] = !f[key];
  if (key === 'bbox' && f.bbox) f.json = true;
  if (key === 'nl' && f.nl) f.json = false;
  if (f.json) f.nl = false;
  if (!f.json) f.bbox = false;
  if (!f.tags || !f.json) f.hybrid = false;
}
function save() {
  const plan = props.plan;
  const { id, spec, thinking } = draft.value;
  const original = load(id);
  let target = id;
  if (spec !== original.spec || thinking !== original.thinking) {
    const source = sets.value.find(s => s.id === id)!;
    const copy = newComfyPromptSet(plan.kind, plan.name + ' · ' + source.name, source.baseId ?? id);
    copy.spec = spec;
    copy.thinking = thinking;
    copy.formats = { ...formats.value };
    settings.comfyui.promptSets.push(copy);
    target = copy.id;
  }
  if (plan.kind !== 'comic') plan.formatsByMode = { ...plan.formatsByMode, [plan.kind]: { ...formats.value } };
  if (plan.kind !== 'comic') {
    plan.refineNativeScenes = refine.value;
    plan.cameraGuidance = camera.value;
  }
  attachSet(plan, target);
  emit('close');
}
</script>
<template>
  <ModalMask open @close="emit('close')">
    <div class="bbi-modal bbi-modal-wide" role="dialog" aria-modal="true" aria-label="Generation settings">
      <header class="bbi-modal-head"><b class="bbi-modal-title">{{ plan.name }} · {{ plan.kind }}</b></header>
      <div class="editor">
        <b>Attached prompt set</b>
        <BbiSelect :model-value="draft.id" :options="sets.map(s => ({ value: s.id, label: s.name }))"
          aria-label="Attached prompt set" @update:model-value="draft = load($event)" />
        <template v-if="plan.kind !== 'comic'">
          <b>Output format</b>
          <div class="formats">
            <label v-for="[key,label] in fields" :key="key">
              <input class="bbi-checkbox" type="checkbox" :checked="formats[key]" @change="toggle(key)" /> {{ label }}
            </label>
          </div>
          <label v-if="formats.json && formats.tags">
            <input v-model="formats.hybrid" type="checkbox" class="bbi-checkbox" /> Separate character tags
          </label>
          <label v-if="formats.nl || formats.json"><input v-model="refine" type="checkbox" class="bbi-checkbox" /> Refine scene descriptions</label>
          <b>Camera guidance</b>
          <BbiTextarea v-model="camera" :rows="2" :max-rows="5" aria-label="Camera guidance" />
          <small v-if="!formats.tags && !formats.nl && !formats.json">Select at least one format.</small>
          <small v-else>Tags use %prompt%. Prose or structured JSON uses %nl%. Bounding boxes require JSON.</small>
        </template>
        <small v-else>Comic uses the original page layout and panel boxes.</small>
        <b>Prompt instructions</b>
        <BbiTextarea v-model="draft.spec" :rows="5" :max-rows="9" aria-label="Prompt instructions" />
        <b>Paired COT</b>
        <BbiTextarea v-model="draft.thinking" :rows="4" :max-rows="8" aria-label="Paired COT" />
        <small>Editing the text creates a copy for this workflow. Edit shared sets in the prompt library.</small>
      </div>
      <footer class="bbi-modal-foot">
        <button class="bbi-btn" @click="emit('close')">Cancel</button>
        <button class="bbi-btn bbi-btn-primary" :disabled="plan.kind !== 'comic' && !formats.tags && !formats.nl && !formats.json" @click="save">Apply</button>
      </footer>
    </div>
  </ModalMask>
</template>
<style scoped>
.editor{overflow:auto;display:grid;gap:10px;padding:16px;grid-template-columns:minmax(0,1fr)}
.formats{display:flex;gap:12px;flex-wrap:wrap}
small{color:var(--bbi-ink-soft)}
</style>

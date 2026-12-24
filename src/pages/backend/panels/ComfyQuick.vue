<script setup lang="ts">
import { computed, ref } from 'vue';
import { FALLBACK_SAMPLERS, FALLBACK_SCHEDULERS, type ComfyModelLists } from '@/backends/comfyObjectInfo';
import { COMFY_TEMPLATES, templateSupportsNegative } from '@/backends/comfyTemplates';
import { workflowControls, textSources, updateWorkflowField, editTextSource, type WorkflowField } from '@/backends/comfyWorkflowControls';
import { parseSize } from '@/backends/size';
import BbiCombo from '@/components/BbiCombo.vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import { COMFY_KINDS, ORIENTATION_LOCKS, settings, type ComfyWorkflowPreset } from '@/state/settings';
import ComfyModeDialog from './ComfyModeDialog.vue';
import { changeMode } from './comfyModes';

const props = defineProps<{ plan: ComfyWorkflowPreset; lists: ComfyModelLists | null; status: string; fetching: boolean }>();
defineEmits<{ duplicate: []; advanced: []; refresh: [] }>();
const plan = computed(() => props.plan);
const simple = computed(() => plan.value.mode === 'simple');
const gear = ref(false);
const expanded = ref('');
const all = ref(false);
const controls = computed(() => {
  if (simple.value) return;
  try {
    return { ...workflowControls(plan.value.workflow), sources: textSources(plan.value.workflow) };
  } catch { return; }
});
function write(binding: WorkflowField, value: string | number) {
  try { plan.value.workflow = updateWorkflowField(plan.value.workflow, binding, value); }
  catch (e) { toastr.error(String(e)); }
}
function modelOptions(kind: string) {
  const lists = props.lists;
  if (!lists) return [];
  return kind === 'checkpoint' ? lists.checkpoints : kind === 'gguf' ? lists.ggufs : lists.unets;
}
const simpleOptions = computed(() => COMFY_TEMPLATES[plan.value.simple.template].modelKind === 'checkpoint'
  ? modelOptions('checkpoint') : [...modelOptions('unet'), ...modelOptions('gguf')]);
const roles = [{ role: 'style', label: 'Style / Global Positive', key: 'positive' },
  { role: 'negative', label: 'Global Negative', key: 'negative' }] as const;
type Role = typeof roles[number];
function source(r: Role) {
  const list = controls.value?.sources ?? [];
  const id = plan.value[r.role === 'style' ? 'styleSource' : 'negativeSource'];
  if (id) return list.find(s => s.id === id);
  const matches = list.filter(s => s.role === r.role);
  return matches.find(s => !s.suffix) ?? matches.find(s => s.value) ?? matches[0];
}
function edit(r: Role, value: string) {
  if (simple.value) plan.value.simple[r.key] = value;
  else {
    const field = source(r);
    if (field) {
      plan.value[r.role === 'style' ? 'styleSource' : 'negativeSource'] = field.id;
      plan.value.workflow = editTextSource(plan.value.workflow, field, value);
    }
  }
}
const slots = computed(() => {
  const p = plan.value;
  const count = simple.value ? Math.max(12, p.simple.loras.length) : controls.value?.loras.length ?? 0;
  return Array.from({ length: count }, (_, i) => {
    const binding = controls.value?.loras[i];
    const toggleable = !binding || /^lora_\d+$/.test(binding.name.input);
    const id = binding ? binding.name.node + '.' + binding.name.input : 'simple.' + i;
    const raw = binding ? String(binding.name.value) : p.simple.loras[i]?.name ?? '';
    const enabled = !!raw && raw !== 'None';
    const name = enabled ? raw : p.disabledLoras?.[id] ?? '';
    const strength = binding ? Number(binding.strength.value) : p.simple.loras[i]?.strength ?? 1;
    return { i, id, name, enabled, strength, binding, toggleable };
  });
});
type Slot = typeof slots.value[number];
const visible = computed(() => slots.value.filter(s => all.value || s.name || s.i === slots.value.findIndex(t => !t.name)));
function changeLora(s: Slot, name: string, enabled = !!name) {
  const p = plan.value;
  if (name === 'None') { name = ''; enabled = false; }
  p.disabledLoras ??= {};
  if (!enabled && name) p.disabledLoras[s.id] = name;
  else delete p.disabledLoras[s.id];
  if (s.binding) {
    write(s.binding.name, enabled ? name : s.toggleable ? 'None' : '');
    if (enabled && !s.name && !s.strength) write(s.binding.strength, 1);
  } else {
    while (p.simple.loras.length <= s.i) p.simple.loras.push({ name: '', strength: 1 });
    p.simple.loras[s.i].name = enabled ? name : '';
  }
}
function setStrength(s: Slot, event: Event) {
  const strength = (event.target as HTMLInputElement).valueAsNumber;
  if (!Number.isFinite(strength)) return;
  if (s.binding) write(s.binding.strength, strength);
  else plan.value.simple.loras[s.i].strength = strength;
}
const sampling = computed(() => {
  if (!simple.value) return controls.value?.sampling ?? [];
  const p = plan.value.simple;
  const field = (input: string, value: number | string) => ({ node: '', input, value });
  return [{title: '', sampler: field('sampler', p.sampler), scheduler: field('scheduler', p.scheduler),
    steps: field('steps', p.steps), cfg: p.template === 'flux' ? field('guidance', p.guidance) : field('cfg', p.cfg)}];
});
function sample(field: WorkflowField, v: string | number) {
  if (typeof v === 'number' && !Number.isFinite(v)) return;
  if (simple.value) Object.assign(plan.value.simple, { [field.input]: v });
  else write(field, v);
}
const sizes = ['portraitSize', 'landscapeSize'] as const;
function resize(key: typeof sizes[number], axis: 'width'|'height', event: Event) {
  const input = event.target as HTMLInputElement;
  if (!input.value || !input.checkValidity()) return;
  const size = parseSize(plan.value[key]) ?? {width: 1024, height: 1024};
  size[axis] = input.valueAsNumber;
  plan.value[key] = size.width + '×' + size.height;
}
</script>

<template>
  <section class="quick">
    <div class="line"><b>ComfyUI</b><button class="bbi-btn bbi-btn-sm end" @click="$emit('advanced')">Connection &amp; workflow JSON ↗</button></div>
    <div class="line">
      <span>Workflow</span>
      <BbiSelect class="grow" v-model="settings.comfyui.activeWorkflowId" aria-label="Workflow"
        :options="settings.comfyui.workflows.map(w => ({ value: w.id, label: w.name }))" />
      <button class="bbi-btn bbi-btn-sm" @click="$emit('duplicate')">Duplicate</button>
    </div>
    <div class="line">
      <span>Generation</span>
      <div class="bbi-segmented">
        <button v-for="k in COMFY_KINDS" :key="k.value" class="bbi-seg" :class="{ 'is-on': plan.kind === k.value }"
          :aria-pressed="plan.kind === k.value" @click="changeMode(plan, k.value)">{{ k.label }}</button>
      </div>
      <button class="bbi-btn gear" title="Generation settings" aria-label="Generation settings" @click="gear = true">⚙</button>
    </div>
    <ComfyModeDialog v-if="gear" :plan="plan" @close="gear = false" />
    <div v-if="simple" class="line">
      Image model <BbiCombo class="grow" v-model="plan.simple.model" :options="simpleOptions" aria-label="Image model" />
    </div>
    <div v-for="m in controls?.models" :key="m.node" class="line">
      <span :title="m.title">Image model · #{{ m.node }}</span>
      <BbiCombo class="grow" :model-value="String(m.value)" :options="modelOptions(m.kind)" aria-label="Image model" @update:model-value="write(m, $event)" />
    </div>
    <div class="line"><small>{{ status }}</small><button class="bbi-btn bbi-btn-sm end" :disabled="fetching" @click="$emit('refresh')">Refresh lists</button></div>
    <div class="pair">
      <div v-for="r in roles" :key="r.role" :class="{ wide: expanded === r.role }">
        <div class="line"><b>{{ r.label }}</b>
          <button class="bbi-btn bbi-btn-sm end" @click="expanded = expanded === r.role ? '' : r.role">{{ expanded === r.role ? 'Collapse' : 'Expand ↗' }}</button>
        </div>
        <small v-if="simple && r.key === 'negative' && !templateSupportsNegative(plan.simple.template)">This template has no negative encoder.</small>
        <BbiTextarea v-else-if="simple || source(r)" :aria-label="r.label" :rows="expanded === r.role ? 12 : 5" :max-rows="expanded === r.role ? 30 : 6"
          :model-value="simple ? plan.simple[r.key] : String(source(r)?.value ?? '')" @update:model-value="edit(r, $event)" />
        <small v-else>Choose a text source under Node mapping.</small>
      </div>
    </div>
    <small>Applies to every image in {{ plan.name }}. Scene text stays in the workflow.</small>
    <template v-if="slots.length">
      <div class="line split"><b>LoRA</b><small>{{ slots.filter(s => s.enabled).length }} / {{ slots.length }} active</small><small class="end">Model · Strength</small></div>
      <div v-for="s in visible" :key="s.id" class="slot">
        <input class="bbi-checkbox" type="checkbox" :aria-label="'Enable LoRA ' + (s.i+1)" :checked="s.enabled" :disabled="!s.name || !s.toggleable" @change="changeLora(s, s.name, !s.enabled)" />
        <small>{{ String(s.i+1).padStart(2,'0') }}</small>
        <BbiCombo :model-value="s.name" :options="lists?.loras ?? []" placeholder="Add LoRA…" :aria-label="'LoRA ' + (s.i+1)" @update:model-value="changeLora(s,$event)" />
        <input class="bbi-input" type="number" :aria-label="'Strength ' + (s.i+1)" step="0.05" :value="s.strength" :disabled="!s.name" @change="setStrength(s,$event)" />
      </div>
      <button v-if="all || visible.length < slots.length" class="bbi-btn bbi-btn-sm" @click="all = !all">{{ all ? '− Collapse unused slots' : '+ Show all ' + slots.length + ' slots' }}</button>
    </template>
    <b class="split">Sampling &amp; size</b>
    <div v-for="(row,i) in sampling" :key="i" class="four">
      <label v-if="row.sampler">Sampler<BbiCombo :options="lists?.samplers.length ? lists.samplers : FALLBACK_SAMPLERS" :model-value="String(row.sampler.value)" @update:model-value="sample(row.sampler!, $event)" /></label>
      <label v-if="row.scheduler">Scheduler<BbiCombo :options="lists?.schedulers.length ? lists.schedulers : FALLBACK_SCHEDULERS" :model-value="String(row.scheduler.value)" @update:model-value="sample(row.scheduler!, $event)" /></label>
      <label v-if="row.steps">Steps<input type="number" min="1" class="bbi-input" :value="row.steps.value" @change="sample(row.steps, ($event.target as HTMLInputElement).valueAsNumber)" /></label>
      <label v-if="row.cfg">{{ row.cfg.input === 'guidance' ? 'Guidance' : 'CFG' }}<input type="number" min="0" step="0.1" class="bbi-input" :value="row.cfg.value" @change="sample(row.cfg, ($event.target as HTMLInputElement).valueAsNumber)" /></label>
    </div>
    <div class="sizes">
      <div v-for="key in sizes" :key="key">{{ key === 'portraitSize' ? 'Portrait' : 'Landscape' }}
        <div class="line">
          <input class="bbi-input" type="number" min="1" :aria-label="key+' width'" :value="parseSize(plan[key])?.width" @change="resize(key,'width',$event)" /> ×
          <input class="bbi-input" type="number" min="1" :aria-label="key+' height'" :value="parseSize(plan[key])?.height" @change="resize(key,'height',$event)" />
        </div>
      </div>
      <div>Orientation<BbiSelect v-model="plan.orientationLock" :options="ORIENTATION_LOCKS" aria-label="Orientation" /></div>
    </div>
    <details v-if="!simple">
      <summary>Node mapping</summary>
      <div class="pair">
        <label>Style source<BbiSelect :model-value="source(roles[0])?.id ?? ''" @update:model-value="plan.styleSource = $event" :options="(controls?.sources ?? []).map(s => ({ value:s.id, label:s.label }))" /></label>
        <label>Negative source<BbiSelect :model-value="source(roles[1])?.id ?? ''" @update:model-value="plan.negativeSource = $event" :options="(controls?.sources ?? []).map(s => ({ value:s.id, label:s.label }))" /></label>
      </div>
      <small v-for="s in controls?.sources.filter(s => s.suffix)" :key="s.id">#{{ s.node }} · {{ s.suffix }}</small>
    </details>
  </section>
</template>
<style scoped>
.quick{display:flex;flex-direction:column;gap:10px;container-type:inline-size;min-width:0;padding:4px 0}
.quick *{min-width:0}
.line,.slot{display:flex;align-items:center;gap:8px}
.line{flex-wrap:wrap}
.grow,.sizes input{flex:1 1 0}
.end{margin-left:auto}
.gear{font-size:18px}
.pair,.four,.sizes,.slot{display:grid;gap:10px;grid-template-columns:repeat(2,minmax(0,1fr))}
.pair>div,.four label,.sizes>div,.pair label,details[open]{display:flex;flex-direction:column;gap:6px}
.wide{grid-column:1/-1}
.slot{grid-template-columns:auto 22px minmax(0,1fr) 80px}
.four{grid-template-columns:repeat(4,minmax(0,1fr))}
.sizes{grid-template-columns:repeat(3,minmax(0,1fr))}
.split,details{border-top:1px solid var(--bbi-line);padding-top:12px;margin-top:5px}
small{color:var(--bbi-ink-soft);overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:600}
@container(max-width:580px){.pair,.sizes{grid-template-columns:1fr}.four{grid-template-columns:1fr 1fr}}
</style>

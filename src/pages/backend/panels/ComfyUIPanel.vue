<script setup lang="ts">
import {
  COMFY_TEMPLATE_OPTIONS,
  COMFY_TEMPLATES,
  isComfyTemplateId,
  MOSS_DEFAULT_NEGATIVE,
  simpleDefaults,
  validateSimpleConfig,
  type ComfyPresetMode,
} from '@/backends/comfyTemplates';
import {
  FALLBACK_SAMPLERS,
  FALLBACK_SCHEDULERS,
  fetchComfyModelLists,
  type ComfyModelLists,
} from '@/backends/comfyObjectInfo';
import { getWorkflowPlaceholders, testComfyConnection } from '@/backends/comfyui';
import {
  configureWorkflowWithAi,
  type WorkflowAssistResult,
  type WorkflowBindingPurpose,
} from '@/backends/comfyWorkflowAssistant';
import BbiCombo from '@/components/BbiCombo.vue';
import BbiSelect from '@/components/BbiSelect.vue';
import BbiTextarea from '@/components/BbiTextarea.vue';
import Collapsible from '@/components/Collapsible.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import {
  activeComfyPreset,
  BUILTIN_COMFY_PROMPT_SETS,
  BUILTIN_PROMPT_HINTS,
  builtinComfyPromptSet,
  CAST_MODES,
  COMFY_KINDS,
  comfyPromptSetFor,
  comfyServerFor,
  effectiveComfyConn,
  isBuiltinComfyPromptSet,
  newComfyPromptSet,
  newComfyServer,
  newComfyWorkflow,
  normalizeCastMode,
  ORIENTATION_LOCKS,
  settings,
  type ComfyKind,
  type ComfyPromptSet,
  type ComfyServer,
  type ComfyWorkflowPreset,
} from '@/state/settings';
import ComfyQuick from './ComfyQuick.vue';
import { attachSet, changeMode, usage } from './comfyModes';
import { computed, reactive, ref, watch } from 'vue';

const testing = ref(false);
const configuring = ref(false);
const assistOpen = ref(false);
const assistDraft = ref('');
const assistResult = ref<WorkflowAssistResult | null>(null);
/** AI 预览针对哪一套:预览期间用户可能切走或删掉,应用时按 id 回写而不是写「当前」。 */
const assistTargetId = ref('');

/** 本渠道是否为当前出图渠道;「使用此渠道」按钮与设置页选择器、页签徽标同属一个开关。 */
const inUse = computed(() => settings.defaultBackend === 'comfyui');

/**
 * 三个库共用一个删除确认框:同一时刻只会有一个待删对象。
 * 存 id 而非对象引用——确认前库可能被别处改动,删时按 id 现查。
 */
type DeleteTarget = { type: 'plan' | 'prompt' | 'server'; id: string; name: string };
const pendingDelete = ref<DeleteTarget | null>(null);
const deleteOpen = computed({
  get: () => !!pendingDelete.value,
  set: open => {
    if (!open) pendingDelete.value = null;
  },
});
const DELETE_TITLES: Record<DeleteTarget['type'], string> = {
  plan: 'Delete workflow',
  prompt: 'Delete prompt set',
  server: 'Delete connection',
};

function confirmDelete() {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (!target) return;
  if (target.type === 'plan') removeWorkflow(target.id);
  else if (target.type === 'prompt') removePromptSet(target.id);
  else removeServer(target.id);
}

function kindLabel(kind: ComfyKind): string {
  return COMFY_KINDS.find(k => k.value === kind)?.label ?? kind;
}

/** 方案名列表(删除按钮 title / 弹窗里「改动会影响」共用)。 */
function planNames(plans: ComfyWorkflowPreset[]): string {
  return plans.map(w => `“${w.name || 'Untitled workflow'}”`).join('');
}

/** 按**解析后**的引用统计:悬空引用回落到谁,就算谁在用(与出图实际取值同口径)。 */
function plansUsingServer(id: string): ComfyWorkflowPreset[] {
  return settings.comfyui.workflows.filter(w => comfyServerFor(w).id === id);
}
function plansUsingPromptSet(id: string): ComfyWorkflowPreset[] {
  return usage(id);
}

/* ============ 出图方案 ============ */

/** 当前(出图用的)方案:存的 id 悬空时 activeComfyPreset 回落第一条,列表的选中点也跟着它走。 */
const active = computed(() => activeComfyPreset());

/** 只剩一套时不给删:workflows 恒非空是全局不变式,禁用比「点了没反应」诚实。 */
const canRemove = computed(() => settings.comfyui.workflows.length > 1);

function switchTo(preset: { id: string }) {
  settings.comfyui.activeWorkflowId = preset.id;
}

/**
 * 方案编辑弹窗的对象。编辑与「选中出图」脱钩:改哪套就点哪套的 ✎,不必先把它设成当前。
 * 弹窗关着时回落当前方案,让下面那些按方案取值的 computed 恒有对象可读(不必处处判空)。
 */
const editingPlanId = ref('');
const plan = computed(
  () => settings.comfyui.workflows.find(w => w.id === editingPlanId.value) ?? active.value,
);
const planOpen = computed(
  () => !!editingPlanId.value && settings.comfyui.workflows.some(w => w.id === editingPlanId.value),
);

function openPlan(preset: { id: string }) {
  editingPlanId.value = preset.id;
}

function closePlan() {
  editingPlanId.value = '';
}

/** 新建/复制都直接打开它的编辑窗,但不抢「当前」:一套还没配好的方案顶上去只会出不了图。 */
function addWorkflow() {
  // 新方案沿用当前方案的渠道、提示词(插画)与出场策略:多数人共用一套,省得每次新建都再选一遍
  const current = active.value;
  const preset: ComfyWorkflowPreset = {
    ...newComfyWorkflow(`Workflow ${settings.comfyui.workflows.length + 1}`, comfyServerFor(current).id),
    ...(current.kind !== 'comic'
      ? { kind: current.kind, promptSetId: comfyPromptSetFor(current).id, castMode: current.castMode,
        naturalLanguage: current.naturalLanguage, formatsByMode: { [current.kind]: current.formatsByMode?.[current.kind] } }
      : {}),
  };
  settings.comfyui.workflows.push(preset);
  openPlan(preset);
}

function duplicateWorkflow(source: ComfyWorkflowPreset, activate = false) {
  // 拷全部字段(JSON/开关/尺寸/类型/引用一起复制),只换 id 与名字;id 生成仍由 settings 统一口径。
  // simple 是嵌套对象(含 loras 数组),必须深拷——浅拷会让两套预设共享同一份参数。
  const preset = {
    ...source,
    promptSetIds: {...source.promptSetIds}, formatsByMode: {...source.formatsByMode}, disabledLoras: {...source.disabledLoras},
    id: newComfyWorkflow().id,
    name: `${source.name || 'Untitled workflow'} copy`,
    simple: {
      ...source.simple,
      loras: source.simple.loras.map(lora => ({ ...lora })),
    },
  };
  const list = settings.comfyui.workflows;
  const index = list.findIndex(w => w.id === source.id);
  list.splice(index < 0 ? list.length : index + 1, 0, preset);
  if (activate) switchTo(preset); else openPlan(preset);
}

function askRemoveWorkflow(preset: ComfyWorkflowPreset) {
  pendingDelete.value = { type: 'plan', id: preset.id, name: preset.name || 'Untitled workflow' };
}

function removeWorkflow(id: string) {
  const list = settings.comfyui.workflows;
  if (list.length <= 1) return;
  const index = list.findIndex(w => w.id === id);
  if (index < 0) return;
  const wasActive = active.value.id === id;
  list.splice(index, 1);
  // 删掉的是当前项:接位到原位置那一条(已是最后一条则退一格)
  if (wasActive) settings.comfyui.activeWorkflowId = list[Math.min(index, list.length - 1)].id;
}

/* —— 方案的类型与两个引用 —— */

const isComic = computed(() => plan.value.kind === 'comic');

/**
 * 切类型连带换提示词:提示词按类型分库,旧引用在新类型下必然错配
 * (comfyPromptSetFor 也会回落,但存着一个不生效的 id 就是暗格)。换成同类型内置,行为可预期。
 */
function setKind(kind: ComfyKind) { changeMode(plan.value, kind); }

function serverLabel(server: ComfyServer): string {
  const name = server.name.trim() || 'Untitled connection';
  const url = server.url.trim();
  return url ? `${name} · ${url}` : `${name} (No URL)`;
}

const serverOptions = computed(() =>
  settings.comfyui.servers.map(s => ({ value: s.id, label: serverLabel(s) })),
);

/** 取解析后的那个:存的 id 悬空时下拉也显示实际生效的那个,不显示空白。 */
const planServerId = computed<string>({
  get: () => comfyServerFor(plan.value).id,
  set: id => {
    plan.value.serverId = id;
  },
});

/** 全部提示词(内置在前),按类型分组排列——库列表与方案下拉同一顺序。 */
const promptLibrary = computed<ComfyPromptSet[]>(() => {
  const all = [...BUILTIN_COMFY_PROMPT_SETS, ...settings.comfyui.promptSets];
  return COMFY_KINDS.flatMap(k => all.filter(p => p.kind === k.value));
});

/** 方案只能选同类型的提示词:错配出来的是废图,不给选比选了再报错诚实。 */
const promptOptions = computed(() =>
  promptLibrary.value
    .filter(p => p.kind === plan.value.kind)
    .map(p => ({ value: p.id, label: p.name || 'Untitled prompt set' })),
);

const planPromptSetId = computed<string>({
  get: () => comfyPromptSetFor(plan.value).id,
  set: id => {
    if (plan.value.formatsByMode) delete plan.value.formatsByMode[plan.value.kind];
    attachSet(plan.value, id);
  },
});

const planPromptSetHint = computed(() => {
  const set = comfyPromptSetFor(plan.value);
  return BUILTIN_PROMPT_HINTS[set.id] ?? (set.baseId ? `Custom (based on ${builtinComfyPromptSet(set.kind, set.baseId).name.replace(/\(Built-in\)$/, '')})` : 'Custom prompt set');
});

const castModeOptions = CAST_MODES.map(m => ({ value: m.value, label: m.label }));
const planCastMode = computed<string>({
  get: () => plan.value.castMode,
  set: v => {
    plan.value.castMode = normalizeCastMode(v);
  },
});
const planCastModeDesc = computed(
  () => CAST_MODES.find(m => m.value === plan.value.castMode)?.desc ?? '',
);

/* ============ 提示词库 ============ */

type PromptTab = 'spec' | 'thinking';

const PROMPT_TABS: { value: PromptTab; label: string }[] = [
  { value: 'spec', label: 'Prompt instructions' },
  { value: 'thinking', label: 'Paired COT' },
];

// 与设置页「自定义提示词」同一组宏(条件段由 autoTag/prompt.ts 的 expandNlSections 展开)
const NL_SECTION_MACROS = [
  { token: '{{#nl}}', desc: 'Includes text until {{/nl}} only when natural language is enabled.' },
  { token: '{{^nl}}', desc: 'Includes text until {{/nl}} only when natural language is disabled.' },
  { token: '{{/nl}}', desc: 'Ends a block opened by {{#nl}} or {{^nl}}. Nested blocks are unsupported.' },
];
const NL_SPEC_MACRO = {
  token: '{{nl}}',
  desc: 'Adds the natural language instructions when enabled. Without this macro they are appended at the end.',
};

interface PromptEditing {
  id: string;
  kind: ComfyKind;
  /** 关联的内置基线 id(用于空串回落、恢复内置、以及与基线相同时存空串)。 */
  baseId: string;
  /** 内置:只读,只能复制成自己的。 */
  readonly: boolean;
  /** 新建/复制:点「完成」才入库,取消即什么都没发生。 */
  isNew: boolean;
  /** 从方案行点进来时记下方案 id:在那里把内置复制成自己的,保存即让该方案改用它。 */
  planId: string;
}

const editingPrompt = ref<PromptEditing | null>(null);
const promptDraft = reactive({ name: '', spec: '', thinking: '' });
const promptTab = ref<PromptTab>('spec');
const promptArea = ref<InstanceType<typeof BbiTextarea> | null>(null);

/** 一个文本框按页签切换编辑对象。 */
const promptText = computed<string>({
  get: () => promptDraft[promptTab.value],
  set: v => {
    promptDraft[promptTab.value] = v;
  },
});

/** 库列表第二行:定位说明 + 谁在用它(改共享提示词前一眼能看到用途与波及面)。 */
function promptSetMeta(set: ComfyPromptSet): string {
  const users = plansUsingPromptSet(set.id);
  const usage = users.length ? `${planNames(users)} in use` : '';
  if (isBuiltinComfyPromptSet(set.id)) {
    const hint = BUILTIN_PROMPT_HINTS[set.id];
    const parts = [hint, usage || 'Read-only, updates automatically'].filter(Boolean);
    return parts.join(' · ');
  }
  return usage || 'No workflows attached';
}

function uniquePromptSetName(base: string): string {
  const names = new Set(settings.comfyui.promptSets.map(p => p.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i += 1;
  return `${base} ${i}`;
}

/** 推导出某套提示词对应的同类型内置基线 id。 */
function promptBaseId(kind: ComfyKind, source: ComfyPromptSet | null): string {
  if (!source) return builtinComfyPromptSet(kind).id;
  if (isBuiltinComfyPromptSet(source.id)) return builtinComfyPromptSet(kind, source.id).id;
  return builtinComfyPromptSet(kind, source.baseId).id;
}

/** 空串 = 回落对应内置:草稿载入时展开成对应内置原文,方便直接在其上改。 */
function loadPromptDraft(source: ComfyPromptSet, name: string, baseId: string) {
  const builtin = builtinComfyPromptSet(source.kind, baseId);
  promptDraft.name = name;
  promptDraft.spec = source.spec.trim() || builtin.spec;
  promptDraft.thinking = source.thinking.trim() || builtin.thinking;
  promptTab.value = 'spec';
}

function openPromptSet(set: ComfyPromptSet, planId = '') {
  const baseId = promptBaseId(set.kind, set);
  editingPrompt.value = {
    id: set.id,
    kind: set.kind,
    baseId,
    readonly: isBuiltinComfyPromptSet(set.id),
    isNew: false,
    planId,
  };
  loadPromptDraft(set, set.name, baseId);
}

function openPlanPromptSet() {
  openPromptSet(comfyPromptSetFor(plan.value), plan.value.id);
}

/** 新建与复制都走「先开草稿、完成才入库」;来源为空即新建(预填同类型默认内置)。 */
function startNewPromptSet(kind: ComfyKind, source: ComfyPromptSet | null = null, planId = '') {
  const baseId = promptBaseId(kind, source);
  const rawName = source
    ? isBuiltinComfyPromptSet(source.id)
      ? `${source.name.replace(/\(Built-in\)$/, '')} Custom`
      : `${source.name} copy`
    : `My ${kindLabel(kind)} prompt set`;
  const set = newComfyPromptSet(kind, uniquePromptSetName(rawName), baseId);
  editingPrompt.value = { id: set.id, kind, baseId, readonly: false, isNew: true, planId };
  loadPromptDraft(source ?? set, set.name, baseId);
}

/** 内置弹窗里的「复制为自定义」:原地转成新建草稿,保留当前这套内置原文与 baseId,方案关联一并带过去。 */
function forkBuiltinInEditor() {
  const e = editingPrompt.value;
  if (!e) return;
  startNewPromptSet(e.kind, builtinComfyPromptSet(e.kind, e.baseId), e.planId);
}

function closePromptSet() {
  editingPrompt.value = null;
}

function savePromptSet() {
  const e = editingPrompt.value;
  if (!e || e.readonly) return;
  const builtin = builtinComfyPromptSet(e.kind, e.baseId);
  const defaultBuiltin = builtinComfyPromptSet(e.kind);
  // 与所基于的内置一字不差就存空串:回落对应内置、随插件版本更新(同设置页自定义提示词口径)
  const spec = promptDraft.spec.trim() === builtin.spec.trim() ? '' : promptDraft.spec;
  const thinking = promptDraft.thinking.trim() === builtin.thinking.trim() ? '' : promptDraft.thinking;
  const name = promptDraft.name.trim() || 'Untitled prompt set';
  const baseId = builtin.id !== defaultBuiltin.id ? builtin.id : undefined;

  if (e.isNew) {
    settings.comfyui.promptSets.push({
      id: e.id,
      name,
      kind: e.kind,
      spec,
      thinking,
      ...(baseId ? { baseId } : {}),
    });
    const plan = settings.comfyui.workflows.find(w => w.id === e.planId);
    if (plan && plan.kind === e.kind) attachSet(plan, e.id);
  } else {
    const target = settings.comfyui.promptSets.find(p => p.id === e.id);
    if (!target) {
      toastr.error('This prompt set has been deleted', 'BaiBai Image');
      closePromptSet();
      return;
    }
    target.name = name;
    target.spec = spec;
    target.thinking = thinking;
    if (baseId) target.baseId = baseId;
    else delete target.baseId;
  }
  closePromptSet();
}

/** 「恢复内置」只重置当前页签,并恢复回本条对应的那套内置。 */
function resetPromptTab() {
  const e = editingPrompt.value;
  if (e) promptDraft[promptTab.value] = builtinComfyPromptSet(e.kind, e.baseId)[promptTab.value];
}

const promptResetLabel = computed(() => {
  const e = editingPrompt.value;
  if (!e) return 'Restore default';
  const baseName = builtinComfyPromptSet(e.kind, e.baseId).name.replace(/\(Built-in\)$/, '');
  return `Restore “${baseName}”`;
});

function insertPromptMacro(token: string) {
  promptArea.value?.insertAtCursor(token);
}

/** 漫画固定不生成自然语言(见 autoTagProfile),条件段对它没有意义,故不给宏。 */
const promptMacros = computed(() => {
  const e = editingPrompt.value;
  if (!e || e.readonly || e.kind === 'comic') return [];
  return promptTab.value === 'spec' ? [NL_SPEC_MACRO, ...NL_SECTION_MACROS] : NL_SECTION_MACROS;
});

const promptTabHint = computed(() => {
  const e = editingPrompt.value;
  if (!e) return '';
  if (promptTab.value === 'spec') {
    return e.kind === 'comic'
      ? 'The planner uses these instructions for page grouping and panel content.'
      : 'Controls tag and prose instructions. Conditional sections follow the selected output format.';
  }
  return 'This checklist follows the task as a system message. The parser removes the reasoning block. Pair it with the prompt instructions.';
});

/** 弹窗顶部的影响面说明:改共享提示词前得知道会波及谁。 */
const promptImpact = computed(() => {
  const e = editingPrompt.value;
  if (!e) return '';
  if (e.readonly) return 'Built-in sets are read-only, duplicate to customize.';
  if (e.isNew) {
    const plan = settings.comfyui.workflows.find(w => w.id === e.planId);
    return plan && plan.kind === e.kind
      ? `Saving attaches this set to ${planNames([plan])}.`
      : 'Available after saving.';
  }
  const users = plansUsingPromptSet(e.id);
  return users.length ? `Changes affect:${planNames(users)}` : 'No workflows attached.';
});

function askRemovePromptSet(set: ComfyPromptSet) {
  pendingDelete.value = { type: 'prompt', id: set.id, name: set.name || 'Untitled prompt set' };
}

function removePromptSet(id: string) {
  // 被引用的不给删(按钮已禁用,这里再守一道:确认框开着期间别处可能刚选上它)
  if (plansUsingPromptSet(id).length) return;
  const list = settings.comfyui.promptSets;
  const index = list.findIndex(p => p.id === id);
  if (index >= 0) list.splice(index, 1);
}

function promptRemoveTitle(set: ComfyPromptSet): string {
  if (isBuiltinComfyPromptSet(set.id)) return 'Built-in prompt sets cannot be removed';
  const users = plansUsingPromptSet(set.id);
  return users.length ? `Used by ${planNames(users)}. Reassign before deleting.` : 'Delete prompt set';
}

/* ============ 渠道 ============ */

function addServer() {
  settings.comfyui.servers.push(newComfyServer(`Connection ${settings.comfyui.servers.length + 1}`));
}

function askRemoveServer(server: ComfyServer) {
  pendingDelete.value = { type: 'server', id: server.id, name: server.name || 'Untitled connection' };
}

function removeServer(id: string) {
  // 被引用的不给删;这也守住了「服务器恒非空」——方案恒非空,总有一台被引用着
  if (plansUsingServer(id).length) return;
  const list = settings.comfyui.servers;
  const index = list.findIndex(s => s.id === id);
  if (index >= 0) list.splice(index, 1);
}

function serverRemoveTitle(server: ComfyServer): string {
  const users = plansUsingServer(server.id);
  return users.length ? `Used by ${planNames(users)}. Reassign before deleting.` : 'Delete connection';
}

const testingServerId = ref('');

/** 逐台测试:只换地址,其余沿用当前方案(测试只关心连不连得上)。 */
async function onTestServer(server: ComfyServer) {
  if (testingServerId.value) return;
  testingServerId.value = server.id;
  try {
    const result = await testComfyConnection({ ...effectiveComfyConn(), url: server.url });
    toastr.success(
      result.mode === 'server' ? 'Connected via ST proxy' : 'Connected directly',
      server.name || 'ComfyUI',
    );
  } catch (error) {
    toastr.error(errorMessage(error), `${server.name || 'ComfyUI'} connection failed`);
  } finally {
    testingServerId.value = '';
  }
}

/* ============ 简易模式:选模型填参数 ============ */

// 分段开关文案要短:上方已有「工作流」小标题,这里只说区别。
// 顺序:默认项 custom 在左(与「存量预设/新预设都是自定义工作流」的口径一致)
const modeOptions: Array<{ value: ComfyPresetMode; label: string }> = [
  { value: 'custom', label: 'Custom' },
  { value: 'simple', label: 'Simple' },
];

const templateOptions = COMFY_TEMPLATE_OPTIONS;

/** 正在编辑的方案的模板元数据(决定表单显示哪些字段)。 */
const meta = computed(() => COMFY_TEMPLATES[plan.value.simple.template] ?? COMFY_TEMPLATES.checkpoint);

const lists = ref<ComfyModelLists | null>(null);
const fetching = ref(false);
const fetchError = ref('');

async function onFetchModels(silent = false) {
  if (fetching.value) return;
  const url = comfyServerFor(plan.value).url;
  fetching.value = true;
  fetchError.value = '';
  try {
    const result = await fetchComfyModelLists(url, { force: !!lists.value });
    if (comfyServerFor(plan.value).url !== url) return;
    lists.value = result;
    if (!silent) {
      toastr.success(
        lists.value.mode === 'server'
          ? 'Model list fetched (via ST forwarding; type LoRA/CLIP file names by hand)'
          : 'Model list fetched',
        'BaiBai Image',
      );
    }
  } catch (error) {
    if (comfyServerFor(plan.value).url !== url) return;
    fetchError.value = errorMessage(error);
    if (!silent) toastr.error(fetchError.value, 'Failed to fetch the model list');
  } finally {
    fetching.value = false;
    if (comfyServerFor(plan.value).url !== url && comfyServerFor(plan.value).url.trim()) void onFetchModels(true);
  }
}

// 打开一套简易模式的方案且手上没有列表时自动拉一次(静默,失败只在状态行留原因)。
// 换了渠道(或改了地址),手上的列表就是另一台机器的,作废;不跟着地址自动重拉——
// 地址是逐字敲的,每敲一下发一次请求只会拉回一串失败。
watch(
  () => comfyServerFor(plan.value).url,
  () => {
    lists.value = null;
    fetchError.value = '';
  },
);
watch(
  () => [planOpen.value, plan.value.id, plan.value.mode, inUse.value, plan.value.serverId] as const,
  () => {
    if (
      (planOpen.value || inUse.value) &&
      !lists.value &&
      !fetching.value &&
      comfyServerFor(plan.value).url.trim()
    ) {
      void onFetchModels(true);
    }
  }, { immediate: true },
);

// 刷新按钮左边那格说明:列表从哪来、缺什么、为什么没拉到。
// 手动点按钮的正反馈由 toastr 负责。
const fetchStatus = computed(() => {
  if (fetchError.value) return `Fetch failed: ${fetchError.value}`;
  if (!lists.value) return 'Model lists not loaded';
  if (lists.value.mode === 'proxy') return 'Lists loaded through the local proxy.';
  if (lists.value.mode === 'browser') return `Lists from “${comfyServerFor(plan.value).name.trim() || 'Untitled connection'}”`;
  return 'ST forwarding cannot fetch LoRA/CLIP lists, so type those by hand (start ComfyUI with --enable-cors-header to connect directly)';
});

const modelOptions = computed(() => {
  if (!lists.value) return [];
  return meta.value.modelKind === 'checkpoint'
    ? lists.value.checkpoints
    : [...lists.value.unets, ...lists.value.ggufs];
});
const vaeOptions = computed(() => lists.value?.vaes ?? []);
const clipOptions = computed(() => lists.value?.clips ?? []);
const loraOptions = computed(() => lists.value?.loras ?? []);
const samplerOptions = computed(() =>
  lists.value?.samplers.length ? lists.value.samplers : FALLBACK_SAMPLERS,
);
const schedulerOptions = computed(() =>
  lists.value?.schedulers.length ? lists.value.schedulers : FALLBACK_SCHEDULERS,
);

// 选了列表里的 GGUF 文件自动勾选 GGUF;选回普通 unet 自动取消(手输的名字不动开关)
watch(
  () => plan.value.simple.model,
  name => {
    if (!lists.value || meta.value.modelKind !== 'unet') return;
    if (lists.value.ggufs.includes(name)) plan.value.simple.gguf = true;
    else if (lists.value.unets.includes(name)) plan.value.simple.gguf = false;
  },
);

/**
 * 切架构模板:采样参数换成新模板推荐值,模型/VAE/CLIP 清空(列表不同源),
 * LoRA 与固定正负词保留(与架构无关)。尺寸若还是旧模板默认值则跟着换,
 * 用户自己改过的尺寸不动。
 *
 * MOSS 只吃漫画 layout,进出 MOSS 连带切方案类型(SDXL 吃 layout JSON、MOSS 吃 tag 串都是废图);
 * 固定负面是空的就填 MOSS 推荐值,离开时还是推荐值原样就清掉——别把它带进别的模型。
 */
function onTemplateChange(id: string) {
  if (!isComfyTemplateId(id)) return;
  const target = plan.value;
  const current = target.simple;
  if (current.template === id) return;
  const prevMeta = COMFY_TEMPLATES[current.template];
  const nextMeta = COMFY_TEMPLATES[id];
  if (target.portraitSize === prevMeta.portraitSize) target.portraitSize = nextMeta.portraitSize;
  if (target.landscapeSize === prevMeta.landscapeSize) target.landscapeSize = nextMeta.landscapeSize;
  let negative = current.negative;
  if (id === 'moss' && !negative.trim()) negative = MOSS_DEFAULT_NEGATIVE;
  if (current.template === 'moss' && negative.trim() === MOSS_DEFAULT_NEGATIVE) negative = '';
  target.simple = {
    ...simpleDefaults(id),
    loras: current.loras,
    positive: current.positive,
    negative,
  };
  if (id === 'moss') setKind('comic');
  else if (current.template === 'moss') setKind('illustration');
}

function addLora() {
  plan.value.simple.loras.push({ name: '', strength: 1 });
}

function removeLora(index: number) {
  plan.value.simple.loras.splice(index, 1);
}

/** 简易模式状态药丸:与出图组装同一口径(validateSimpleConfig)。 */
const simpleState = computed(() => {
  const invalid = validateSimpleConfig(plan.value.simple);
  return invalid
    ? { tone: 'error', text: 'Not ready', detail: invalid }
    : { tone: 'ok', text: 'valid', detail: '' };
});



/** 药丸只显示一个词,具体原因放 title 悬浮提示,不占版面。列表摘要行也按它判「就绪」。 */
function workflowStatus(json: string): { tone: string; text: string; detail: string } {
  if (!json.trim()) return { tone: 'muted', text: 'Not configured', detail: '' };
  try {
    const placeholders = getWorkflowPlaceholders(json);
    if (!placeholders.includes('prompt') && !placeholders.includes('nl')) {
      return { tone: 'error', text: 'No positive input', detail: 'Include %prompt% or %nl% in the workflow.' };
    }
    const unknown = placeholders.filter(
      name => !['prompt', 'negative_prompt', 'seed', 'nl', 'width', 'height'].includes(name),
    );
    if (unknown.length) {
      return {
        tone: 'error',
        text: 'Unsupported placeholder',
        detail: `Not supported yet: ${unknown.map(name => `%${name}%`).join(', ')}`,
      };
    }
    return {
      tone: 'ok',
      text: 'valid',
      detail: `Recognized ${placeholders.map(name => `%${name}%`).join(', ')}`,
    };
  } catch (error) {
    return { tone: 'error', text: 'Invalid JSON', detail: errorMessage(error) };
  }
}

/** 「工作流」小标题右侧的药丸:跟着当前配置方式走。 */
const modeState = computed(() =>
  plan.value.mode === 'simple' ? simpleState.value : workflowStatus(plan.value.workflow),
);

function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'Operation canceled';
  return error instanceof Error ? error.message : String(error);
}

async function onTestConnection() {
  if (testing.value) return;
  testing.value = true;
  try {
    const result = await testComfyConnection(effectiveComfyConn());
    toastr.success(result.mode === 'server' ? 'ComfyUI connection OK (via ST backend forwarding)' : 'ComfyUI connection OK (direct from browser)');
  } catch (error) {
    toastr.error(errorMessage(error), 'ComfyUI connection failed');
  } finally {
    testing.value = false;
  }
}

const purposeLabels: Record<WorkflowBindingPurpose, string> = {
  positive_tag: 'Positive tags',
  positive_nl: 'Separate natural language',
  positive_combined: 'Positive tags + natural language, shared',
  negative: 'Negative prompt',
  seed: 'Random seed',
  width: 'Main canvas width',
  height: 'Main canvas height',
};

async function onAutoConfigure() {
  if (configuring.value || !plan.value.workflow.trim()) return;
  configuring.value = true;
  const targetId = plan.value.id;
  try {
    const result = await configureWorkflowWithAi(plan.value.workflow);
    if (!result.changes.length) {
      toastr.info('The workflow\'s dynamic parameters are already set up; nothing to change.', 'BaiBai Image');
      return;
    }
    assistResult.value = result;
    assistDraft.value = result.workflow;
    assistTargetId.value = targetId;
    assistOpen.value = true;
  } catch (error) {
    toastr.error(errorMessage(error), 'AI workflow configuration failed');
  } finally {
    configuring.value = false;
  }
}

function closeAssist() {
  assistOpen.value = false;
  assistResult.value = null;
  assistDraft.value = '';
  assistTargetId.value = '';
}

function applyAssist() {
  try {
    const target = settings.comfyui.workflows.find(w => w.id === assistTargetId.value);
    if (!target) throw new Error('The target workflow was deleted; configure it again');
    const placeholders = getWorkflowPlaceholders(assistDraft.value);
    if (!placeholders.includes('prompt') && !placeholders.includes('nl')) throw new Error('The preview requires %prompt% or %nl%.');
    target.workflow = assistDraft.value;
    const name = target.name;
    closeAssist();
    toastr.success(`Applied the AI-configured workflow (${name})`, 'BaiBai Image');
    if (placeholders.includes('nl') && !target.naturalLanguage) {
      toastr.info('Configured %nl%. Choose Natural language or JSON in Generation settings.', 'BaiBai Image');
    }
  } catch (error) {
    toastr.error(errorMessage(error), 'Could not apply the workflow');
  }
}
</script>

<template>
  <div class="panel">
    <div class="bbi-sections">
      <button v-if="!inUse" class="bbi-btn bbi-btn-sm bbi-btn-primary" type="button" @click="settings.defaultBackend = 'comfyui'">Use ComfyUI</button>
      <ComfyQuick :key="active.id" :plan="active" :lists="lists" :status="fetchStatus" :fetching="fetching"
        @advanced="openPlan(active)" @duplicate="duplicateWorkflow(active,true)" @refresh="onFetchModels()" />
      <Collapsible title="Manage workflows" :open="false">
        <!-- 只是一张列表:点行切换出图用的方案,点 ✎ 才弹出它的全部设置 -->
        <div class="grp" role="radiogroup" aria-label="Workflows">
          <div
            v-for="w in settings.comfyui.workflows"
            :key="w.id"
            class="grp-item plan-item"
            :class="{ 'is-on': w.id === active.id }"
          >
            <button
              class="item-main"
              type="button"
              role="radio"
              :aria-checked="w.id === active.id"
              :title="w.id === active.id ? 'Active workflow' : 'Activate workflow'"
              @click="switchTo(w)"
            >
              <span class="plan-radio" aria-hidden="true"></span>
              <span class="item-name">{{ w.name || 'Untitled workflow' }}</span>
            </button>
            <span class="item-ops">
              <button class="icon-btn" type="button" title="Edit workflow" aria-label="Edit workflow" @click="openPlan(w)">
                <Icon name="edit" :size="14" />
              </button>
              <button
                class="icon-btn"
                type="button"
                title="Duplicate workflow"
                aria-label="Duplicate workflow"
                @click="duplicateWorkflow(w)"
              >
                <Icon name="copy" :size="14" />
              </button>
              <button
                class="icon-btn is-danger"
                type="button"
                :disabled="!canRemove"
                :title="canRemove ? 'Delete workflow' : 'Keep at least one workflow'"
                aria-label="Delete workflow"
                @click="askRemoveWorkflow(w)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </div>
        </div>
        <div class="list-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="addWorkflow">
            <Icon name="plus" :size="12" />
            New workflow
          </button>
          <span class="list-foot-spacer"></span>
          <button
            class="quiet-btn"
            type="button"
            :disabled="testing"
            title="Test active connection"
            @click="onTestConnection"
          >
            <Icon name="plug" :size="13" />
            {{ testing ? 'Connecting…' : 'Test connection' }}
          </button>
          <span v-if="inUse" class="in-use"><Icon name="check" :size="13" /> Using ComfyUI </span>
          <button
            v-else
            class="bbi-btn bbi-btn-sm bbi-btn-primary"
            type="button"
            @click="settings.defaultBackend = 'comfyui'"
          >
            Use ComfyUI
          </button>
        </div>
      </Collapsible>

      <Collapsible title="Prompt library" :open="false">
        <div class="grp">
          <div v-for="set in promptLibrary" :key="set.id" class="grp-item">
            <button class="item-main" type="button" @click="openPromptSet(set)">
              <span class="item-body">
                <span class="item-title">
                  <span class="kind-tag" :class="`is-${set.kind}`">{{ kindLabel(set.kind) }}</span>
                  <span class="item-name">{{ set.name || 'Untitled prompt set' }}</span>
                </span>
                <span class="item-meta">{{ promptSetMeta(set) }}</span>
              </span>
            </button>
            <span class="item-ops">
              <button
                class="icon-btn"
                type="button"
                :title="isBuiltinComfyPromptSet(set.id) ? 'View prompt set' : 'Edit prompt set'"
                :aria-label="isBuiltinComfyPromptSet(set.id) ? 'View prompt set' : 'Edit prompt set'"
                @click="openPromptSet(set)"
              >
                <Icon :name="isBuiltinComfyPromptSet(set.id) ? 'eye' : 'edit'" :size="14" />
              </button>
              <button
                class="icon-btn"
                type="button"
                title="Duplicate as a custom set"
                aria-label="Copy prompt set"
                @click="startNewPromptSet(set.kind, set)"
              >
                <Icon name="copy" :size="14" />
              </button>
              <button
                class="icon-btn is-danger"
                type="button"
                :disabled="isBuiltinComfyPromptSet(set.id) || plansUsingPromptSet(set.id).length > 0"
                :title="promptRemoveTitle(set)"
                aria-label="Delete prompt set"
                @click="askRemovePromptSet(set)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </div>
        </div>
        <div class="list-foot">
          <button
            v-for="k in COMFY_KINDS"
            :key="k.value"
            class="bbi-btn bbi-btn-sm"
            type="button"
            @click="startNewPromptSet(k.value)"
          >
            <Icon name="plus" :size="12" />
            New {{ k.label }} prompt set
          </button>
        </div>
        <p class="grp-foot">
          Each set pairs prompt instructions with a checklist, built-in sets update automatically; duplicate to edit. Reassign workflows before deleting sets.
        </p>
      </Collapsible>

      <Collapsible title="Connection" :open="false">
        <div class="grp">
          <div v-for="server in settings.comfyui.servers" :key="server.id" class="grp-item srv-item">
            <input
              v-model="server.name"
              class="bbi-input srv-name"
              type="text"
              placeholder="Name"
              spellcheck="false"
              aria-label="Connection name"
            />
            <input
              v-model="server.url"
              class="bbi-input"
              type="text"
              placeholder="http://127.0.0.1:8188"
              spellcheck="false"
              aria-label="Connection URL"
            />
            <span class="item-ops">
              <button
                class="icon-btn"
                type="button"
                :disabled="!!testingServerId"
                :title="testingServerId === server.id ? 'Connecting…' : 'Test connection'"
                aria-label="Test connection"
                @click="onTestServer(server)"
              >
                <Icon :name="testingServerId === server.id ? 'refresh' : 'plug'" :size="14" />
              </button>
              <button
                class="icon-btn is-danger"
                type="button"
                :disabled="plansUsingServer(server.id).length > 0"
                :title="serverRemoveTitle(server)"
                aria-label="Delete connection"
                @click="askRemoveServer(server)"
              >
                <Icon name="trash" :size="14" />
              </button>
            </span>
          </div>
        </div>
        <div class="list-foot">
          <button class="bbi-btn bbi-btn-sm" type="button" @click="addServer">
            <Icon name="plus" :size="12" />
            Add connection
          </button>
        </div>
        <p class="grp-foot">This connection is in use; reassign workflows before deleting it.</p>
      </Collapsible>
    </div>

    <ConfirmDialog
      v-model:open="deleteOpen"
      :title="pendingDelete ? DELETE_TITLES[pendingDelete.type] : ''"
      confirm-text="Delete"
      confirm-icon="trash"
      tone="danger"
      @confirm="confirmDelete"
    >
      Delete “{{ pendingDelete?.name }}”? This cannot be undone.
    </ConfirmDialog>

    <!-- ===== 方案编辑弹窗:全部设置按「来源 / 画面 / 工作流」分组,改动即时生效 ===== -->
    <ModalMask :open="planOpen" @close="closePlan">
      <div v-if="planOpen" class="bbi-modal plan-modal" role="dialog" aria-modal="true" aria-label="Edit workflow">
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">Edit workflow</span>
          <button class="bbi-icon-mini" type="button" title="Close" aria-label="Close" @click="closePlan">
            <Icon name="close" />
          </button>
        </header>

        <input
          v-model="plan.name"
          class="bbi-input plan-name-input"
          type="text"
          placeholder="Workflow name"
          spellcheck="false"
          aria-label="Workflow name"
        />

        <section class="grp-sec">
          <div class="grp-cap">Source</div>
          <div class="grp">
            <div class="grp-row">
              <span class="grp-label">Type</span>
              <div class="bbi-segmented seg-sm" role="radiogroup" aria-label="Generation mode">
                <button
                  v-for="opt in COMFY_KINDS"
                  :key="opt.value"
                  class="bbi-seg"
                  :class="{ 'is-on': plan.kind === opt.value }"
                  type="button"
                  role="radio"
                  :aria-checked="plan.kind === opt.value"
                  @click="setKind(opt.value)"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <div class="grp-row">
              <span class="grp-label">Connection</span>
              <BbiSelect
                class="grp-ctl-w"
                v-model="planServerId"
                :options="serverOptions"
                aria-label="Connection for this workflow"
              />
            </div>
            <div class="grp-row">
              <span class="grp-label">
                Prompt set
                <small class="grp-sub">{{ planPromptSetHint }}</small>
              </span>
              <span class="grp-ctl">
                <BbiSelect
                  class="grp-ctl-w is-short"
                  v-model="planPromptSetId"
                  :options="promptOptions"
                  aria-label="Attached prompt set"
                />
                <button
                  class="icon-btn"
                  type="button"
                  title="View / Edit prompt set"
                  aria-label="View or edit prompt set"
                  @click="openPlanPromptSet"
                >
                  <Icon name="text" :size="14" />
                </button>
              </span>
            </div>
          </div>
          <p v-if="isComic" class="grp-foot">
            The planner selects key moments and chooses the page count and panel layout.
          </p>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">Composition</div>
          <div class="grp">
            <!-- 漫画为多格叙事,不适用单图出场角色策略 -->
            <div v-if="!isComic" class="grp-row">
              <span class="grp-label">
                Cast
                <small class="grp-sub">{{ planCastModeDesc }}</small>
              </span>
              <BbiSelect
                class="grp-ctl-w"
                v-model="planCastMode"
                :options="castModeOptions"
                aria-label="Cast selection"
              />
            </div>
            <div class="grp-row">
              <span class="grp-label">Orientation</span>
              <div
                class="bbi-segmented seg-sm"
                role="radiogroup"
                aria-label="Orientation"
                title="Saved orientations stay intact, switch back to Automatic to restore them"
              >
                <button
                  v-for="opt in ORIENTATION_LOCKS"
                  :key="opt.value"
                  class="bbi-seg"
                  :class="{ 'is-on': plan.orientationLock === opt.value }"
                  type="button"
                  role="radio"
                  :aria-checked="plan.orientationLock === opt.value"
                  @click="plan.orientationLock = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <label class="grp-row">
              <span class="grp-label">Portrait size</span>
              <input
                class="bbi-input grp-short"
                type="text"
                v-model="plan.portraitSize"
                list="comfy-portrait-presets"
                placeholder="832×1216"
                spellcheck="false"
              />
            </label>
            <label class="grp-row">
              <span class="grp-label">Landscape size</span>
              <input
                class="bbi-input grp-short"
                type="text"
                v-model="plan.landscapeSize"
                list="comfy-landscape-presets"
                placeholder="1216×832"
                spellcheck="false"
              />
            </label>
            <div v-if="!isComic" class="grp-row">Choose output formats in Generation settings ⚙ on the main panel.</div>
          </div>
          <p class="grp-foot">Automatic lets the AI choose orientation per scene; a lock sets the composition for every image.</p>
          <datalist id="comfy-portrait-presets">
            <option value="832×1216">Portrait</option>
            <option value="1024×1536">Large portrait</option>
            <option value="1024×1024">Square</option>
          </datalist>
          <datalist id="comfy-landscape-presets">
            <option value="1216×832">Landscape</option>
            <option value="1536×1024">Large landscape</option>
            <option value="1024×1024">Square</option>
          </datalist>
        </section>

        <section class="grp-sec">
          <div class="grp-cap">
            Workflow
            <span class="grp-cap-tools">
              <span
                class="bbi-prompt-state state-pill"
                :class="`is-${modeState.tone}`"
                :title="modeState.detail || undefined"
              >
                {{ modeState.text }}
              </span>
              <div class="bbi-segmented seg-sm" role="radiogroup" aria-label="Configuration">
                <button
                  v-for="opt in modeOptions"
                  :key="opt.value"
                  class="bbi-seg"
                  :class="{ 'is-on': plan.mode === opt.value }"
                  type="button"
                  role="radio"
                  :aria-checked="plan.mode === opt.value"
                  @click="plan.mode = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </span>
          </div>

          <!-- 简易:选模型填参数,JSON 由插件按模板组装 -->
          <div v-if="plan.mode === 'simple'" class="grp">
            <div class="grp-row">
              <span class="grp-label">Architecture</span>
              <BbiSelect
                class="grp-ctl-w"
                :model-value="plan.simple.template"
                :options="templateOptions"
                aria-label="Model architecture"
                @update:model-value="onTemplateChange"
              />
            </div>
            <div class="grp-row">
              <span class="grp-label">Model</span>
              <BbiCombo
                class="grp-ctl-w"
                v-model="plan.simple.model"
                :options="modelOptions"
                placeholder="safetensors / gguf file name"
                aria-label="Model file"
              />
            </div>
            <label v-if="meta.modelKind === 'unet'" class="grp-row is-clickable">
              <span class="grp-label">
                GGUF format
                <small class="grp-sub">Use UnetLoaderGGUF to load; detected from the selected file</small>
              </span>
              <input v-model="plan.simple.gguf" type="checkbox" class="bbi-checkbox" />
            </label>
            <div class="grp-row">
              <span class="grp-label">VAE</span>
              <BbiCombo
                class="grp-ctl-w"
                v-model="plan.simple.vae"
                :options="vaeOptions"
                :placeholder="meta.vaePlaceholder"
                aria-label="VAE file"
              />
            </div>
            <div v-for="clip in meta.clips" :key="clip.key" class="grp-row">
              <span class="grp-label">{{ clip.label }}</span>
              <BbiCombo
                class="grp-ctl-w"
                v-model="plan.simple[clip.key]"
                :options="clipOptions"
                placeholder="CLIP file name"
                :aria-label="clip.label"
              />
            </div>
            <div class="grp-row">
              <span class="grp-note" :class="{ 'is-error': !!fetchError }">{{ fetchStatus }}</span>
              <button class="quiet-btn" type="button" :disabled="fetching" @click="onFetchModels()">
                <Icon name="refresh" :size="13" />
                {{ fetching ? 'Loading…' : lists ? 'Refresh model lists' : 'Load model lists' }}
              </button>
            </div>
          </div>

          <!-- 自定义:粘贴 API 格式 JSON -->
          <template v-else>
            <div class="grp">
              <div class="grp-row is-stack">
                <span class="grp-note">In ComfyUI choose Save (API Format), then paste the full export here.</span>
                <BbiTextarea
                  v-model="plan.workflow"
                  class="grp-textarea"
                  :rows="8"
                  :max-rows="24"
                  mono
                  placeholder='{"3": {"class_type": "KSampler", ...}, ...}'
                />
              </div>
              <div class="grp-row">
                <span class="grp-label">
                  Map placeholders
                  <small class="grp-sub">AI locates prompts, seed and size nodes; node and model names go to the tag generation API</small>
                </span>
                <button
                  class="bbi-btn bbi-btn-sm bbi-btn-primary"
                  type="button"
                  :disabled="configuring || !plan.workflow.trim()"
                  @click="onAutoConfigure"
                >
                  <Icon name="sparkles" :size="12" />
                  {{ configuring ? 'Analyzing…' : 'AI setup' }}
                </button>
              </div>
            </div>
            <p class="grp-foot">Available placeholders · %prompt% %negative_prompt% %seed% %nl% %width% %height%</p>
          </template>
        </section>

        <template v-if="plan.mode === 'simple'">
          <section class="grp-sec">
            <div class="grp-cap">
              LoRA
              <span class="grp-cap-tools">
                <button class="quiet-btn" type="button" title="Add LoRA(supports chaining)" @click="addLora">
                  <Icon name="plus" :size="13" />
                  Add
                </button>
              </span>
            </div>
            <div class="grp">
              <div v-for="(lora, index) in plan.simple.loras" :key="index" class="grp-row lora-row">
                <BbiCombo
                  class="lora-name"
                  v-model="lora.name"
                  :options="loraOptions"
                  placeholder="LoRA file name"
                  aria-label="LoRA file"
                />
                <span class="grp-ctl">
                  <input
                    class="bbi-input lora-str"
                    type="number"
                    v-model.number="lora.strength"
                    min="0"
                    max="2"
                    step="0.05"
                    title="Strength"
                    aria-label="LoRA strength"
                  />
                  <button
                    class="icon-btn is-danger"
                    type="button"
                    title="Delete this LoRA"
                    aria-label="Delete this LoRA"
                    @click="removeLora(index)"
                  >
                    <Icon name="trash" :size="14" />
                  </button>
                </span>
              </div>
              <div v-if="!plan.simple.loras.length" class="grp-row">
                <span class="grp-note">No LoRA</span>
              </div>
            </div>
            <p class="grp-foot">Loaders can be chained. Add LoRA triggers in the positive prompt or tags.</p>
          </section>

          <section class="grp-sec">
            <div class="grp-cap">Sampling</div>
            <div class="grp">
              <label class="grp-row">
                <span class="grp-label">Steps</span>
                <input class="bbi-input grp-short" type="number" v-model.number="plan.simple.steps" min="1" max="150" />
              </label>
              <label v-if="plan.simple.template !== 'flux'" class="grp-row">
                <span class="grp-label">CFG</span>
                <input
                  class="bbi-input grp-short"
                  type="number"
                  v-model.number="plan.simple.cfg"
                  min="1"
                  max="30"
                  step="0.5"
                />
              </label>
              <label v-if="plan.simple.template === 'flux'" class="grp-row">
                <span class="grp-label">
                  Guidance
                  <small class="grp-sub">FluxGuidance strength;1 = skip this node</small>
                </span>
                <input
                  class="bbi-input grp-short"
                  type="number"
                  v-model.number="plan.simple.guidance"
                  min="1"
                  max="10"
                  step="0.1"
                />
              </label>
              <label v-if="plan.simple.template === 'anima'" class="grp-row">
                <span class="grp-label">
                  Shift
                  <small class="grp-sub">ModelSamplingAuraFlow shift</small>
                </span>
                <input
                  class="bbi-input grp-short"
                  type="number"
                  v-model.number="plan.simple.shift"
                  min="0"
                  max="10"
                  step="0.1"
                />
              </label>
              <div class="grp-row">
                <span class="grp-label">Sampler</span>
                <BbiCombo
                  class="grp-ctl-w"
                  v-model="plan.simple.sampler"
                  :options="samplerOptions"
                  placeholder="euler"
                  aria-label="Sampler"
                />
              </div>
              <div class="grp-row">
                <span class="grp-label">Scheduler</span>
                <BbiCombo
                  class="grp-ctl-w"
                  v-model="plan.simple.scheduler"
                  :options="schedulerOptions"
                  placeholder="normal"
                  aria-label="Scheduler"
                />
              </div>
            </div>
          </section>

          <section class="grp-sec">
            <div class="grp-cap">Fixed prompts</div>
            <div class="grp">
              <div class="grp-row is-stack">
                <span class="grp-note">Quality and style tags go before the generated text.</span>
                <BbiTextarea v-model="plan.simple.positive" class="grp-textarea" :rows="2" :max-rows="6" />
              </div>
              <div v-if="meta.supportsNegative" class="grp-row is-stack">
                <span class="grp-note">Global exclusions go before scene-specific exclusions.</span>
                <BbiTextarea v-model="plan.simple.negative" class="grp-textarea" :rows="2" :max-rows="6" />
              </div>
            </div>
          </section>
        </template>

        <footer class="bbi-modal-foot">
          <span v-if="plan.id === active.id" class="plan-current"><Icon name="check" :size="13" /> Active workflow</span>
          <button v-else class="bbi-btn" type="button" @click="switchTo(plan)">Use this workflow</button>
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="closePlan">Done</button>
        </footer>
      </div>
    </ModalMask>

    <!-- ===== 提示词编辑弹窗(与设置页自定义提示词同款,多一个名称与页签) ===== -->
    <!-- 可能从方案弹窗里叠开,故走叠加层 -->
    <ModalMask :open="!!editingPrompt" top-layer @close="closePromptSet">
      <div
        v-if="editingPrompt"
        class="bbi-modal bbi-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Edit prompt set"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">
            {{ editingPrompt.readonly ? 'View' : editingPrompt.isNew ? 'New ' : 'Edit ' }}{{ kindLabel(editingPrompt.kind) }} prompt set
          </span>
          <button class="bbi-icon-mini" type="button" title="Close" @click="closePromptSet">
            <Icon name="close" />
          </button>
        </header>

        <div class="ps-name-row">
          <span class="bbi-modal-label">Name</span>
          <input
            v-model="promptDraft.name"
            class="bbi-input"
            type="text"
            placeholder="Prompt set name"
            spellcheck="false"
            :readonly="editingPrompt.readonly"
          />
        </div>

        <p class="bbi-modal-label ps-impact">{{ promptImpact }}</p>

        <div class="bbi-segmented ps-tabs" role="tablist" aria-label="Prompt tabs">
          <button
            v-for="tab in PROMPT_TABS"
            :key="tab.value"
            class="bbi-seg"
            :class="{ 'is-on': promptTab === tab.value }"
            type="button"
            role="tab"
            :aria-selected="promptTab === tab.value"
            @click="promptTab = tab.value"
          >
            {{ tab.label }}
          </button>
        </div>

        <p class="bbi-modal-label">{{ promptTabHint }}</p>

        <div v-if="promptMacros.length" class="bbi-macro-bar">
          <span class="bbi-macro-tip">Insert macro:</span>
          <button
            v-for="mac in promptMacros"
            :key="mac.token"
            class="bbi-macro"
            type="button"
            :title="mac.desc"
            @click="insertPromptMacro(mac.token)"
          >
            {{ mac.token }}
          </button>
        </div>

        <BbiTextarea
          ref="promptArea"
          v-model="promptText"
          class="bbi-prompt-area"
          :rows="12"
          :max-rows="28"
          mono
          :readonly="editingPrompt.readonly"
        />

        <footer class="bbi-modal-foot">
          <template v-if="!editingPrompt.readonly">
            <button
              class="bbi-btn bbi-btn-danger"
              type="button"
              title="Reset this tab to its built-in version, keep the other tab"
              @click="resetPromptTab"
            >
              <Icon name="refresh" /> {{ promptResetLabel }}
            </button>
            <span class="bbi-modal-foot-spacer"></span>
            <button class="bbi-btn" type="button" @click="closePromptSet">Cancel</button>
            <button class="bbi-btn bbi-btn-primary" type="button" @click="savePromptSet">Done</button>
          </template>
          <template v-else>
            <button class="bbi-btn" type="button" @click="forkBuiltinInEditor">
              <Icon name="copy" /> Make a custom copy
            </button>
            <span class="bbi-modal-foot-spacer"></span>
            <button class="bbi-btn bbi-btn-primary" type="button" @click="closePromptSet">Close</button>
          </template>
        </footer>
      </div>
    </ModalMask>

    <ModalMask :open="assistOpen" top-layer @close="closeAssist">
      <div
        v-if="assistResult"
        class="bbi-modal workflow-assist-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Preview AI-configured workflow"
      >
        <header class="bbi-modal-head">
          <span class="bbi-modal-title">Preview workflow changes</span>
          <button class="bbi-icon-mini" type="button" title="Close" aria-label="Close" @click="closeAssist">
            <Icon name="close" />
          </button>
        </header>

        <p class="bbi-field-hint">The original text and macros are rebuilt locally; the AI only returns what each node does. Check before applying.</p>
        <div class="workflow-change-list">
          <div
            v-for="change in assistResult.changes"
            :key="`${change.node}:${change.input}`"
            class="workflow-change"
          >
            <span class="workflow-change-role">{{ purposeLabels[change.purpose] }}</span>
            <code>{{ change.node }}.inputs.{{ change.input }}</code>
          </div>
        </div>

        <BbiTextarea v-model="assistDraft" :rows="10" :max-rows="24" mono />

        <p v-if="assistResult.nlMode !== 'none'" class="workflow-detection">
          Natural language:{{ assistResult.nlMode === 'combined' ? 'Shares the input with positive tags' : 'Uses its own input' }}
        </p>
        <p v-if="assistResult.hasNegative" class="workflow-detection">
          Dynamic negative words are set up; when generating tags, the AI also writes extra negative tags per image.
        </p>

        <footer class="bbi-modal-foot">
          <span class="bbi-modal-foot-spacer"></span>
          <button class="bbi-btn" type="button" @click="closeAssist">Cancel</button>
          <button class="bbi-btn bbi-btn-primary" type="button" @click="applyAssist">
            <Icon name="check" />
            Apply workflow
          </button>
        </footer>
      </div>
    </ModalMask>
  </div>
</template>

<style scoped>
/* ==========================================================================
   分组列表:本面板唯一的排布语言。小标题(grp-cap)+ 白卡(grp)+ 卡内行(grp-row / grp-item),
   行间只一根细线;标签在左、控件在右,控件统一宽度、右缘对齐。
   方案 / 提示词库 / 渠道三张列表与方案弹窗里的各组设置同一套几何,读起来才是一个产品。
   ========================================================================== */
.grp {
  --ctl-w: 260px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface);
  overflow: hidden;
}
.grp-sec {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
}
.grp-cap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-height: 28px;
  padding: 0 2px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--bbi-ink-soft);
}
.grp-cap-tools {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  letter-spacing: 0;
}
.grp-foot {
  margin: 0 4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--bbi-ink-muted);
}
.grp-foot.is-warn {
  color: var(--bbi-warning);
}
.list-foot + .grp-foot {
  margin-top: 10px;
}

/* —— 设置行:左标签 / 右控件 —— */
.grp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 46px;
  padding: 7px 12px 7px 14px;
}
.grp-row + .grp-row,
.grp-item + .grp-item {
  border-top: 1px solid var(--bbi-line);
}
.grp-row.is-clickable {
  cursor: pointer;
}
/* 块级控件(文本框)占满整行:说明在上、框在下 */
.grp-row.is-stack {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 10px 12px 12px 14px;
}
.grp-label {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 13px;
  color: var(--bbi-ink);
  white-space: nowrap;
}
.grp-sub {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
  white-space: normal;
}
.grp-note {
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--bbi-ink-muted);
}
.grp-note.is-error {
  color: var(--bbi-danger);
}
.grp-ctl {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
}
/* 下拉/组合框统一宽度(.grp 前缀抬高优先级,压过子组件根类自带的 180px / 100%);窄了就跟着缩 */
.grp .grp-ctl-w {
  width: var(--ctl-w);
  flex: 0 1 auto;
  min-width: 0;
}
/* 后面跟一个 30px 图标钮的:扣掉钮宽 + 间距,右缘仍与别的行对齐 */
.grp .grp-ctl-w.is-short {
  width: calc(var(--ctl-w) - 36px);
}
/* 卡内输入框与下拉同高(下拉 6px 上下内边距);:deep 才够得着组合框内部的 input。
   只改上下,不碰左右——组合框靠 padding-right 给三角让位 */
.grp :deep(.bbi-input) {
  padding-top: 6px;
  padding-bottom: 6px;
  line-height: 1.5;
}
/* 尺寸、步数这类短值:窄框、数位靠右,与行右缘对齐 */
.grp-short {
  width: 124px;
  flex: none;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
/* 卡内文本框:去描边、垫次级底色,不在白卡里再套一层框;聚焦时才描出来 */
.grp .grp-textarea {
  border-color: transparent;
  background: var(--bbi-surface-2);
}
.grp .grp-textarea:focus {
  border-color: var(--bbi-accent);
  background: var(--bbi-surface);
}

/* 行内的小号分段开关:默认 .bbi-seg 是页级尺寸,放进 46px 的行里太胖 */
.seg-sm {
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: var(--bbi-radius-sm);
}
.seg-sm .bbi-seg {
  padding: 4px 12px;
  font-size: 12.5px;
  border-radius: 6px;
}

/* 状态药丸:复用全局 bbi-prompt-state 基样式,此处只按 tone 上色 */
.state-pill.is-ok {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
  border-color: transparent;
}
.state-pill.is-error {
  color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
  border-color: transparent;
}

/* —— 列表行:主体可点(选中 / 打开),操作钮挂在行尾 —— */
.grp-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 8px;
}
.item-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 6px 10px 14px;
  border: 0;
  background: transparent;
  color: var(--bbi-ink);
  font-family: var(--bbi-font-sans);
  text-align: left;
  cursor: pointer;
}
.item-main:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
  border-radius: var(--bbi-radius-sm);
}
.item-body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.item-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 600;
  transition: color var(--bbi-dur) var(--bbi-ease);
}
.item-main:hover .item-name {
  color: var(--bbi-accent);
}
.item-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--bbi-ink-muted);
}
.item-ops {
  display: flex;
  gap: 2px;
  flex: none;
}

/* 方案行:只有圆点 + 名字,行高与设置行(46px)对齐;圆点 = 当前出图用的那套,选中行底色从左侧淡入 */
.plan-item .item-main {
  min-height: 46px;
}
.plan-item.is-on {
  background: linear-gradient(90deg, var(--bbi-accent-soft), transparent 70%);
}
.plan-radio {
  position: relative;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1.5px solid var(--bbi-line-strong);
  border-radius: 50%;
  transition: border-color var(--bbi-dur) var(--bbi-ease);
}
.item-main:hover .plan-radio,
.plan-item.is-on .plan-radio {
  border-color: var(--bbi-accent);
}
/* 不用 inset 简写:部分移动端 WebView 不认(同 base.css .bbi-overlay) */
.plan-item.is-on .plan-radio::after {
  content: '';
  position: absolute;
  top: 3px;
  right: 3px;
  bottom: 3px;
  left: 3px;
  border-radius: 50%;
  background: var(--bbi-accent);
}

/* 类型小标:插画用强调色、漫画用警示色,扫一眼就能分组 */
.kind-tag {
  flex: none;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.7;
}
.kind-tag.is-realistic,
.kind-tag.is-illustration {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.kind-tag.is-comic {
  color: var(--bbi-warning);
  background: var(--bbi-warning-soft);
}

/* 渠道行:名称定宽 + 地址吃满 + 两个操作(放在 .grp-item 之后,覆盖其 flex) */
.srv-item {
  display: grid;
  grid-template-columns: minmax(0, 8.5em) minmax(0, 1fr) auto;
  gap: 8px;
  padding: 8px 8px 8px 12px;
}
.srv-item > .bbi-input {
  min-width: 0;
}

/* LoRA 行:文件名吃满,强度与删除收尾 */
.lora-row {
  padding-right: 8px;
}
.grp .lora-name {
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
}
.lora-str {
  width: 72px;
  flex: none;
  text-align: right;
}

/* 列表下方的操作条:新建在左,测试与「用它出图」在右 */
.list-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.list-foot-spacer {
  flex: 1 1 auto;
}
.in-use,
.plan-current {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--bbi-accent);
  white-space: nowrap;
}

/* —— 按钮:图标钮(行尾操作)与文字钮(次要动作),都不带框 —— */
.icon-btn {
  flex: none;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.icon-btn:hover:not(:disabled) {
  color: var(--bbi-ink);
  background: var(--bbi-surface-2);
}
.icon-btn.is-danger:not(:disabled) {
  color: var(--bbi-danger);
}
.icon-btn.is-danger:not(:disabled):hover {
  background: var(--bbi-danger-soft);
}
.icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.icon-btn:focus-visible,
.quiet-btn:focus-visible {
  outline: 2px solid var(--bbi-accent);
  outline-offset: -2px;
}
.quiet-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 8px;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  background: transparent;
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-sans);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.quiet-btn:hover:not(:disabled) {
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}
.quiet-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

/* —— 方案弹窗 —— */
.plan-modal {
  max-width: 600px;
  gap: 16px;
}
.plan-name-input {
  padding: 9px 12px;
  font-size: 14px;
  font-weight: 600;
}
/* 底栏钉在底部:弹窗内容长,滚到哪都能一键「完成」。负 margin 抵消 .bbi-modal 内边距(同 .bbi-modal-head) */
.plan-modal .bbi-modal-foot {
  position: sticky;
  bottom: -18px;
  z-index: 1;
  align-items: center;
  margin: 0 -18px -18px;
  padding: 12px 18px 18px;
  border-top: 1px solid var(--bbi-line);
  background: var(--bbi-bg);
}

/* —— 提示词弹窗 —— */
.ps-name-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}
.ps-impact {
  margin: 0;
}
.ps-tabs {
  align-self: flex-start;
}

/* —— AI 配置预览弹窗 —— */
.workflow-assist-modal {
  width: min(720px, calc(100vw - 32px));
}
.workflow-change-list {
  display: grid;
  gap: 6px;
  margin: 12px 0;
}
.workflow-change {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-size: 12px;
}
.workflow-change-role {
  flex: 0 0 118px;
  color: var(--bbi-ink);
  font-weight: 600;
}
.workflow-change code {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--bbi-accent);
  font-family: var(--bbi-font-mono);
}
.workflow-detection {
  margin: 9px 0 0;
  color: var(--bbi-ink-soft);
  font-size: 12px;
  line-height: 1.5;
}

/* 以下为借用的「看起来全局」的类名:它们只在别的组件 scoped 块里声明,
   scoped 不跨组件,故连 base 规则一起补一份(漏了会渲染成浏览器原生样式)。 */
.bbi-icon-mini {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-sm);
  background: var(--bbi-surface);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  font-size: 12px;
}
.bbi-icon-mini:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
}
.bbi-modal-wide {
  max-width: 680px;
}
.bbi-prompt-area {
  line-height: 1.6;
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}
.bbi-modal-foot-spacer {
  flex: 1 1 auto;
}
.bbi-btn-danger {
  color: var(--bbi-danger);
  border-color: var(--bbi-line-strong);
}
.bbi-btn-danger:hover {
  color: var(--bbi-danger);
  border-color: var(--bbi-danger);
  background: var(--bbi-danger-soft);
}
.bbi-macro-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bbi-macro-tip {
  font-size: 12px;
  color: var(--bbi-ink-muted);
  margin-right: 2px;
}
.bbi-macro {
  padding: 3px 9px;
  border: 1px solid var(--bbi-line-strong);
  border-radius: var(--bbi-radius-pill);
  background: var(--bbi-surface-2);
  color: var(--bbi-ink-soft);
  font-family: var(--bbi-font-mono);
  font-size: 12px;
  cursor: pointer;
  transition: color var(--bbi-dur) var(--bbi-ease), border-color var(--bbi-dur) var(--bbi-ease),
    background var(--bbi-dur) var(--bbi-ease);
}
.bbi-macro:hover {
  color: var(--bbi-accent);
  border-color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

@media (max-width: 640px) {
  /* 窄屏控件列收窄,给标签留出位置(仍按行右缘对齐) */
  .grp {
    --ctl-w: 210px;
  }
  /* 渠道行:名称独占一行,地址与操作同行 */
  .srv-item {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .srv-item > .srv-name {
    grid-column: 1 / -1;
  }
  .workflow-change {
    align-items: flex-start;
    flex-direction: column;
    gap: 3px;
  }
  .workflow-change-role {
    flex-basis: auto;
  }
}
</style>

import {
  builtinComfyPromptSet, comfyPromptSetFor, effectiveComfyFormats, settings,
  type ComfyKind, type ComfyWorkflowPreset,
} from '@/state/settings';

export function attachSet(plan: ComfyWorkflowPreset, id: string) {
  plan.promptSetId = id;
  const set = comfyPromptSetFor(plan);
  plan.promptSetId = set.id;
  plan.promptSetIds = { ...plan.promptSetIds, [plan.kind]: set.id };
  const f = effectiveComfyFormats(plan, set);
  plan.naturalLanguage = plan.kind !== 'comic' && (f.nl || f.json);
}

export function changeMode(plan: ComfyWorkflowPreset, kind: ComfyKind) {
  if (plan.kind === kind) return;
  plan.promptSetIds = { ...plan.promptSetIds, [plan.kind]: plan.promptSetId };
  plan.formatsByMode = { ...plan.formatsByMode, [plan.kind]: effectiveComfyFormats(plan, comfyPromptSetFor(plan)) };
  plan.kind = kind;
  plan.naturalLanguage = false;
  attachSet(plan, plan.promptSetIds[kind] ?? builtinComfyPromptSet(kind).id);
}

export function usage(id: string) {
  return settings.comfyui.workflows.filter(w =>
    comfyPromptSetFor(w).id === id || Object.values(w.promptSetIds ?? {}).includes(id));
}

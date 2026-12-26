import { expect, it } from 'vitest';
import { activeComfyPreset, BUILTIN_COMFY_NSFW_ID, newComfyPromptSet, ORIGINAL_NL_SPEC, settings } from '@/state/settings';
import { COMFY_NSFW_SPEC, COMFY_NSFW_THINKING } from '@/state/builtinPrompts';
import type { STContext } from '@/st/context';
import { buildAutoTagMessages, expandNlSections } from './prompt';

const context = {
  chat: [{ name: 'Narrator', is_user: false, is_system: false, mes: 'Two adults walk into a gallery.' }],
  chatMetadata: {}, name1: 'User', name2: 'Narrator', getCurrentChatId: () => 'fixture',
} as unknown as STContext;

it.each(['tags', 'tags+nl', 'nl', 'json', 'json+box', 'tags+json', 'tags+json+box', 'tags+json+groups', 'tags+json+box+groups'])(
  'preserves the specialized illustration pair for %s and maps only the selected fields', async format => {
    const backend = settings.defaultBackend;
    settings.defaultBackend = 'comfyui';
    const plan = activeComfyPreset();
    const original = { ...plan };
    const copy = newComfyPromptSet('illustration', 'Fixture', BUILTIN_COMFY_NSFW_ID);
    copy.spec += '\nCustom ending.';
    copy.thinking += '\nCustom check.';
    settings.comfyui.promptSets.push(copy);
    const tags = format.includes('tags'), nl = format.includes('nl'), json = format.includes('json');
    const bbox = format.includes('box'), hybrid = format.includes('groups');
    try {
      plan.kind = 'illustration';
      plan.formatsByMode = { illustration: { tags, nl, json, bbox, hybrid } };
      plan.refineNativeScenes = true;
      for (const id of [BUILTIN_COMFY_NSFW_ID, copy.id]) {
        plan.promptSetId = id;
        const messages = await buildAutoTagMessages(context, 0, settings.autoTag, null);
        const texts = messages.map(m => m.content);
        const spec = expandNlSections(id === copy.id ? copy.spec : COMFY_NSFW_SPEC, nl || json)
          .replaceAll('{{nl}}', nl || json ? ORIGINAL_NL_SPEC : '').replace(/\n{3,}/g, '\n\n').trim();
        const checks = expandNlSections(id === copy.id ? copy.thinking : COMFY_NSFW_THINKING, nl || json);
        expect(texts.filter(t => t === spec)).toHaveLength(1);
        expect(texts.filter(t => t === checks)).toHaveLength(1);
        const all = texts.join('\n');
        expect(all).not.toContain('as visual references only');
        expect(all).toContain('field:"new"');
        expect(all.includes('Omit the image tag field')).toBe(!tags);
        expect(all.includes('Apply individual tag checks')).toBe(tags && json);
        expect(all.includes('Write the complete scene in natural English')).toBe(!tags && nl);
        expect(all.includes('in summary.caption and each participant')).toBe(json);
        expect(all.includes('Include a normalized bbox')).toBe(bbox);
        if (json || !tags) expect(all.indexOf('apply every visual requirement')).toBeGreaterThan(all.indexOf(checks));
      }
    } finally {
      settings.comfyui.promptSets.pop();
      Object.assign(plan, original);
      settings.defaultBackend = backend;
    }
  },
);

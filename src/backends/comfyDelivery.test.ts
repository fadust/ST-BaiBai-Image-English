import { describe, expect, it } from 'vitest';
import { assembleComfyWorkflow, renderWorkflowTemplate } from './comfyui';
import { editTextSource, inspectComfyGraph, textSources } from './comfyWorkflowControls';
import type { ComfyRunConn } from '@/state/settings';

const template = {
  74: { class_type: 'CLIPTextEncode', inputs: { text: ['258', 0], clip: ['245', 1] } },
  237: { class_type: 'PrimitiveStringMultiline', inputs: { value: 'ink' }, _meta: { title: 'Default positive' } },
  239: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry, %negative_prompt%', clip: ['245', 1] } },
  248: { class_type: 'PrimitiveStringMultiline', inputs: { value: '\n%prompt%\n\n%nl%' } },
  258: { class_type: 'StringConcatenate', inputs: { string_a: ['237', 0], string_b: ['248', 0], delimiter: ',' } },
  264: { class_type: 'SaveText', inputs: { text: ['258', 0] } },
};
const workflow = JSON.stringify(template);
const conn = { mode: 'custom', workflow, portraitSize: '768×1344' } as ComfyRunConn;
describe('ComfyUI delivery', () => {
  it('resolves both Moss encoders after local edits without changing the join, links, or placeholders', () => {
    const fields = textSources(workflow);
    const style = fields.find(s => s.id === '237.value')!;
    const negative = fields.find(s => s.id === '239.text')!;
    const edited = editTextSource(editTextSource(workflow, style, 'watercolor'), negative, 'noise');
    const graph = JSON.parse(edited);
    for (const id of [74,248,258,264]) expect(graph[id]).toEqual(template[id as keyof typeof template]);
    expect(graph[239].inputs.text).toBe('noise, %negative_prompt%');
    const nl = JSON.stringify({ caption: 'A train departs.' });
    const formats = { tags: true, nl: false, json: true, bbox: false };
    const result = assembleComfyWorkflow({ ...conn, workflow: edited, formats }, { prompt:'train', nl, negative_prompt:'letters' });
    expect(inspectComfyGraph(result)).toEqual([
      { node:'74', text:'watercolor,\ntrain\n\n' + nl },
      { node:'239', text:'noise, letters' },
    ]);
  });

  it('delivers NL alone and never fabricates tags or boxes', () => {
    const formats = { tags: false, nl: true, json: false, bbox: false };
    const graph = assembleComfyWorkflow({ ...conn, formats }, { prompt:'', nl:'Rain falls.' });
    expect(graph[248].inputs).toEqual({ value:'\n\n\nRain falls.' });
  });

  it.each(['%prompt%', '%nl%'])('supports a single legacy %s input', slot => {
    const source = JSON.stringify({ 1:{ class_type:'CLIPTextEncode', inputs:{ text:slot } } });
    expect(renderWorkflowTemplate(source, { prompt:'', nl:'Rain.' })[1].inputs).toEqual({ text:'Rain.' });
    expect(renderWorkflowTemplate(source, { prompt:'comic page' })[1].inputs).toEqual({ text:'comic page' });
  });

  it('retains the original Comic page in the prompt slot', () => {
    const page = JSON.stringify({ summary:'Page 1', panels:[{ caption:'Scene' }] });
    expect(assembleComfyWorkflow(conn, {prompt:page, nl:''})[248].inputs).toEqual({value:'\n'+page+'\n\n'});
  });

  it('omits unresolved encoder text when a custom node controls the join', () => {
    const unknown = JSON.parse(workflow);
    unknown[258].class_type = 'CustomPromptJoin';
    expect(inspectComfyGraph(unknown).map(x => x.node)).toEqual(['239']);
  });
});

it.each(['%prompt%', '%nl%'])('routes both selected outputs through a lone %s without dropping either', slot => {
  const source = JSON.stringify({ 1:{ class_type:'CLIPTextEncode', inputs:{ text:'style | '+slot } } });
  for (const json of [true, false]) {
    const nl = json ? '{"items":[]}' : 'Rain falls.';
    const formats = {tags:true, nl:!json, json, bbox:false};
    const graph = assembleComfyWorkflow({...conn,workflow:source,formats},{prompt:'rain',nl});
    expect(graph[1].inputs).toEqual({text:'style | rain\n\n'+nl});
  }
});

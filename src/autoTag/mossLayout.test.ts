import { describe, expect, it } from 'vitest';
import { autoTagProfile, buildAutoTagMessages } from './prompt';
import { parseImagePlan, injectImageTags } from './protocol';
import { renderWorkflowTemplate, previewComfyPrompt } from '@/backends/comfyui';
import { encodeLayout, layoutFrames } from '@/backends/mossLayout';
import { parseImageTagContent, parseImageTags } from '@/st/imageTagRegex';
import { newComfyWorkflow, settings } from '@/state/settings';
import { parsePromptOnlyReply, promptOnlyMessages } from '@/promptOnlyEdit/edit';
import type { STContext } from '@/st/context';

const graph = {
  words: {class_type:'PrimitiveStringMultiline', inputs:{value:'%prompt%\n%nl%'}},
  join: {class_type:'StringConcatenate', inputs:{string_a:'style',string_b:['words',0],delimiter:','}},
  clip: {class_type:'CLIPTextEncode', inputs:{text:['join',0]}},
  neg: {class_type:'CLIPTextEncode', inputs:{text:'%negative_prompt%'}},
  latent: {class_type:'EmptyLatentImage',inputs:{width:832,height:1216}},
  sampler: {class_type:'KSampler',inputs:{latent_image:['latent',0]}},
};
const preset = {
  ...newComfyWorkflow('Test'), mode:'custom' as const, workflow: JSON.stringify(graph),
  specDialect:'moss-anime' as const, portraitSize:'768×1344', nativeLayout:true, url:'http://localhost',
};
const layout = {
  summary:{canvas:'single',caption:'Jo and Kai share a table.'},
  items:[
    {label:'character',caption:'Jo sits on the left.',bbox:[-480,-416,502,-18]},
    {label:'character',caption:'Kai sits on the right.',bbox:[-470,20,502,416]},
    {label:'object',caption:'One shared table.',bbox:[160,-416,608,416]},
  ],
  bbox_coord_space:'abs_centralized',bbox_format:'yxyx',
};
const story='Jo and Kai share a table.';
const segments=[{id:'P1',sourceLine:0,text:story}];
function plan(nl:unknown) {
  const raw=JSON.stringify({images:[{position:'P1',tag:'Jo, Kai',nl,size:'portrait'}],changes:[]});
  return parseImagePlan(raw,segments,1,1,layoutFrames(preset));
}
describe('native MOSS',()=>{
  it('uses the real canvas, removes previous prompt blocks and keeps the paragraph protocol',async()=>{
    const ctx={chat:[{name:'Kai',mes:'Last night.\n<bbi_image>leaked legacy prompt</bbi_image>'},{name:'Kai',mes:story}],
      name1:'Player',name2:'Kai',chatMetadata:{}} as unknown as STContext;
    const old=settings.comfyui;
    const backend=settings.defaultBackend;
    try {
      settings.defaultBackend='comfyui';
      settings.comfyui={...old,workflows:[preset],activeWorkflowId:preset.id};
      expect(autoTagProfile().lockedSize).toBe('portrait');
      const text=(await buildAutoTagMessages(ctx,1,{...settings.autoTag,contextMessages:2},null)).map(m=>m.content).join('\n');
      expect(text).toContain('832 × 1216');
      expect(text).toContain('Last night.');
      expect(text).toContain('"nl":{"summary"');
      expect(text).not.toMatch(/leaked legacy prompt|do not emit numeric|coherent natural-language prose in nl/);
    } finally { settings.comfyui=old; settings.defaultBackend=backend; }
  });
  it('round trips through chat, preview, editor and combined encoder with no duplicate style or names',()=>{
    const saved=injectImageTags(story,plan(layout).images);
    const content=parseImageTagContent(parseImageTags(saved)[0]);
    const values={prompt:content.tag,nl:content.nl,negative_prompt:'preserve',appearance:'extra'};
    const json=JSON.stringify(layout);
    expect(previewComfyPrompt(preset,values).positive).toBe(json);
    const rendered=renderWorkflowTemplate(preset.workflow,values);
    expect(rendered.join.inputs).toEqual({string_a:json,string_b:'',delimiter:''});
    expect(rendered.neg.inputs).toEqual({text:'preserve'});
    const direct = {join:{class_type:'StringConcatenate',inputs:{string_a:'style',string_b:'%nl%',delimiter:','}}};
    expect(renderWorkflowTemplate(JSON.stringify(direct),values).join.inputs).toEqual(rendered.join.inputs);
    expect(promptOnlyMessages(content,'Change shirt')[0].content).toContain('native MOSS');
    expect(parsePromptOnlyReply(JSON.stringify({...content,nl:layout}),content).nl).toBe(json);
  });
  it('rejects prose, inverted boxes and boxes outside the frame',()=>{
    expect(()=>plan('regular prose')).toThrow(/native MOSS/);
    for(const bbox of [[40,0,10,80],[-35,-490,55,190]]) {
      expect(()=>plan({...layout,items:[{...layout.items[0],bbox}]})).toThrow(/bbox/);
    }
  });
  it('keeps legacy prose and dynamic dimensions intact',()=>{
    const res=renderWorkflowTemplate(preset.workflow,{prompt:'Kai',nl:'regular prose'});
    expect(res.join.inputs).toEqual(graph.join.inputs);
    expect(res.words.inputs).toEqual({value:'Kai\nregular prose'});
    const frames=layoutFrames({...preset,workflow:preset.workflow.replace('832','"%width%"')});
    expect(frames.portrait).toEqual({width:768,height:1344});
    expect(encodeLayout(layout)).toBe(JSON.stringify(layout));
  });
});

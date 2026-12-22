import { fullCastPrompt } from './fullCast';
import { readFileSync } from 'node:fs';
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
  it.each(['G26.1','G26.2','G26.3','G26.4'])('assembles the shipped %s pair once with visible names and one finished layout', async version => {
    const { comfyui, defaultBackend } = settings;
    const { prompts } = settings.autoTag;
    try {
      const load = (name: string) => readFileSync(new URL('../../docs/' + version + '/' + name, import.meta.url), 'utf8').trim();
      settings.defaultBackend = 'comfyui';
      settings.comfyui = {
        ...comfyui, activeWorkflowId: preset.id,
        workflows: [{ ...preset, refineNativeScenes: true, fullCastScenes: true }],
      };
      settings.autoTag.prompts = {
        ...prompts,
        mossAnimeSpec: load('MOSS Anime Specification.txt'),
        mossAnimeThinking: load('MOSS Anime-COT.txt'),
      };
      const ctx = {chat:[{name:'Kai',mes:story}],name1:'Player',name2:'Kai',chatMetadata:{}} as unknown as STContext;
      const request = await buildAutoTagMessages(ctx, 0, settings.autoTag, null, undefined, 'Jo and Kai', '', autoTagProfile());
      const text = request.map(m => m.content).join('\n');
      expect(text.match(/^\d+\. /gm)).toHaveLength(12);
      expect(text).toContain('include it in both relevant boxes');
      if (version === 'G26.4') {
        for (const cue of ['trace both forearms', 'same intersection in both boxes', 'fit the bent pose', 'Keep a two-handed grip']) {
          expect(text.split(cue)).toHaveLength(2);
        }
      }
      expect(text).toContain('CURRENT BAIBAI IMAGE REQUEST');
      expect(text).toContain('every witness whose reaction matters');
      const sample = JSON.parse(text.split('\n').find(line => line.startsWith('{"images":'))!).images[0];
      expect(Object.keys(sample)).toEqual(['position','tag','size','beat','nl','negative']);
      expect(sample.tag).toBe('Mira');
      expect(sample.nl.summary.canvas).toBe('single');
      expect(sample.nl.summary.caption.includes('cel-shaded')).toBe(version === 'G26.1');
    } finally {
      settings.defaultBackend = defaultBackend;
      settings.comfyui = comfyui;
      settings.autoTag.prompts = prompts;
    }
  });

  it('limits G25 casting, beat and named appearance groups to the selected anime specification',async()=>{
    const old=settings.comfyui, backend=settings.defaultBackend, prompts=settings.autoTag.prompts;
    try {
      settings.defaultBackend='comfyui';
      settings.comfyui={...old,workflows:[{...preset,refineNativeScenes:true,fullCastScenes:true}],activeWorkflowId:preset.id};
      settings.autoTag.prompts={...prompts,mossAnimeSpec:'MOSS ANIME | G25\nScene guidance',mossAnimeThinking:'Check the beat.'};
      const ctx={chat:[{name:'Kai',mes:story}],name1:'Player',name2:'Kai',chatMetadata:{}} as unknown as STContext;
      const request=await buildAutoTagMessages(ctx,0,settings.autoTag,null,undefined,'Jo and Kai','',autoTagProfile());
      const text=request.map(m=>m.content).join('\n');
      const sample=JSON.parse(text.split('\n').find(line=>line.startsWith('{"images":'))!).images[0];
      expect(Object.keys(sample)).toEqual(['position','tag','draft','revision','beat','nl','size']);
      expect(text).toContain('every witness whose reaction matters');
      expect(text).toContain('Name [tags]');
      expect(text).not.toMatch(/Include ALL physically present|Use tag for the visible names|85 to 125|flat two-tone/);
      expect(autoTagProfile('rewrite').refineNativeScenes).toBeUndefined();
      settings.comfyui.workflows[0].specDialect='moss';
      expect(autoTagProfile().animeG25).toBeUndefined();
    } finally {settings.comfyui=old;settings.defaultBackend=backend;settings.autoTag.prompts=prompts;}
  });
  it('requests ordered visual drafts and silent review only for opted-in new native scenes',async()=>{
    const ctx={chat:[{name:'Kai',mes:story}], name1:'Player',name2:'Kai',chatMetadata:{}} as unknown as STContext;
    const old=settings.comfyui;
    const backend=settings.defaultBackend;
    try {
      settings.defaultBackend='comfyui';
      settings.comfyui={...old,workflows:[{...preset,refineNativeScenes:true}],activeWorkflowId:preset.id};
      const messages = async (profile=autoTagProfile()) => buildAutoTagMessages(
        ctx,0,settings.autoTag,null,undefined,'Jo and Kai','',profile,
      );
      const request=await messages({...autoTagProfile(),comfyPromptPair:{specification:'Custom style',thinking:'Custom final check'}});
      const text=request.map(m=>m.content).join('\n');
      expect(text).toContain('Custom style');
      expect(text).toContain('Custom final check');
      expect(text).toContain('Silent scene review');
      expect(text).toContain('Before revision');
      expect(text).toContain('Before nl');
      const sample=JSON.parse(text.split('\n').find(line=>line.startsWith('{"images":'))!);
      const image=sample.images[0];
      expect(Object.keys(image).slice(2,5)).toEqual(['draft','revision','nl']);
      expect(image.draft.items[0].bbox).toEqual(image.nl.items[0].bbox);
      expect(image.revision.summary.caption).not.toBe(image.draft.summary.caption);
      expect(encodeLayout(image.nl,layoutFrames(preset).portrait)).toContain('Mira');
      expect(request.filter(m=>m.role==='user')).toHaveLength(1);
      expect(request.at(-1)!.content).not.toContain('tight insert shot');
      expect(request.at(-1)!.content).not.toContain('complete ensemble');
      settings.comfyui.workflows[0].fullCastScenes=true;
      const cast=await messages();
      expect(cast.filter(m=>m.role==='user')).toHaveLength(1);
      const castText=cast.at(-1)!.content;
      expect(castText).toContain('complete ensemble');
      expect(castText).toContain('[-520,-416,550,-196]');
      expect(castText).not.toContain('tight insert shot');
      expect((await messages(autoTagProfile('rewrite'))).at(-1)!.content).not.toContain('complete ensemble');
      settings.comfyui.workflows[0].focusNativeGesture=true;
      const focused=await messages();
      expect(focused.filter(m=>m.role==='user')).toHaveLength(1);
      expect(focused.some(m=>m.content.includes("Follow the body's actual axis"))).toBe(true);
      const task=focused.at(-1)!.content;
      expect(task).not.toContain('complete ensemble');
      expect(task).toContain('For a precise gesture, use a tight insert shot');
      expect(task).toContain('For group interactions keep all essential participants');
      expect(task).toContain('Follow explicit framing and cast requests');
      const rewrite=await messages(autoTagProfile('rewrite'));
      expect(rewrite.map(m=>m.content).join('\n')).not.toMatch(/"draft":|Silent scene review|tight insert shot/);
      settings.comfyui.workflows[0].refineNativeScenes=false;
      expect(await messages()).toEqual(rewrite);
      settings.comfyui.workflows[0].refineNativeScenes=true;
      settings.comfyui.workflows[0].nativeLayout=false;
      expect(autoTagProfile().refineNativeScenes).toBeUndefined();
      settings.defaultBackend='nai';
      expect(autoTagProfile().refineNativeScenes).toBeUndefined();
    } finally { settings.comfyui=old; settings.defaultBackend=backend; }
  });
  it('keeps drafts out of saved prompts and the encoder, and requires a valid final layout',()=>{
    const entry={position:'P1',tag:'Jo, Kai',size:'portrait',
      draft:{...layout,summary:{canvas:'single',caption:'draft-only marker'}},
      revision:{...layout,summary:{canvas:'single',caption:'revision-only marker'}}};
    const parse=(nl?:unknown)=>parseImagePlan(JSON.stringify({images:[{...entry,nl}],changes:[]}),
      segments,1,1,layoutFrames(preset));
    const result=parse(layout);
    expect(result).toEqual(plan(layout));
    expect(()=>parse()).toThrow(/native MOSS/);
    const saved=injectImageTags(story,result.images);
    expect(saved).not.toContain('only marker');
    const [tag]=parseImageTags(saved);
    const content=parseImageTagContent(tag);
    const graph=renderWorkflowTemplate(preset.workflow,{prompt:content.tag,nl:content.nl});
    expect(graph.words.inputs).toEqual({value:'Jo, Kai\n'+JSON.stringify(layout)});
  });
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
      expect(text).toContain('-608 ≤ top < bottom ≤ 608 and -416 ≤ left < right ≤ 416');
      expect(text).toContain('Last night.');
      expect(text).toContain('"nl":{"summary"');
      expect(text).not.toMatch(/leaked legacy prompt|do not emit numeric|coherent natural-language prose in nl/);
    } finally { settings.comfyui=old; settings.defaultBackend=backend; }
  });
  it('recovers a missing image brace after a complete revision without guessing final content',()=>{
    const response=(nl:unknown)=>JSON.stringify({images:[{position:'P1',tag:'Jo, Kai',draft:layout,revision:layout,nl}],changes:[]})
      .replace('}}],"changes"','}],"changes"');
    const compact={summary:layout.summary,items:layout.items};
    const raw=response(compact);
    expect(()=>JSON.parse(raw)).toThrow();
    expect(parseImagePlan(raw,segments,1,1,layoutFrames(preset))).toEqual(plan(layout));
    expect(()=>parseImagePlan(raw,segments,1,1)).toThrow();
    expect(()=>parseImagePlan(response({...compact,bbox_format:'xyxy'}),segments,1,1,layoutFrames(preset))).toThrow();
    expect(()=>parseImagePlan(response({...compact,items:[]}),segments,1,1,layoutFrames(preset))).toThrow();
  });
  it('keeps tag and native JSON once each in preview and combined encoder, leaving NL-only inputs pure',()=>{
    const saved=injectImageTags(story,plan(layout).images);
    const content=parseImageTagContent(parseImageTags(saved)[0]);
    const values={prompt:content.tag,nl:content.nl,negative_prompt:'preserve',appearance:'extra'};
    const json=JSON.stringify(layout);
    const combined=content.tag+'\n'+json;
    expect(previewComfyPrompt(preset,values).positive).toBe(combined);
    const rendered=renderWorkflowTemplate(preset.workflow,values);
    expect(rendered.words.inputs).toEqual({value:combined});
    expect(rendered.join.inputs).toEqual(graph.join.inputs);
    expect(rendered.neg.inputs).toEqual({text:'preserve'});
    const direct = {join:{class_type:'StringConcatenate',inputs:{string_a:'style',string_b:'%nl%',delimiter:','}}};
    expect(renderWorkflowTemplate(JSON.stringify(direct),values).join.inputs).toEqual({string_a:'style',string_b:json,delimiter:','});
    expect(previewComfyPrompt({...preset,workflow:JSON.stringify(direct)},values).positive).toBe(json);
    expect(promptOnlyMessages(content,'Change shirt')[0].content).toContain('native MOSS');
    expect(parsePromptOnlyReply(JSON.stringify({...content,nl:layout}),content).nl).toBe(json);
  });
  it('sends the Moss 1 appearance groups and complete layout to the same encoder and text output',()=>{
    const workflow=JSON.stringify({...graph,
      style:{class_type:'PrimitiveStringMultiline',inputs:{value:'ink drawing'}},
      join:{class_type:'StringConcatenate',inputs:{string_a:['style',0],string_b:['words',0],delimiter:','}},
      words:{class_type:'PrimitiveStringMultiline',inputs:{value:'\n%prompt%\n\n%nl%'}},
      save:{class_type:'SaveText',inputs:{text:['join',0]}},
    });
    const prompt='Jo [brown hair, green eyes] | Kai [silver hair]';
    const nl=JSON.stringify(layout);
    const expected=prompt+'\n\n'+nl;
    const rendered=renderWorkflowTemplate(workflow,{prompt,nl});
    expect(rendered.words.inputs).toEqual({value:expected});
    expect(rendered.join.inputs).toEqual(JSON.parse(workflow).join.inputs);
    expect(rendered.style.inputs).toEqual({value:'ink drawing'});
    expect(rendered.clip.inputs).toEqual({text:['join',0]});
    expect(rendered.clip.inputs).toEqual(rendered.save.inputs);
    expect(previewComfyPrompt({...preset,workflow},{prompt,nl}).positive).toBe(expected);
    expect(renderWorkflowTemplate(workflow,{prompt:'',nl}).words.inputs).toEqual({value:nl});
  });
  it('keeps separate native slots separate',()=>{
    const workflow=JSON.stringify({join:{class_type:'StringConcatenate',inputs:{string_a:'%prompt%',string_b:'%nl%',delimiter:'\n\n'}}});
    const prompt='Jo [brown hair] | Kai [grey eyes]',nl=JSON.stringify(layout);
    expect(renderWorkflowTemplate(workflow,{prompt,nl}).join.inputs).toEqual({string_a:prompt,string_b:nl,delimiter:'\n\n'});
  });
  it('repairs overlapping overflow and reversed endpoints at indices 0, 1 and 3 before ComfyUI',()=>{
    const nl={...layout,items:[
      {...layout.items[0],bbox:[-695,-500,502,-18]},
      {...layout.items[1],bbox:[502,469,-470,20]},
      layout.items[2],
      {label:'object',caption:'Bowl.',bbox:[490,-125,680,40]},
    ]};
    const result=plan(nl);
    const saved=injectImageTags(story,result.images);
    const content=parseImageTagContent(parseImageTags(saved)[0]);
    const rendered=renderWorkflowTemplate(preset.workflow,{prompt:content.tag,nl:content.nl});
    const fixed=JSON.parse((rendered.words.inputs as {value:string}).value.split('\n').at(-1)!);
    expect(fixed.items).toEqual([
      {...layout.items[0],bbox:[-608,-416,502,-18]}, layout.items[1], layout.items[2],
      {...nl.items[3],bbox:[490,-125,608,40]},
    ]);
    expect(nl.items[0].bbox[0]).toBe(-695);
  });
  it('recovers collapsed or completely offscreen boxes by name, preserving final captions and order',()=>{
    const nl={...layout,items:[
      {...layout.items[1],caption:'Kai looks up.',bbox:[100,540,500,620]},
      {...layout.items[0],caption:'Jo waves.',bbox:[-90,0,190,0]},
    ]};
    const revision={...layout,items:[{...layout.items[1],bbox:[-400,30,530,370]}]};
    const entry={position:'P1',tag:'Jo, Kai',size:'portrait',draft:layout,revision,nl};
    const parsed=parseImagePlan(JSON.stringify({images:[entry]}),segments,1,1,layoutFrames(preset));
    expect(JSON.parse(parsed.images[0].nl).items).toEqual([
      {...nl.items[0],bbox:revision.items[0].bbox},{...nl.items[1],bbox:layout.items[0].bbox},
    ]);
    const other={...entry,draft:revision,nl:{...nl,items:[nl.items[1]]}};
    expect(()=>parseImagePlan(JSON.stringify({images:[other]}),segments,1,1,layoutFrames(preset)))
      .toThrow(/index 0 on 832 × 1216 .*0,190,0/);
  });
  it('scales four-person box examples with the frame and respects the general MOSS style',()=>{
    const smaller=fullCastPrompt({width:416,height:608},'moss');
    expect(smaller).toContain('[-260,-208,275,-98]');
    expect(smaller).not.toContain('cel-shaded');
    expect(fullCastPrompt({width:832,height:1216},'moss-anime')).toContain('cel-shaded');
    expect(fullCastPrompt({width:1216,height:832},'moss-anime')).not.toContain('[-520,-416');
  });
  it('closes a missing final summary brace only when the full native plan still validates',()=>{
    const read=(raw:string)=>parseImagePlan(raw,segments,1,1,layoutFrames(preset));
    const broken=(items:unknown[])=>{
      const nl={...layout,summary:{canvas:'single',caption:'They say "wait".'},items};
      const entry={position:'P1',tag:'Jo, Kai',draft:layout,revision:layout,nl,size:'portrait'};
      return JSON.stringify({images:[entry],changes:[]}).replace(/("nl":.*?)(}),"items":/, '$1,"items":');
    };
    const raw=broken(layout.items);
    expect(()=>JSON.parse(raw)).toThrow();
    const result=JSON.parse(read(raw).images[0].nl);
    expect(result.summary.caption).toBe('They say "wait".');
    expect(result.items).toEqual(layout.items);
    const stray = raw.replace(/("nl":.*?),"items":/, '$1,"},"items":');
    expect(read(stray)).toEqual(read(raw));
    expect(()=>read(broken([]))).toThrow();
    expect(()=>read(raw.slice(0,-2))).toThrow();
  });
  it('accepts a complete unwrapped native image or a plan after a draft, never a bare layout',()=>{
    const entry={position:'P1',tag:'Jo, Kai',size:'portrait',nl:layout};
    const read=(raw:string)=>parseImagePlan(raw,segments,1,1,layoutFrames(preset));
    expect(read(JSON.stringify(entry))).toEqual(plan(layout));
    expect(read(JSON.stringify(layout)+'\n'+JSON.stringify({images:[entry]}))).toEqual(plan(layout));
    expect(()=>read(JSON.stringify(layout))).toThrow(/missing images/);
    expect(()=>read(JSON.stringify({images:[entry]}).slice(0,-1))).toThrow();
  });
  it('rejects prose and unusable boxes without evidence of a valid position',()=>{
    expect(()=>plan('regular prose')).toThrow(/native MOSS/);
    for(const bbox of [[40,0,40,80],[-35,-490,55,-440],[0,1.5,2,3]]) {
      expect(()=>plan({...layout,items:[{...layout.items[0],bbox}]})).toThrow(/bbox/);
    }
    expect(()=>encodeLayout({...layout,items:[{...layout.items[0],bbox:[40,0,10,80]}]})).toThrow(/bbox/);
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

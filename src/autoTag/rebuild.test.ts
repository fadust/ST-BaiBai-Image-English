import { expect, it } from 'vitest';
import { parseImagePlan, sourceName } from './protocol';
import { planChangeOps } from './runner';
import { entriesAtPosition } from './charAnchors';
import { bindSingleScene, deliverSingleScene } from '@/backends/singleLayout';
import { normalize } from '@/state/settings';

const segments = [{id:'P1',sourceLine:0,text:'Jules and Nell arrive.'},{id:'P2',sourceLine:1,text:'Ada and Tess wave.'}];
const changes = ['Jules','Nell','Ada','Tess'].map((name,i)=>({
  name, field:'new', position:'P2', fields:{hair:'short black hair',eyes:'blue eyes',face:'mark '+i,race:'human'}
}));
it('keeps the full cast even on an image-free floor and binds each depicted person once',()=>{
  const plan=parseImagePlan(JSON.stringify({images:[],changes}),segments,0,1);
  const entries=entriesAtPosition([],planChangeOps(plan),0);
  expect(entries.map(e=>e.name)).toEqual(changes.map(c=>c.name));
  const nl={summary:'A greeting',items:changes.slice(0,3).map(({name},i)=>({
    name,label:'character',caption:'waves',bbox:[0,i*300,900,i*300+300]
  }))};
  const [image]=parseImagePlan(JSON.stringify({images:[{position:'P1',nl}]}),segments,1,1,
    {tags:false,nl:false,json:true,bbox:true}).images;
  const bound=bindSingleScene(image.nl,entries,new Set(),false);
  expect(bound.tags).toBe('');
  const delivered=deliverSingleScene(bound.nl,1200,800);
  expect(deliverSingleScene(delivered,1200,800)).toBe(delivered);
  expect(delivered).not.toContain('mark 3');
  JSON.parse(delivered).items.forEach((item:{caption:string},i:number)=>{
    expect(item.caption.match(/mark \d/g)).toEqual(['mark '+i]);
    expect(item).not.toHaveProperty('name');
  });
  expect(planChangeOps(parseImagePlan('{"images":[]}',segments,0,1))).toEqual([]);
});
it('recovers punctuation literally and omits stray tags for prose only',()=>{
  expect(sourceName('a. lee','A. Lee and AX Lee')).toBe('A. Lee');
  const [image]=parseImagePlan(JSON.stringify({images:[{position:'P1',tag:'extra',nl:'Greeting'}]}),
    segments,1,1,{tags:false,nl:true,json:false,bbox:false}).images;
  expect(image.tag).toBe('');
  expect(image.nl).toBe('Greeting');
});
it('retains the English backup and mode after a JSON round trip',()=>{
  const saved={comfyui:{promptSets:[],workflows:[{id:'test',specDialect:'moss-anime',nativeLayout:true}]},
    autoTag:{prompts:{mossAnimeSpec:'G26.5E legacy',mossAnimeThinking:'pair'}}};
  const next=normalize(JSON.parse(JSON.stringify(normalize(saved))));
  expect(next.englishArchive).toMatchObject(saved);
  expect(next.comfyui.workflows[0].promptSetId).toBe('builtin_moss');
});

it('assembles the registration contract for a structured workflow without archived overrides',async()=>{
  const { settings, activeComfyPreset }=await import('@/state/settings');
  const { buildAutoTagMessages }=await import('./prompt');
  const ctx={chat:[{name:'Narrator',is_user:false,is_system:false,mes:segments.map(s=>s.text).join('\n')}],
    chatMetadata:{},name1:'User',name2:'Narrator',getCurrentChatId:()=> 'fixture'} as unknown as import('@/st/context').STContext;
  const prior=settings.defaultBackend;
  settings.defaultBackend='comfyui';
  const preset=activeComfyPreset(),original={...preset};
  try {
    preset.kind='illustration';
    preset.promptSetId='builtin_moss';
    preset.formatsByMode={illustration:{tags:false,nl:false,json:true,bbox:true}};
    const prompt=(await buildAutoTagMessages(ctx,0,settings.autoTag,null)).map(m=>m.content).join('\n');
    for(const phrase of ['field:"new"','Even when images is empty','Omit tag','normalized bbox','N person','[locked]']) expect(prompt.includes(phrase),phrase).toBe(true);
    expect(prompt).not.toContain('G26.5E');
  } finally {Object.assign(preset,original);settings.defaultBackend=prior}
});

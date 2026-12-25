import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestFloorTags } from './runner';
import { settings, activeComfyPreset } from '@/state/settings';
import { deriveCharTags, readCharTagFloorDelta } from '@/state/charTags';

const { send, save } = vi.hoisted(() => ({send:vi.fn(),save:vi.fn()}));
vi.mock('@/api/client', async original => ({
  ...await original<typeof import('@/api/client')>(),
  requestViaMainApi:send, requestViaPreset:send,
  requestCompletion: (channel: unknown,...args:unknown[]) => send(...args),
}));
vi.mock('@/st/messageEdit', () => ({applyMessageText:save}));

const profile = (name:string) => ({name,field:'new',position:'P1',fields:{hair:'brown bob',eyes:'green eyes'}});
const scene = {
  position:'P1',tag:'3 person, ballroom',nl:{summary:'First scene',items:[
    ...['Ada','Ben','Clara'].map(name=>({name,label:'character',caption:'waves',bbox:[20,100,900,500]})),
    {label:'character',caption:'a passerby',bbox:[10,10,200,100]}
  ]},
};
const response = (changes:unknown[]) => ({images:[scene],changes});
let message = {name:'Narrator',is_user:false,is_system:false,mes:'Ada, Ben and Clara wave.',extra:{}};
let replies:unknown[];
beforeEach(()=>{
  message = {...message,mes:'Ada, Ben and Clara wave.',extra:{}};
  const context = {chat:[message],chatMetadata:{},name1:'Ben',name2:'Narrator',getCurrentChatId:()=> 'case'};
  vi.stubGlobal('window',{SillyTavern:{getContext:()=>context}});
  vi.stubGlobal('toastr',{error:vi.fn(),success:vi.fn(),warning:vi.fn(),info:vi.fn()});
  settings.enabled=true;
  settings.defaultBackend='comfyui';
  Object.assign(settings.autoTag,{minImages:1,maxImages:1,retryCount:1,autoGenerate:false});
  Object.assign(activeComfyPreset(),{kind:'illustration',promptSetId:'builtin_moss',
    formatsByMode:{illustration:{tags:true,nl:false,json:true,bbox:true}}});
  send.mockImplementation(async (_,opts)=>{
    const raw=JSON.stringify(replies.shift());
    opts.validate(raw);
    return raw;
  });
  save.mockImplementation(async (_,build,_chat,_swipe,_msg,update)=>{
    message.mes=build(message.mes);
    message.extra={[update.key]:update.value};
    return 'saved';
  });
});
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()});

it.each([false,true])('repairs only the missing registration before writing the first scene (malformed %s)',async malformed=>{
  const bad={...profile('Ada'),fields:{hair:'brown bob'}};
  replies=[response([profile('Ben'),profile('Clara'),...(malformed?[bad]:[])]),
    {images:[],changes:[profile('Ada'),profile('Unexpected')]}];
  await requestFloorTags(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].at(-1).content).toContain('["Ada"]');
  expect(save).toHaveBeenCalledTimes(1);
  expect(readCharTagFloorDelta(message)?.ops.map(op=>op.name)).toEqual(['Ben','Clara','Ada']);
  expect(deriveCharTags([],JSON.parse(JSON.stringify([message])))).toHaveLength(3);
  expect(message.mes).toContain('First scene');
  expect(message.mes.match(/brown bob/g)).toHaveLength(3);
});
it('uses one request for a complete cast',async()=>{
  replies=[response(['Ben','Clara','Ada'].map(profile))];
  await requestFloorTags(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
});
it.each([0,1])('respects retry budget %i and never saves an incomplete scene',async retryCount=>{
  settings.autoTag.retryCount=retryCount;
  replies=[response([profile('Ben'),profile('Clara')]),{images:[],changes:[]}];
  await requestFloorTags(0);
  expect(send).toHaveBeenCalledTimes(1+retryCount);
  expect(save).not.toHaveBeenCalled();
  expect(toastr.error).toHaveBeenCalledWith(expect.stringContaining('Ada'),expect.anything());
});

it('saves O6 groups in hybrid mode and leaves the Auto landscape choice intact',async()=>{
  const preset=activeComfyPreset();
  preset.orientationLock='auto';
  preset.formatsByMode!.illustration!.hybrid=true;
  replies=[{images:[{...scene,tag:'4 person, 32yo_woman, 1man, 1woman, person, medium shot, ballroom',size:'landscape'}],
    changes:['Ada','Ben','Clara'].map(profile)}];
  await requestFloorTags(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(message.mes).toContain('4 person, 32yo_woman, 1man, 1woman, person, 32yo_woman, brown bob, green eyes, 1man, brown bob, green eyes, 1woman, brown bob, green eyes, person, medium shot, ballroom');
  expect(message.mes).toContain('<size>landscape</size>');
  expect(message.mes).not.toContain('Ada [');
});

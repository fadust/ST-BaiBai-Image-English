import { bakeAppearance, singleAppearance, toAbsCentralized, parseBBox, type ComicBBox } from './mossLayout';
import type { CharTagEntry } from '@/state/charTags';
import { FORBIDDEN_SUBTAG } from '@/st/imageTagRegex';

type Item = { label:'character'|'object'; name?:string; caption:string; bbox?:ComicBBox };
interface Scene { summary:{ canvas:'single'; caption:string }; items:Item[]; bbox_coord_space?:string; bbox_format?:'yxyx' }

function text(s:unknown):string {
  if (typeof s !== 'string' || !s.trim() || FORBIDDEN_SUBTAG.test(s)) throw Error('Invalid or empty scene caption');
  return s.trim();
}

// Store planner boxes independently of output resolution. Legacy payloads are handled only at delivery.
export function parseSingleScene(value:unknown, boxes:boolean, resolve:(name:string)=>string):string {
  const data = typeof value === 'string' ? JSON.parse(value) : value;
  if (!data || !Array.isArray(data.items)) throw Error('Expected a single scene with an items array.');
  if (boxes && data.bbox_coord_space && data.bbox_coord_space !== 'normalized') throw Error('Expected normalized yxyx coordinates');
  const summary:Scene['summary'] = {canvas:'single',caption:text(data.summary?.caption ?? data.summary)};
  const items:Item[] = data.items.map((item:Item,i:number) => {
    if (!item || !['character','object'].includes(item.label)) throw Error('Expected a character or object.');
    return {label:item.label, ...(item.label==='character' && item.name ? {name:resolve(text(item.name))}:{}),
      caption:text(item.caption), ...(boxes ? {bbox:parseBBox(item.bbox,'item '+i)}:{})};
  });
  return JSON.stringify({summary,items,...(boxes?{bbox_coord_space:'normalized',bbox_format:'yxyx'}:{})});
}

export function bindSingleScene(raw:string, entries:CharTagEntry[], missing:Set<string>, hybrid:boolean) {
  const scene:Scene = JSON.parse(raw);
  const looks = new Map<string,string>();
  for(const item of scene.items){
    if(!item.name || item.label!=='character') continue;
    const entry = entries.find(e=>e.name===item.name);
    if(!entry){missing.add(item.name);continue}
    const look=singleAppearance(entry);
    item.caption=bakeAppearance(item.caption,look);
    if(hybrid) looks.set(item.name,singleAppearance({...entry,visualStyle:''}));
  }
  return {nl:JSON.stringify(scene), tags:[...looks].map(([name,look])=>name+' ['+look+']').join(' | ')};
}

export function deliverSingleScene(raw:string, width:number, height:number):string {
  if(!raw.trimStart().startsWith('{')) return raw;
  const scene:Scene=JSON.parse(raw);
  if(!Array.isArray(scene.items) || scene.bbox_coord_space==='abs_centralized') return raw;
  const convert=scene.bbox_coord_space==='normalized';
  if(convert && !(width>0 && height>0)) throw Error('Set image dimensions for spatial output.');
  for(const item of scene.items){
    delete item.name;
    if(convert) item.bbox=toAbsCentralized(parseBBox(item.bbox,'scene item'),width,height);
  }
  if(convert) scene.bbox_coord_space='abs_centralized';
  return JSON.stringify(scene);
}

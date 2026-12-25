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

// Old hybrid plans copied the same prose into Name [appearance] and the caption.
// Strip only that exact prefix before binding the current, position-specific sheet.
function sceneDetail(caption:string, entry:CharTagEntry, oldLook?:string) {
  let detail = caption.replace(/\\+(?=,|$)/g, '');
  for (const prefix of [oldLook, singleAppearance(entry)]) {
    const clean = prefix?.replace(/\\+(?=,|$)/g, '');
    if (clean && (detail.startsWith(clean + ', ') || detail.startsWith(clean + '. '))) detail = detail.slice(clean.length + 2);
  }
  // Rewrites sometimes echo the previous sheet before the action. Only remove
  // standalone appearance clauses. Keep temporary lenses, wigs and other actors.
  const parts = detail.split(/,\s*/);
  const fixed = entry.fields;
  const color = '(?:(?:dark|light|deep|bright|pale) )?(?:red|orange|brown|blond[e]?|black|blue|green|gr[ae]y|hazel|amber|white|silver|violet|golden|chestnut|auburn|dark|light)';
  const trait = new RegExp('^'+color+' (hair|eyes)$','i');
  const visible = parts.filter(part => {
    const phrase = part.replace(/^(?:(?:a |an )?(?:man|woman|girl|boy|person) )?with /i,'');
    if (fixed.face && /^[\w-]+ features$/i.test(phrase)) return false;
    return !phrase.split(/ and /i).every(t => {
      const field = trait.exec(t)?.[1].toLowerCase();
      return field === 'hair' ? fixed.hair : field === 'eyes' && fixed.eyes;
    });
  }).join(', ');
  return visible.replace(/ and (?:his|her|their) gaze looking at another\b/gi,'').trim();
}

const castLabel = /^(?:\d+yo_|1)?(?:woman|man|girl|boy|person|male|female)$/i;
const tokens = (s:string) => s.split(/[,|]/).map(v=>v.trim()).filter(Boolean);

// Keep concise wearable, prop and action phrases with their owner. Full prose
// stays in the item's caption, including anything too ambiguous for tag syntax.
function sceneTraits(detail:string) {
  const phrases:string[] = [];
  for (const clause of detail.split(/[.,;]\s*|\s+and\s+/)) {
    const start = clause.trim().replace(/^and /i,'').match(/\b(?:wearing|dressed in|in (?:a|an)|holding|carrying|gripping|grips|looks at|looking at|smirks?|smiling|standing|sitting|kneeling|leaning|reaching|walking|running|facing)\b.+|^.{1,50}\b(?:trousers|skirt|shoes|boots|shirt|jacket|vest|dress|lipstick|gloves|hat|coat|jeans|suit|pants|glasses|scarf)$/i);
    if (start) phrases.push(...start[0].replace(/^(?:wearing |dressed in |in )?(?:an? |the )?/i,'')
      .replace(/^grips /i,'gripping ').replace(/^looks at /i,'looking at ').split(/ (?:through|with a |while )/i)[0].split(/ (?:over an? |with )/i));
    const expression = clause.match(/\b(?:smirk|smile|frown|[\w-]+ expression)\b/i);
    if (expression) phrases.push(expression[0]);
  }
  return phrases;
}

type Subject = { entry?:CharTagEntry; detail:string };

function groupedTags(shared:string, people:Subject[]) {
  const rest = tokens(shared);
  const count = /^\d+\s*(?:persons?|people)$/i.test(rest[0]) ? rest.shift() : undefined;
  const labels = people.map(({entry}) => {
    if (castLabel.test(rest[0])) return rest.shift()!;
    return entry && tokens(entry.fields.sex)[0] || 'person';
  });
  // A planner may already have supplied groups. Merge its per-person tags
  // in declaration order instead of appending duplicate groups to the setting.
  const groups = people.map(({entry,detail},i)=>{
    if (!entry) return [labels[i], ...sceneTraits(detail)];
    const {sex,skin,outfit,...traits} = entry.fields;
    const fixed = [...tokens(sex).filter(t=>!castLabel.test(t)), ...Object.values(traits).flatMap(tokens)];
    const dynamic = sceneTraits(detail);
    if (!/\b(?:wearing|dressed in|in (?:a|an) [^,.]* (?:dress|coat|shirt|suit))\b/i.test(detail)) fixed.push(...tokens(outfit));
    if (!fixed.length && entry.raw) fixed.push(...tokens(entry.raw));
    const supplied:string[] = [];
    if (rest[0] === labels[i]) {
      rest.shift();
      while (rest.length && !castLabel.test(rest[0]) && !/\b(?:shot|close-up|full body|upper body)\b/i.test(rest[0])) supplied.push(rest.shift()!);
    }
    return [labels[i], ...new Set([...fixed,...dynamic,...supplied])];
  });
  const owned = groups.flat().map(t=>t.toLowerCase());
  const interactions:string[] = [], framing:string[] = [], setting:string[] = [];
  for (const tag of rest) {
    const lower = tag.toLowerCase();
    if (owned.includes(lower) || owned.includes('holding a '+lower)) continue;
    // Resolve a generic contact only when a single owner's action identifies
    // the same gesture, body part and another member of this cast.
    const contact = lower.match(/^(?:man|woman|girl|boy) (\w+ing) (?:man|woman|girl|boy)'s (.+)$/);
    if (contact) {
      const matches:string[] = [];
      for (const [i, {entry}] of people.entries()) {
        if (!entry) continue;
        for (const {entry:target} of people) {
          if (!target || entry === target) continue;
          const gesture = contact[1]+' '+target.name+"'s "+contact[2];
          if (groups[i].some(t=>t.toLowerCase()===gesture.toLowerCase())) matches.push(entry.name+' '+gesture);
        }
      }
      if (matches.length===1) { interactions.push(matches[0]); continue; }
    }
    if (/\b(?:man|woman|girl|boy|couple|together|each other)\b/i.test(tag)) interactions.push(tag);
    else if (/\b(?:shot|close-up|full body|upper body)\b/i.test(tag)) framing.push(tag);
    else setting.push(tag);
  }
  return [count ?? (people.length>1 ? people.length+' person' : ''), ...(people.length>1 ? labels : []),
    ...groups.flat(), ...interactions, ...framing, ...setting].filter(Boolean).join(', ');
}

export function bindSingleScene(raw:string, entries:CharTagEntry[], missing:Set<string>, hybrid:boolean, tag='') {
  const scene:Scene = JSON.parse(raw);
  const people:Subject[] = [];
  const legacy = new Map<string,string>();
  if (hybrid) for (const entry of entries) {
    const marker = entry.name+' [';
    const start = tag.indexOf(marker);
    const end = tag.indexOf(']',start+marker.length);
    if (start<0 || end<0) continue;
    legacy.set(entry.name,tag.slice(start+marker.length,end));
    tag = tag.slice(0,start)+tag.slice(end+1);
  }
  for(const item of scene.items){
    if (item.label !== 'character') continue;
    const entry = entries.find(e=>e.name===item.name);
    if (!entry) {
      if (item.name) missing.add(item.name);
      if (hybrid) people.push({detail:item.caption});
      continue;
    }
    const detail = sceneDetail(item.caption,entry,legacy.get(entry.name));
    const look = singleAppearance(entry).replace(/^a girl with (?=.*\b(?:mature female|adult woman)\b)/i,'a woman with ')
      .replace(/^a boy with (?=.*\b(?:mature male|adult man)\b)/i,'a man with ');
    if (look && detail.startsWith(entry.name+' ')) item.caption = look+'. '+detail;
    else if (detail) item.caption = bakeAppearance(detail,look);
    else if (look) item.caption = look;
    if(hybrid) people.push({entry,detail});
  }
  return {nl:JSON.stringify(scene),tags:people.length ? groupedTags(tag,people) : tag};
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

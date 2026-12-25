import { expect, it } from 'vitest';
import { parseCharPaste } from '@/charCopy/format';
import { normalizeCharTagStore } from '@/state/charTags';
import { bindSingleScene } from './singleLayout';

const fields = {sex:'1girl\\',face:'mature female\\',eyes:'gray eyes\\',hair:'black bob\\',fandom:'None\\'};
const entries = normalizeCharTagStore({ entries:[
  {name:'Nia',fields:{sex:'1woman',hair:'red braid',eyes:'green eyes'}},
  {name:'Lee',fields:{sex:'1man',hair:'brown hair',eyes:'hazel eyes'}},
  {name:'Zoe',fields,visualStyle:'ink washes'},
] });
const item = (name:string, caption:string) => ({label:'character',name,caption});
const raw = JSON.stringify({summary:{caption:'Meeting'},items:[
  item('Nia',"Nia grips Lee's arm."), item('Lee','Lee looks at Zoe.'),
  item('Zoe','a woman with sharp features, dark hair, brown eyes, with dark hair and brown eyes, holding a glass.'),
]});
it('removes Markdown breaks on paste and load and keeps escaped parentheses',()=>{
  const parsed=parseCharPaste('[Gender] 1girl\\\n[Hair] black bob\\\n[Eyes] green eyes\\\n[Face] None\\\n[Fan-work identity tag] Mira \\(Rain\\)\\');
  expect(parsed.values).toMatchObject({sex:'1girl',hair:'black bob',eyes:'green eyes',face:'',fandom:'Mira \\(Rain\\)'});
  expect(entries[2].fields).toMatchObject({sex:'1girl',hair:'black bob',eyes:'gray eyes',fandom:''});
});
it('keeps the age declaration and assigns props, gaze and contact to the right groups',()=>{
  const {tags,nl}=bindSingleScene(raw,entries,new Set(),true,'3 person, 39yo_woman, 1man, 1woman, medium shot, indoors, glass, woman gripping man\'s arm');
  expect(tags).toBe("3 person, 39yo_woman, 1man, 1woman, 39yo_woman, red braid, green eyes, gripping Lee's arm, 1man, brown hair, hazel eyes, looking at Zoe, 1woman, mature female, black bob, gray eyes, holding a glass, Nia gripping Lee's arm, medium shot, indoors");
  expect(nl).not.toMatch(/brown eyes|dark hair|a girl|1girl|\\,/);
  expect(nl).toContain('ink washes');
  expect(nl).toContain('holding a glass');
});
it('keeps shared tags untouched without separate groups and keeps temporary changes and other people',()=>{
  const caption = "Zoe wears a blonde wig and watches Lee's brown eyes.";
  const {tags,nl}=bindSingleScene(JSON.stringify({items:[item('Zoe',caption)]}),entries,new Set(),false,'one person, daylight');
  expect(tags).toBe('one person, daylight');
  expect(nl).toContain(caption);
});

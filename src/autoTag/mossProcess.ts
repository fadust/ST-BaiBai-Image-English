import type { LayoutFrames } from '../backends/mossLayout';
import type { Orientation } from '../backends/size';

// Only the paired scene-to-image files opt in. Keep custom and older prompt pairs intact.
export function sceneProcess(spec: string, checklist: string, core = '', frames?: LayoutFrames, lock: Orientation | null = null): string | undefined {
  if (!/^MOSS ANIME \| G26\s+BAIBAI IMAGE SCENE TO IMAGE\b/.test(spec.trimStart()) ||
      !/^MOSS ANIME \| G26 (?:FINAL CHECK|SCENE PROCESS)\s/.test(checklist.trimStart())) return;
  const parts = (s: string) => s.trim().replace(/\r\n/g, '\n').split(/\n+(?=\d+\. )/);
  const instructions = parts(spec), checks = parts(checklist);
  if (instructions.length !== 13 || checks.length !== 13) return;
  const result = [instructions[0], checks[0].split('\n').slice(1).join('\n').trim()];
  if (core) result.push('Core visual guidance for the following steps. Keep the images and changes response format.\n'+core);
  for (let n=1; n<=12; n++) {
    if (![instructions[n], checks[n]].every(block=>block.startsWith(n+'. '))) return;
    const rule = checks[n].split('\n').slice(1).join('\n').trim();
    if (!rule) return;
    const limits = n===9 && frames ? frameRanges(frames,lock)+'\n' : '';
    result.push(instructions[n]+'\n'+limits+rule);
  }
  return result.join('\n\n');
}

function frameRanges(frames: LayoutFrames, lock: Orientation | null): string {
  const sizes: Orientation[] = lock ? [lock] : ['portrait','landscape'];
  return sizes.map(size=>{
    const {width,height}=frames[size];
    const x=Math.floor(width/2), y=Math.floor(height/2);
    return `${size} only — top and bottom Y from ${-y} to ${y}, left and right X from ${-x} to ${x}.`;
  }).join('\n');
}

// The saved Core Prompt can contain the old standalone output contract.
// Remove only its known first paragraph. The rest is still user guidance.
export function sceneCore(core: string): string {
  const header = 'MOSS-IMAGE | NATIVE LAYOUT\nConvert the supplied scene into one finished MOSS-Image layout. Return a single JSON object whose root contains summary, items, bbox_coord_space and bbox_format. The object itself is the entire image prompt. Begin with { and end with }. No wrappers, stringified JSON, prose outside the object, internal notes or Markdown.';
  const clean = core.replace(/\r\n/g,'\n');
  return clean.startsWith(header) ? clean.slice(header.length).trim() : core;
}

export function sceneLimits(frames: LayoutFrames, lock: Orientation | null, min: number, max: number,
                            negative: boolean, example: string): string {
  const sizes: Orientation[] = lock ? [lock] : ['portrait','landscape'];
  return [
    'CURRENT BAIBAI IMAGE REQUEST',
    min === max ? `Return exactly ${min} ${min===1?'image':'images'}.` : `Return ${min} to ${max} images.`,
    'Use only the P IDs marked in the permitted Target Text. Follow the selected passage or rewrite slot when supplied.',
    lock ? 'Locked size = '+lock : 'Choose one supplied size per image.',
    ...sizes.map(size=>{
      const {width,height}=frames[size];
      const x=Math.floor(width/2), y=Math.floor(height/2);
      return `${size} uses %width% = ${width}, %height% = ${height}. Full canvas [${-y},${-x},${y},${x}].`;
    }),
    negative ? 'Enable %negative_prompt%. Default negative to "".' : 'Omit the negative field.',
    ...(max ? ['Example of the JSON shape for one image. Use the actual count, people, positions, coordinates and events from the request.',example] : []),
  ].join('\n');
}

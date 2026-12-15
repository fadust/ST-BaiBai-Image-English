import { parseSize, type ImageSize, type Orientation, type SizePair } from './size';

export type LayoutFrames = Record<Orientation, ImageSize> & { fixed?: Orientation };
type FrameSource = SizePair & { mode: string; workflow: string };

// Fixed latent pixels win over the preset's orientation labels. Follow the
// sampler link so unrelated preview/utility latents cannot change the frame.
export function fixedLatentSize(source: FrameSource): ImageSize | undefined {
  if (source.mode !== 'custom' || !source.workflow) return;
  try {
    const graph = JSON.parse(source.workflow);
    for (const node of Object.values<{inputs?: {latent_image?: unknown}}>(graph)) {
      const link = node?.inputs?.latent_image;
      if (!Array.isArray(link)) continue;
      const latent = graph[link[0]];
      if (!/^Empty.*LatentImage$/.test(latent?.class_type)) continue;
      const {width, height} = latent.inputs;
      if (Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0) {
        return {width, height};
      }
    }
  } catch {
    // The workflow validator reports invalid templates before submission.
  }
}

export function layoutFrames(source: FrameSource): LayoutFrames {
  const fixed = fixedLatentSize(source);
  const portrait = fixed ?? parseSize(source.portraitSize);
  const landscape = fixed ?? parseSize(source.landscapeSize);
  if (!portrait || !landscape) throw new Error('MOSS layout needs valid canvas dimensions.');
  return { portrait, landscape, fixed: fixed && (fixed.width > fixed.height ? 'landscape' : 'portrait') };
}

export function isLayoutText(value?: string): boolean {
  return !!value && value.trimStart().startsWith('{') && /"bbox_coord_space"\s*:/.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function caption(value: unknown): boolean {
  return typeof value === 'string' && !!value.trim();
}

// Only the planner knows the canvas. Intersect the visible rectangle with it.
// Don't turn an entirely offscreen or collapsed subject into a sliver at the edge.
function visibleBox(box: unknown, frame?: ImageSize): number[] | undefined {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isSafeInteger)) return;
  let [top,left,bottom,right] = box;
  if (frame) {
    const x = Math.floor(frame.width / 2);
    const y = Math.floor(frame.height / 2);
    [top,bottom] = [Math.max(-y, Math.min(top,bottom)), Math.min(y, Math.max(top,bottom))];
    [left,right] = [Math.max(-x, Math.min(left,right)), Math.min(x, Math.max(left,right))];
  }
  if (top < bottom && left < right) return [top,left,bottom,right];
}

// A revision may reorder the cast. Reuse only geometry, never a draft caption,
// and never choose a character by array index.
function priorBox(item: Record<string, unknown>, items: unknown[], prior: unknown, frame: ImageSize) {
  if (!record(prior) || !Array.isArray(prior.items) ||
      (prior.bbox_format && prior.bbox_format !== 'yxyx') ||
      (prior.bbox_coord_space && prior.bbox_coord_space !== 'abs_centralized')) return;
  const name = (value: unknown) => typeof value === 'string' ? value.trim().match(/^[\p{L}\p{N}'’-]+/u)?.[0] : undefined;
  const key = name(item.caption);
  const matches = (other: unknown) => {
    if (!record(other) || other.label !== item.label) return false;
    if (item.label === 'text') return other.text === item.text;
    if (item.label === 'object') return true; // Only a single shared object in both versions.
    return !!key && !/^(?:the|a|an)$/i.test(key) && name(other.caption) === key;
  };
  const candidates = prior.items.filter(matches);
  if (candidates.length === 1 && items.filter(matches).length === 1) return visibleBox(candidates[0].bbox,frame);
}

/** Preserve the final layout. Try local geometry recovery before a planner retry. */
export function encodeLayout(input: unknown, frame?: ImageSize, priorLayouts: unknown[] = []): string {
  const data: unknown = typeof input === 'string' && input.trimStart().startsWith('{') ? JSON.parse(input) : input;
  if (!record(data) || !record(data.summary) || data.summary.canvas !== 'single' ||
      !caption(data.summary.caption) || !Array.isArray(data.items) || !data.items.length ||
      data.bbox_coord_space !== 'abs_centralized' || data.bbox_format !== 'yxyx') {
    throw new Error('Expected a native MOSS layout with summary, items and centered yxyx boxes.');
  }
  const sourceItems = data.items;
  const items = sourceItems.map((item: unknown, i: number) => {
    if (!record(item) || typeof item.label !== 'string' || !['object','character','text'].includes(item.label) ||
        !caption(item.caption) || (item.label === 'text' && !caption(item.text))) {
      throw new Error('Invalid MOSS item at index ' + i);
    }
    let bbox = visibleBox(item.bbox,frame);
    if (!bbox && frame) {
      for (const prior of priorLayouts) {
        bbox = priorBox(item,sourceItems,prior,frame);
        if (bbox) break;
      }
    }
    if (!bbox) {
      const raw = Array.isArray(item.bbox) && item.bbox.length === 4 && item.bbox.every(Number.isFinite)
        ? JSON.stringify(item.bbox) : 'missing or malformed';
      const canvas = frame ? ' on ' + frame.width + ' × ' + frame.height : '';
      throw new Error('Unusable MOSS bbox for ' + item.label + ' at index ' + i + canvas + ' ' + raw);
    }
    const {label, caption: description, tags, palette} = item;
    return { label, caption: description, bbox, tags, palette, text: label === 'text' ? item.text : undefined };
  });
  const {canvas, caption: scene, meta, palette} = data.summary;
  return JSON.stringify({
    summary: {canvas, caption: scene, meta, palette}, items, bbox_coord_space: data.bbox_coord_space, bbox_format: data.bbox_format,
  });
}

export function layoutRules(frames: LayoutFrames, lock: Orientation | null, appearanceTags = false): string {
  const sizes = (['portrait','landscape'] as const).filter(size => !lock || size === lock).map(size => {
    const {width:w,height:h} = frames[size];
    const y = Math.floor(h/2), x = Math.floor(w/2);
    return size + ' = ' + w + ' × ' + h + ' pixels, full frame [' + [-y,-x,y,x].join(',') +
      ']. For every version use ' + (-y) + ' ≤ top < bottom ≤ ' + y + ' and ' + (-x) + ' ≤ left < right ≤ ' + x;
  });
  return [
    'The layout instructions govern the object INSIDE each image.nl. Keep the outer images and changes arrays.',
    'Use actual dimensions over any example. ' + sizes.join('. '),
    'Each nl is a JSON object, never quoted prose. summary.canvas is "single". summary.caption connects the count, synchronized action, viewpoint, setting, light and style.',
    'Give each visible person one character item. Begin its caption with the name, placement and all visible sheet traits. Bind appearance, outfit, expression, gaze, action and held objects to the correct person.',
    'Give each significant shared prop one object item. Describe each person’s contact with that same object. Use relative scale, occlusion and depth. Do not add people from examples or offscreen references.',
    'Each item requires label, caption and bbox. Use integer [top,left,bottom,right] pixels from center, down and right positive. Stay within the stated frame with positive area. Allow intentional overlap.',
    'Check every box against its caption. For a subject on the viewer’s left, the average of coordinates 2 and 4 must be negative. On the right it must be positive. Keep objects next to the people using them. Check the vertical axis separately. Preserve exact visible conditions such as stains and damage.',
    'Set bbox_coord_space to "abs_centralized" and bbox_format to "yxyx". Optional style meta, local tags and hex palettes may refine the image.',
    appearanceTags
      ? 'In tag group each visible name with its saved appearance tags as Name [tags] | Name [tags]. Use a name or role alone if no tags exist. Start every character caption with that exact name followed by a comma. Keep the full drawing instructions in nl.'
      : 'Use tag for the visible names or a short subject reference only.',
    'Return one JSON response with images and changes. No commentary.',
  ].join('\n');
}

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

/** Validate before the runner accepts a response, so invalid layouts retry
 * through the existing planner rather than becoming prose-only image jobs. */
export function encodeLayout(input: unknown, frame?: ImageSize): string {
  const data: unknown = typeof input === 'string' && input.trimStart().startsWith('{') ? JSON.parse(input) : input;
  if (!record(data) || !record(data.summary) || data.summary.canvas !== 'single' ||
      !caption(data.summary.caption) || !Array.isArray(data.items) || !data.items.length ||
      data.bbox_coord_space !== 'abs_centralized' || data.bbox_format !== 'yxyx') {
    throw new Error('Expected a native MOSS layout with summary, items and centered yxyx boxes.');
  }
  const items = data.items.map((item: unknown, i: number) => {
    if (!record(item) || typeof item.label !== 'string' || !['object','character','text'].includes(item.label) ||
        !caption(item.caption) || (item.label === 'text' && !caption(item.text))) {
      throw new Error('Invalid MOSS item at index ' + i);
    }
    const box = item.bbox;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isInteger)) {
      throw new Error('MOSS bbox must contain four integers at index ' + i);
    }
    const [top,left,bottom,right] = box;
    if (top >= bottom || left >= right || (frame && (
      top < -frame.height/2 || bottom > frame.height/2 || left < -frame.width/2 || right > frame.width/2
    ))) throw new Error('Empty or out-of-frame MOSS bbox at index ' + i);
    const {label, caption: description, bbox, tags, palette} = item;
    return { label, caption: description, bbox, tags, palette, text: label === 'text' ? item.text : undefined };
  });
  const {canvas, caption: scene, meta, palette} = data.summary;
  return JSON.stringify({
    summary: {canvas, caption: scene, meta, palette}, items, bbox_coord_space: data.bbox_coord_space, bbox_format: data.bbox_format,
  });
}

export function layoutRules(frames: LayoutFrames, lock: Orientation | null): string {
  const sizes = (['portrait','landscape'] as const).filter(size => !lock || size === lock).map(size => {
    const {width:w,height:h} = frames[size];
    return size + ' = ' + w + ' × ' + h + ' pixels, full frame [' + [-h/2,-w/2,h/2,w/2].join(',') + ']';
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
    'Use tag for the visible names or a short subject reference only. Return one JSON response with images and changes. No commentary.',
  ].join('\n');
}

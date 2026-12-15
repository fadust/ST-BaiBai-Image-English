import { requestCompletion, requestViaMainApi, type ChatMsg } from '@/api/client';
import {
  CHAR_TAG_FIELD_LABELS,
  CHAR_TAG_FIELDS,
  applyCharTagOps,
  type CharTagAutoOp,
  type CharTagEntry,
  type CharTagField,
} from '@/state/charTags';
import { getTagGenChannel } from '@/state/settings';
import { containsTagMarkup } from '@/st/imageTagRegex';

/**
 * 角色固定外貌库的「锚定」侧。
 *
 * 生成 tag 前把库文本(全部条目)拼进请求:AI 看得到每个角色当前的字段值,才能判断
 * 需不需要改;画面 tag 里它照抄库中字段值,不使用占位符。
 *
 * 为什么不用 @角色名 占位符(v0.1.2 起撤回):原设计让 AI 只写 @小雪、由插件替换成
 * 完整字段串,本意是杜绝复述漂移。实测有三个结构性问题:
 * - 同一角色被引用多次时逐次展开,一张图里出现三份完整外貌 + 三个 1boy,
 *   模型据此画出多个重叠躯干(正向权重乘三,负面词压不住)。
 * - 规范里「40 个 tag 以内」的预算无法执行:AI 数 @小雪 是 1 个,实际展开成 6 个。
 * - 库脏数据被无条件放大:动作/场景词误入 outfit 字段时,每次展开都带上它。
 * 库文本本就在同一上下文里、字段值明明白白列着,照抄可见文本比凭记忆复述可靠,
 * 原设计高估了漂移风险。故改回「库只作参考,AI 自己写全」。
 *
 * applyCharRefs 系函数保留:模型偶发写出 @名字 时仍会被替换掉,不至于把字面量
 * 送进生图。即从主路径降级为兜底。
 *
 * 建档由主请求在同一次输出里完成(changes 的 field="new"):柏宝书的中文外貌本来就
 * 随角色参考块发给了主请求,它还额外有世界书、角色卡与目标正文佐证,比独立的转换
 * 请求判断得更准。建档与用档同属一次推理,后续 tag 才能围绕刚确立的外貌协调。
 *
 * 主流程顺序:先落 changes(本楼发生的变化当楼生效) → 再兜底替换残留的 @占位符。
 */

/** 有中文外貌的条目标记。只声明「存在」,不输出 zh 正文 —— 见 formatEntryForPrompt。 */
export const ZH_FILLED_MARK = '[中文外貌已填]';

/**
 * 把库条目渲染成给 AI 看的一行(字段式明细 + 占位符提示);锁定条目带 [locked] 标记。
 *
 * zh(中文外貌)**只标记存在性、不输出正文**:规范与思维链都要求「填了中文外貌的角色不要重描,
 * 没填的由你补一次」,而这条判据原先根本没有落到 AI 面前(库文本只渲染 CHAR_TAG_FIELDS);
 * 模型只能瞎猜,猜错的两种结果都坏 —— 猜成「都没填」则没填的人也失去外貌,猜成「都填了」
 * 则填了的人被写两遍(正是 MOSS 规范警告的「两套外貌条件、脸会漂」)。
 *
 * 输出正文同样不行:AI 看见 zh 就会照抄进 tag/nl,插件再拼一遍,等于双写。
 */
export function formatEntryForPrompt(entry: CharTagEntry, locked = false, prose = false): string {
  const parts: string[] = [];
  for (const f of CHAR_TAG_FIELDS) {
    const v = entry.fields[f]?.trim();
    if (v) parts.push(`${CHAR_TAG_FIELD_LABELS[f]}=${v}`);
  }
  if (!parts.length && entry.raw.trim()) parts.push(`tag=${entry.raw.trim()}`);
  if (entry.nl.trim()) parts.push(`nl=${entry.nl.trim()}`);
  if (prose && entry.zh?.trim()) parts.push(`Saved appearance=${entry.zh.trim()}`);
  const marks = [locked ? '[locked]' : '', !prose && (entry.zh ?? '').trim() ? ZH_FILLED_MARK : '']
    .filter(Boolean)
    .join(' ');
  return `- ${entry.name}${marks ? ` ${marks}` : ''}: ${parts.join(', ') || '(no recorded fields)'}`;
}

/**
 * 库文本:发给 AI 的角色库部分。AI 依据它决定 changes,并在 tag/nl 中照抄对应字段;
 * 名单与字段值都由插件生成,AI 只读。锁定名(全局库)带 [locked] 标记并在头部声明不可变。
 */
export function buildLibraryText(entries: CharTagEntry[], lockedNames?: ReadonlySet<string>, prose = false): string {
  if (!entries.length) return '';
  const lines = entries.map(entry => formatEntryForPrompt(entry, lockedNames?.has(entry.name) ?? false, prose));
  const lockedNote = lockedNames?.size
    ? '; entries marked [locked] are global and immutable: never report changes for them, always copy their fields as-is'
    : '';
  // 有 [中文外貌已填] 标记时在头部解释它的含义:标记只表示「插件会另行注入这段外貌」,
  // 不表示 AI 可以少写服装/动作,也不表示该角色的英文字段可以省。
  const zhNote = !prose && entries.some(entry => (entry.zh ?? '').trim())
    ? `
[中文外貌已填] = the plugin will append this character's Chinese appearance into the positive at generation time; you cannot see that text and should not rewrite it. For marked characters write only the name plus shot-specific clothing, action, expression, and gaze — do not redraw features/hair/skin/body. Unmarked characters need one appearance pass from you.`
    : '';
  const instruction = prose ? 'character sheet reference; describe each visible subject once in nl; preserve stored fields' : 'copy fields verbatim into character prompts';
  return `【Character fixed-appearance library】[system-maintained; ${instruction}${lockedNote}]\n${lines.join('\n')}${zhNote}`;
}

/** 旧接口兼容:runner 之外仍有调用方依赖锚定文本形态。 */
export function buildAnchorText(entries: CharTagEntry[], lockedNames?: ReadonlySet<string>): string {
  return buildLibraryText(entries, lockedNames);
}

/* ============ 中文外貌 → 结构化字段 的批量转换 ============ */

const CONVERT_SPEC = `Convert the supplied character appearance descriptions into stable appearance fields. Use lowercase English Danbooru tags, separated by commas; use spaces rather than underscores inside tags.

Fields:
- sex: the stated gender or presentation.
- race: explicitly stated ethnicity or species.
- face: stable face shape or facial features, such as an oval face or high cheekbones.
- hair: hair color, length, and style, such as long black hair.
- eyes: eye color, such as green eyes.
- skin: a stated skin tone; leave blank when unspecified.
- body: overall build and height, such as tall, slender.
- bust: explicitly described bust size, such as small breasts; leave blank when unspecified.
- extra: other distinctive permanent traits, such as pointy ears or horns.

Extract only stable physical traits. Omit clothing, accessories, temporary conditions, expressions, actions, and scenery. Keep stated hair and eye details in their own fields. Do not invent missing details.
Return only one JSON object mapping each original character name to its fields: {"Original name":{"sex":"...","race":"...","face":"...","hair":"...","eyes":"...","skin":"...","body":"...","bust":"...","extra":"..."}}. Preserve names exactly and use empty strings for unspecified fields. Do not add explanations or Markdown fences.`;

/** 字段值清洗:换行压成空格、剥 bbi_image 系子标签字面量(防止污染注入格式)。 */
function sanitizeTagValue(value: unknown): string {
  const text = typeof value === 'string' ? value.trim().replace(/[\r\n]+/g, ' ') : '';
  if (!text) return '';
  if (/<\/?(?:bbi_image|tag|nl|size)\b/i.test(text)) return '';
  return text;
}

/** 从模型回复中解析 {角色名: {字段: tag}}(宽容:带代码块/前后杂质也能解)。 */
export function parseConvertedTags(raw: string): Record<string, Partial<Record<CharTagField, string>>> {
  const cleaned = raw.replace(/<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi, '');
  const candidates: string[] = [cleaned.trim()];
  for (const match of cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    candidates.unshift(match[1].trim());
  }
  for (const candidate of candidates) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start < 0 || end <= start) continue;
    try {
      const value: unknown = JSON.parse(candidate.slice(start, end + 1));
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const out: Record<string, Partial<Record<CharTagField, string>>> = {};
        for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
          const name = key.trim();
          if (!name || !v || typeof v !== 'object' || Array.isArray(v)) continue;
          const fields: Partial<Record<CharTagField, string>> = {};
          for (const f of CHAR_TAG_FIELDS) {
            const tag = sanitizeTagValue((v as Record<string, unknown>)[f]);
            if (tag) fields[f] = tag;
          }
          if (Object.keys(fields).length) out[name] = fields;
        }
        return out;
      }
    } catch {
      // 试下一个候选
    }
  }
  return {};
}

export interface ConvertedChar {
  name: string;
  desc: string;
  fields: Partial<Record<CharTagField, string>>;
}

/**
 * 批量把中文外貌转成结构化字段。一次请求转换所有待办角色。
 * 渠道与自动 tag 主流程同口径:指派渠道优先,未指派跟随主 API。
 * 返回成功转换的条目;整体失败(请求异常)向上抛,调用方 catch 后降级。
 *
 * 只服务角色管理页的「按柏宝书最新外貌生成」按钮 —— 那是用户主动点的一次性动作。
 * 自动 tag 主流程不再调它:建档由主请求在同一次输出里完成(见文件头)。
 */
export async function generateCharTags(
  chars: Array<{ name: string; desc: string }>,
  signal?: AbortSignal,
): Promise<ConvertedChar[]> {
  if (!chars.length) return [];
  const messages: ChatMsg[] = [
    { role: 'system', content: CONVERT_SPEC },
    {
      role: 'user',
      content: chars.map(c => `- ${c.name}: ${c.desc}`).join('\n'),
    },
  ];
  const channel = getTagGenChannel();
  const raw = channel
    ? await requestCompletion(channel, messages, { signal, source: '角色外貌转换' })
    : await requestViaMainApi(messages, { signal, source: '角色外貌转换' });
  const parsed = parseConvertedTags(raw);
  const out: ConvertedChar[] = [];
  for (const c of chars) {
    const fields = parsed[c.name];
    if (fields) out.push({ name: c.name, desc: c.desc, fields });
  }
  return out;
}

/* ============ 主流程入口 ============ */

/**
 * 生成前的库准备:把当前库渲染成请求里的库文本。
 *
 * 纯函数、无请求 —— 建档已交给主请求(见文件头)。保留这层是因为调用方还需要
 * 「库文本 + 库条目」这对组合,且 @占位符替换要以同一份 entries 为基线。
 * 空库返回 text=null,调用方据此不启用 @占位符。
 */
export interface ResolvedCharAnchors {
  text: string | null;
  entries: CharTagEntry[];
}

export function resolveCharAnchors(
  entriesBefore: CharTagEntry[],
  lockedNames?: ReadonlySet<string>,
  prose = false,
): ResolvedCharAnchors {
  const text = buildLibraryText(entriesBefore, lockedNames, prose);
  return { text: text || null, entries: entriesBefore };
}

/* ============ @占位符 替换 ============ */

/** @名 占位符;名字允许中文/字母/数字/点/下划线/间隔号(常见角色名形态)。 */
const REF_PATTERN = /@([\p{L}\p{N}_.·]+)/gu;

function joinEntryTag(entry: CharTagEntry): string {
  // 与 state/charTags.buildEntryTag 同构;重复这一小段以避开循环依赖
  if (entry.raw.trim() && CHAR_TAG_FIELDS.every(f => !(entry.fields[f] ?? '').trim())) {
    return entry.raw.trim();
  }
  return CHAR_TAG_FIELDS.map(f => (entry.fields[f] ?? '').trim())
    .filter(Boolean)
    .join(', ');
}

/** 压缩替换后残留的分隔符垃圾:连续逗号、行首行尾逗号。 */
function tidySeparators(text: string): string {
  let out = text;
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(/,\s*,/g, ',').replace(/\s+,/g, ',').replace(/,\s+/g, ', ');
    if (next === out) break;
    out = next;
  }
  return out.replace(/^[\s,]+/, '').replace(/[\s,]+$/, '').trim();
}

/**
 * AI 输出文本里的 @占位符 处理:库里有的 → 替换成最新 tag 串(nl 模式优先条目的自然语言句);
 * 没有的 → 剥掉(连带尾随分隔符)。返回处理后的文本与未知名字列表(调用方可用于告警)。
 */
export function applyCharRefs(
  text: string,
  entries: CharTagEntry[],
  mode: 'tag' | 'nl' = 'tag',
): { text: string; unknown: string[] } {
  const byName = new Map(entries.map(e => [e.name, e]));
  const unknown: string[] = [];
  const seen = new Set<string>();
  const replaced = text.replace(REF_PATTERN, (_full, name: string) => {
    const entry = byName.get(name);
    if (entry) {
      if (mode === 'nl' && entry.nl.trim()) return entry.nl.trim();
      return joinEntryTag(entry);
    }
    if (!seen.has(name)) {
      seen.add(name);
      unknown.push(name);
    }
    return '';
  });
  return { text: tidySeparators(replaced), unknown };
}

export interface PositionedCharOp {
  op: CharTagAutoOp;
  sourceLine: number;
}

/**
 * 按图片位置解析 @占位符。
 *
 * 建档(new)全楼生效:新角色的固定外貌是本楼**全程成立的事实**,不是「从某处开始」的
 * 变化——同一楼里位置更靠前的图片也可能有这个角色在场。若按位置门控,那些图片的
 * @占位符会查不到条目而被整个剥掉,角色变成没有外貌。
 * 永久变化(set)才按位置门控:染发之前的图片必须用旧档案。
 */
function positionedEntries(
  entries: CharTagEntry[], ops: PositionedCharOp[], sourceLine: number, locked?: ReadonlySet<string>,
) {
  const activeOps = ops.filter(item => item.op.kind === 'new' || item.sourceLine <= sourceLine).map(item => item.op);
  return applyCharTagOps(entries, activeOps, -1, locked);
}

// Native G25 keeps appearance metadata on the extension side. Match by name,
// never by array order, and never copy a whole prose-only Codex note into tag.
export function animeAppearanceTag(
  tag: string, nl: string, entries: CharTagEntry[], ops: PositionedCharOp[], sourceLine: number,
  locked?: ReadonlySet<string>,
): string {
  const key = (s: string) => s.trim().normalize('NFKC').toLowerCase();
  const saved = positionedEntries(entries, ops, sourceLine, locked);
  const groups = tag.split('|').map(s => s.trim()).filter(Boolean);
  const byName = new Map(groups.map(group => [key(group.split('[')[0]), group]));
  const result = new Map<string, string>();
  const layout = JSON.parse(nl) as { items: {label: string; caption: string}[] };
  for (const item of layout.items) {
    if (item.label !== 'character') continue;
    const caption = key(item.caption);
    const matches = (name: string) => !!name && (caption === name || caption.startsWith(name + ',') || caption.startsWith(name + ' '));
    const name = [...byName.keys()].filter(matches).sort((a,b) => b.length - a.length)[0];
    const entry = saved.filter(e => matches(key(e.name)) && (!name || key(e.name).length >= name.length))
      .sort((a,b) => b.name.length - a.name.length)[0];
    if (entry && !containsTagMarkup(entry.name)) {
      const proseOnly = entry.raw.trim() && entry.raw.trim() === entry.nl.trim() && !CHAR_TAG_FIELDS.some(f => entry.fields[f]?.trim());
      const appearance = proseOnly ? '' : joinEntryTag(entry).replace(/[\r\n]+/g, ' ').trim();
      result.set(key(entry.name), appearance && !containsTagMarkup(appearance)
        ? entry.name + ' [' + appearance + ']' : entry.name);
    } else {
      if (name) result.set(name, byName.get(name)!);
      else if (item.caption.includes(',')) {
        const role = item.caption.split(',')[0].trim();
        if (role) result.set(key(role), role);
      }
    }
  }
  return [...result.values()].join(' | ') || tag;
}

export function applyPositionedCharRefs(
  text: string,
  entries: CharTagEntry[],
  ops: PositionedCharOp[],
  sourceLine: number,
  mode: 'tag' | 'nl' = 'tag',
  locked?: ReadonlySet<string>,
): { text: string; unknown: string[] } {
  return applyCharRefs(text, positionedEntries(entries, ops, sourceLine, locked), mode);
}

import { describe, expect, it } from 'vitest';

import {
  autoTagProfile,
  buildAutoTagMessages,
  buildPresetWorldInfoScanPrompts,
  expandNlSections,
} from '@/autoTag/prompt';
import {
  activeComfyPreset,
  activeNaiPlan,
  BUILTIN_COMFY_CINEMATIC_ID,
  BUILTIN_COMFY_NSFW_ID,
  BUILTIN_COMFY_PROMPT_SETS,
  BUILTIN_NAI_CINEMATIC_ID,
  BUILTIN_NAI_NSFW_ID,
  BUILTIN_NAI_PROMPT_SETS,
  DEFAULT_NAI_V5_SPEC,
  DEFAULT_NAI_V5_THINKING,
  newComfyPromptSet,
  newNaiPromptSet,
  settings,
  type AutoTagPrompts,
  type AutoTagSettings,
} from '@/state/settings';
import type { STContext } from '@/st/context';

/**
 * 提示词集:全部留空(= 回落内置默认),只把本用例关心的那几项覆盖掉。
 * 收在一处是因为 AutoTagPrompts 每加一个键,散落的字面量会同时 typecheck 失败。
 */
function prompts(overrides: Partial<AutoTagPrompts> = {}): AutoTagPrompts {
  return {
    jailbreak: '',
    naiSpec: '',
    naiV5Spec: '',
    comfySpec: '',
    comfyThinking: '',
    naiThinking: '',
    naiV5Thinking: '',
    ...overrides,
  };
}

/**
 * ComfyUI 的规范与思维链不在 autoTag.prompts 里了(那两个键只剩迁移来源):
 * 装一套用户提示词并让当前方案引用它。返回复位函数(settings 是模块级单例)。
 */
function useComfyPromptSet(texts: { spec?: string; thinking?: string }): () => void {
  const preset = activeComfyPreset();
  const saved = { promptSetId: preset.promptSetId, kind: preset.kind, sets: settings.comfyui.promptSets };
  const set = { ...newComfyPromptSet('illustration', '测试'), spec: texts.spec ?? '', thinking: texts.thinking ?? '' };
  settings.comfyui.promptSets = [...saved.sets, set];
  preset.kind = 'illustration';
  preset.promptSetId = set.id;
  return () => {
    settings.comfyui.promptSets = saved.sets;
    preset.promptSetId = saved.promptSetId;
    preset.kind = saved.kind;
  };
}

/**
 * NAI 4.5/V5 的规范与思维链同样已迁入 nai.promptSets(由当前方案 promptSetId 引用):
 * 装一套用户提示词并让当前方案引用它。返回复位函数。
 */
function useNaiPromptSet(texts: { spec?: string; thinking?: string }): () => void {
  const plan = activeNaiPlan();
  const saved = { promptSetId: plan.promptSetId, sets: settings.nai.promptSets };
  const set = { ...newNaiPromptSet('测试'), spec: texts.spec ?? '', thinking: texts.thinking ?? '' };
  settings.nai.promptSets = [...saved.sets, set];
  plan.promptSetId = set.id;
  return () => {
    settings.nai.promptSets = saved.sets;
    plan.promptSetId = saved.promptSetId;
  };
}

/**
 * 去掉恒置顶的破限词(messages[0])后的全部系统消息 = 后端书写规范 + 任务协议 + 思维链。
 * 破限词是内置 NVWA 核心,自带「成年人」等字样;要锁「某后端专属条款别漏进另一后端」
 * 的断言必须绕开它,否则不管规范写成什么都红。
 */
function backendSpecAndThinking(messages: { content: string }[]): string {
  return messages
    .slice(1)
    .map(m => m.content)
    .join('\n');
}

function context(): STContext {
  return {
    chat: [
      { name: 'User', is_user: true, is_system: false, mes: '上一层' },
      { name: 'Char', is_user: false, is_system: false, mes: '目标第一行\n\n目标第三行' },
    ],
    chatMetadata: {},
    name1: 'User',
    name2: 'Char',
    getCurrentChatId: () => 'chat-a',
    getRequestHeaders: () => ({}),
    saveMetadataDebounced: () => undefined,
    saveChat: async () => undefined,
    eventSource: { on: () => undefined },
    eventTypes: {
      USER_MESSAGE_RENDERED: 'user',
      CHARACTER_MESSAGE_RENDERED: 'character',
      MESSAGE_SENT: 'sent',
      GENERATION_STARTED: 'started',
      GENERATION_ENDED: 'ended',
      CHAT_CHANGED: 'changed',
      MESSAGE_EDITED: 'edited',
      MESSAGE_UPDATED: 'updated',
      MESSAGE_SWIPED: 'swiped',
      MESSAGE_DELETED: 'deleted',
    },
  };
}

describe('auto tag prompt', () => {
  it('marks only clean target paragraphs without pulling user messages before the earliest selected AI floor', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 3,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts({ jailbreak: '附加规则' }),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    expect(messages[0].content).toContain('附加规则');
    expect(messages.some(m => m.role === 'system' && m.content.includes("You are a meticulous scene planner and image prompt writer"))).toBe(true);
    expect(messages.some(m => m.content.includes("Return only one <thinking> block and one JSON object"))).toBe(true);
    expect(messages.some(m => m.content.includes("The final result must contain exactly one parseable JSON object"))).toBe(true);
    expect(messages.some(m => m.content.includes("images must contain 0 to 3 images"))).toBe(true);
    expect(messages.some(m => m.content.includes("You may return an empty array if no visible moment is worth illustrating"))).toBe(true);
    expect(messages.some(m => m.content.includes("Exclude quality tags"))).toBe(true);
    expect(messages.some(m => m.content.includes("Check registrations and changes before selecting images"))).toBe(true);
    expect(messages.some(m => m.content.includes("Avoid successive actions or alternate angles of the same event"))).toBe(true);
    expect(messages.some(m => m.content.includes("Two people in one frame do not automatically require landscape"))).toBe(true);
    expect(messages.some(m => m.content.includes('"field":"new"'))).toBe(true);
    expect(messages.some(m => m.content.includes('"hair":"long black hair","eyes":"blue eyes"'))).toBe(true);
    expect(messages.some(m => m.content.includes("register them at their first appearance"))).toBe(true);
    expect(messages.some(m => m.content.includes("a character card, World Info, BaiBai Book or ongoing story"))).toBe(true);
    expect(messages.some(m => m.content.includes("Both hair and eyes are required"))).toBe(true);
    expect(messages.some(m => m.content.includes('"position":"P2"'))).toBe(true);
    expect(messages.some(m => m.content.includes("never randomize it again"))).toBe(true);
    // 建档不受入选与否影响,也不受位置门控 —— 这两条是修复的核心,措辞必须在协议里
    expect(messages.some(m => m.content.includes("whether or not they appear in an image this time"))).toBe(true);
    expect(messages.some(m => m.content.includes("A new profile applies throughout the target message"))).toBe(true);
    // 已撤销的 characters 审计:不得回流到协议里
    expect(messages.some(m => /["']characters["']\s*:|characters\[\]/.test(m.content))).toBe(false);
    expect(messages.some(m => m.content.includes('"tag":"@小雪'))).toBe(false);
    const user = messages[messages.length - 1];
    expect(user.role).toBe('user');
    expect(user.content).toContain("【Fixed Character Appearance Library】[system-maintained; currently empty]");
    expect(user.content).toContain("No characters have profiles");
    expect(user.content).not.toContain('上一层');
    expect(user.content).toContain('目标第一行 ⟦P1⟧\n\n目标第三行 ⟦P2⟧');
    expect(user.content).not.toContain('[L0001]');
    expect(messages.some(message => message.content.includes('"position"'))).toBe(true);
  });

  it('turns a positive minimum into a strict image-count range', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 2,
      maxImages: 4,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    expect(messages.some(m => m.content.includes("images must contain between 2 and 4 images"))).toBe(true);
    expect(messages.some(m => m.content.includes("The user explicitly requires at least 2"))).toBe(true);
    expect(messages.some(m => m.content.includes("Never return fewer than 2 images or an empty array"))).toBe(true);
  });

  it('uses the prepared target snapshot without recomputing position IDs', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(
      context(),
      1,
      options,
      null,
      {
        promptText: '请求开始时的正文快照 ⟦P9⟧',
        segments: [{ id: 'P9', sourceLine: 7, text: '请求开始时的正文快照' }],
      },
    );
    const user = messages[messages.length - 1];

    expect(user.content).toContain('请求开始时的正文快照 ⟦P9⟧');
    expect(user.content).not.toContain('目标第一行 ⟦P1⟧');
  });

  it('counts context by AI floors, keeps interleaved user floors, and preserves prior image tags', async () => {
    const ctx = context();
    ctx.chat = [
      { name: 'User', is_user: true, is_system: false, mes: '更早用户楼' },
      {
        name: 'Char',
        is_user: false,
        is_system: false,
        mes: `<think>隐藏思维</think>
<bbs_start>上午</bbs_start>
上一个 AI 楼
<snow>状态栏</snow>
<bbi_image>1girl, long silver hair, red eyes<size>portrait</size></bbi_image>
<bbs_end>中午</bbs_end>
尾部状态`,
      },
      { name: 'User', is_user: true, is_system: false, mes: '中间用户楼' },
      { name: 'Char', is_user: false, is_system: false, mes: '当前目标楼' },
    ];
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };

    const oldTags = [...settings.excludes.customStripTags];
    const messages = await (async () => {
      settings.excludes.customStripTags = ['snow'];
      try {
        return await buildAutoTagMessages(ctx, 3, options, null);
      } finally {
        settings.excludes.customStripTags = oldTags;
      }
    })();
    const user = messages[messages.length - 1];
    expect(user.content).not.toContain('更早用户楼');
    expect(user.content).toContain('上一个 AI 楼');
    expect(user.content).toContain('<bbi_image>1girl, long silver hair, red eyes<size>portrait</size></bbi_image>');
    expect(user.content).toContain('中间用户楼');
    expect(user.content).not.toContain('隐藏思维');
    expect(user.content).not.toContain('状态栏');
    expect(user.content).not.toContain('尾部状态');
    expect(user.content).not.toContain('上下文楼层');
    expect(user.content).toContain('当前目标楼 ⟦P1⟧');
    expect(user.content).not.toContain('上一个 AI 楼 ⟦P');
  });

  it('attaches the built-in thinking checklist by default', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    const thinkingMsg = messages.find(m => m.content.includes("Pre-output checklist"));
    expect(thinkingMsg?.role).toBe('system');

    // 两层结构:A~E 是整楼一次的全局判断,第二层是逐图槽位块。
    // 结构骨架比逐字文案更值得钉——散装 bullet 正是模型把每图压成一句话的原因。
    expect(thinkingMsg?.content).toContain("Layer 1 | Global decisions (once per message)");
    expect(thinkingMsg?.content).toContain("Layer 2 | One block of fields per image");
    expect(thinkingMsg?.content).toContain("Never merge blocks or share one across images");
    expect(thinkingMsg?.content).toContain("Layer 3 | Final checks before writing");
    for (const slot of ['Characters:', 'Core action:', 'Shot:', 'Setting:', 'Ambient light:', 'size:']) {
      expect(thinkingMsg?.content).toContain(slot);
    }
    expect(thinkingMsg?.content).toContain("<name> | expression | gaze | clothing visible in this shot | temporary state | individual action");
    expect(thinkingMsg?.content).toContain("Write \"-\" if a field genuinely does not apply");
    expect(thinkingMsg?.content).toContain("These seven entries must never be \"-\": core action, shot, expression, gaze, setting, ambient light and size");
    // 表情/视线此前全库没有槽位,是「木脸」的根因;两个后端规范也要各带一份。
    expect(thinkingMsg?.content).toContain("Never leave either field blank. Explicitly enter expressionless");
    expect(thinkingMsg?.content).toContain("For expression and gaze use standard Danbooru terms from the backend specification");
    expect(thinkingMsg?.content).toContain("Expression, gaze and ambient light are present");
    // 不再发送 assistant 预填充,消息以 user 任务消息收尾。
    expect(thinkingMsg?.content).toContain("Do not open a second <thinking> block");

    // 以下是重写前就必须守住的既有约束,逐条确认没有在重构中丢失。
    expect(thinkingMsg?.content).toContain("Do not reset temporary conditions to character defaults");
    expect(thinkingMsg?.content).toContain("Never skip this step, even when images is empty");
    expect(thinkingMsg?.content).toContain("visual clarity, importance to the plot, completeness of the action");
    expect(thinkingMsg?.content).toContain("If the minimum is above zero, fill any shortfall with lower-ranked but still visible moments");
    expect(thinkingMsg?.content).toContain("what one shutter release could capture");
    // size 判定口径瘦身后只留在后端规范一份(thinking 与协议都不再复述),
    // 但整套消息里必须仍有且有这一份,否则模型无从判断横竖。
    expect(messages.some(m => m.content.includes("a tightly framed pair"))).toBe(true);
    expect(thinkingMsg?.content).not.toContain("two-person close shots may use portrait");
    expect(thinkingMsg?.content).toContain("Skip only dialogue without visual change");
    expect(thinkingMsg?.content).toContain("register them on first appearance");
    expect(thinkingMsg?.content).toContain("whether or not they appear in a selected image");
    expect(thinkingMsg?.content).toContain("A new profile applies throughout this message");
    // 建档的 hair 必须带长度/发型:只写颜色的旧措辞会让模型以 black hair 过关。
    expect(thinkingMsg?.content).toContain("Hair must include both color and length/style");
    expect(thinkingMsg?.content).not.toContain("hair and eyes cannot be empty");
    // 白皙肤色词禁令(ComfyUI 默认肤色已够白,叠 pale skin 会白得失真):
    // 规范给禁令,思维链第三层给落笔前的检查位;tan/dark skin 是豁免项。
    expect(messages.some(m => m.content.includes("Never use pale skin, white skin, fair skin"))).toBe(true);
    expect(thinkingMsg?.content).toContain("No image includes light-skin terms");
    expect(thinkingMsg?.content).toContain("This does not apply to tan or dark skin");
    // 建档字段的详细写法瘦身后只留在任务协议一份,thinking 不再复述。
    expect(messages.some(m => m.content.includes("Register with {\"name\":\"Character name\",\"field\":\"new\""))).toBe(true);
    // 新旧档案的 position 语义、时代判断的发挥边界:瘦身后各自只留一份权威副本
    // (分别在任务协议与后端规范),thinking 不再复述,但整套消息里必须仍在。
    expect(messages.some(m => m.content.includes("Use the old profile before that position"))).toBe(true);
    expect(messages.some(m => m.content.includes("With limited evidence, you may reasonably fill in period style"))).toBe(true);
    expect(thinkingMsg?.content).toContain("Do not fall back on neutral clothing or a default modern city");
    expect(thinkingMsg?.content).toContain("Do not use it to invent specific details about unknown scene facts");
    // 泥地/地形禁令原本 3 份(规范 + 槽位 + 自查),瘦身后规范留完整版、
    // thinking 只留一句「没依据就别写」。outdoors/forest 的具体口径归规范。
    expect(messages.some(m => m.content.includes("If it establishes only a forest, use forest"))).toBe(true);
    expect(messages.some(m => m.content.includes("Do not add mud, dirt roads"))).toBe(true);
    expect(thinkingMsg?.content).toContain("Omit them without evidence");
    expect(thinkingMsg?.content).toContain("Remove unsupported tags for terrain");
    expect(thinkingMsg?.content).toContain("Only names actually listed in the 【Fixed Character Appearance Library】 count as registered");
    expect(thinkingMsg?.content).toContain("temporary clothing state by P position");
    expect(thinkingMsg?.content).toContain("visual fingerprint");
    expect(thinkingMsg?.content).toContain("style/cut + main color + key pieces");
    expect(thinkingMsg?.content).toContain("color and opacity of tights");
    expect(thinkingMsg?.content).toContain("that let the model redesign the outfit");
    // 槽位侧同样要挡住笼统词,否则 C 段定了 navy school blazer、槽位里仍退回 school uniform。
    expect(thinkingMsg?.content).toContain("Never revert to isolated generic terms such as school uniform, dress or pantyhose");
    expect(thinkingMsg?.content).toContain("clothing separately and bind it to that person in tag");
    // 自查项要点名服装,上一版只提「表情视线」,模型自查时就只核对了表情视线。
    expect(thinkingMsg?.content).toContain("No outfit appears only in the planning fields");
    // 配角只写「弯腰换鞋」不写表情词 → tag 里他没有表情。角色行必须逐人写全英文词。
    expect(thinkingMsg?.content).toContain("including supporting characters");
    expect(thinkingMsg?.content).toContain("A description of the action alone leaves the face unspecified");
    expect(thinkingMsg?.content).toContain("Each person in frame has an expression term and gaze term bound to them");
    // 超限重选必须发生在 E 段,不能等到第三层「让位」——那几块槽位是白写的。
    expect(thinkingMsg?.content).toContain("Count before writing the P list");
    expect(thinkingMsg?.content).toContain("This layer verifies decisions only");
    expect(messages.some(m => m.content.includes('navy school blazer, white collared shirt, red ribbon'))).toBe(true);
    expect(thinkingMsg?.content).toContain("You may omit out-of-frame items. Omission does not mean removal");
    expect(thinkingMsg?.content).toContain("No unassigned traits remain");
    expect(messages.some(m => m.content.includes("For each established character present, either identify"))).toBe(true);
    expect(messages.some(m => m.content.includes("Never scatter the traits of two people into a shared list"))).toBe(true);
    expect(thinkingMsg?.content).toContain("Choose a specific, coherent period, civilization or visual system and keep it throughout the message");
    expect(messages.some(m => m.content.includes("establish these first and actively make them concrete"))).toBe(true);
    expect(messages.some(m => m.content.includes("Being specific"))).toBe(true);
    expect(messages.some(m => m.content.includes("Do not add mud, dirt roads"))).toBe(true);
    expect(messages.some(m => m.content.includes("make reasonable guesses to complete the image"))).toBe(false);
    const last = messages[messages.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toContain("Target text");
  });

  it('uses custom thinking when provided', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const restore = useComfyPromptSet({ thinking: '自定义清单' });
    let messages: Awaited<ReturnType<typeof buildAutoTagMessages>>;
    try {
      messages = await buildAutoTagMessages(context(), 1, options, null);
    } finally {
      restore();
    }

    expect(messages.some(m => m.content.includes('自定义清单'))).toBe(true);
    expect(messages.some(m => m.content.includes('Pre-output checklist'))).toBe(false);
    // 预填充功能已移除:消息里不应再出现 assistant 角色。
    expect(messages.some(m => m.role === 'assistant')).toBe(false);
  });

  // 思维链按后端各存一份。改 ComfyUI 那份不能影响 NAI——共用一份正是 V5 被要求填
  // 「景别/环境光/邻接绑定」这类它的规范从未教过的字段的根因。
  it('picks the thinking checklist per backend and never crosses them over', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts({
        naiThinking: 'NAI-CHECKLIST',
      }),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    const restoreComfySet = useComfyPromptSet({ thinking: 'COMFY-CHECKLIST' });
    const restoreNaiSet = useNaiPromptSet({ thinking: 'NAIV5-CHECKLIST' });
    try {
      const cases = [
        { backend: 'comfyui', model: oldModel, want: 'COMFY-CHECKLIST' },
        // 单串分支的代表换成原版 NAI4:4.5 起走 Character Prompts 分支(自然语言是 4.5 引入的)
        // ⚠ NAI4 已从 NAI_MODELS 撤下(设置页选不到了),但 prompt.ts 的单串分支与
        // naiSpec/naiThinking 两个键都还在,故这条继续按字符串锁住分支归属。
        { backend: 'nai', model: 'nai-diffusion-4-full', want: 'NAI-CHECKLIST' },
        { backend: 'nai', model: 'nai-diffusion-4-5-full', want: 'NAIV5-CHECKLIST' },
        { backend: 'nai', model: 'nai-diffusion-5-full', want: 'NAIV5-CHECKLIST' },
      ] as const;
      const all = ['COMFY-CHECKLIST', 'NAI-CHECKLIST', 'NAIV5-CHECKLIST'];
      for (const { backend, model, want } of cases) {
        settings.defaultBackend = backend;
        activeNaiPlan().model = model;
        const messages = await buildAutoTagMessages(context(), 1, options, null);
        const text = messages.map(m => m.content).join('\n');
        for (const marker of all) {
          expect([backend, model, marker, text.includes(marker)]).toEqual([
            backend,
            model,
            marker,
            marker === want,
          ]);
        }
      }
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
      restoreNaiSet();
      restoreComfySet();
    }
  });

  // 身份 tag 与 NSFW 的思维链落点:0.1.16 的旧清单本来有(身份 tag 定词+自查 / NAI 专属
  // NSFW 条款+自查),三层重写时三份全丢——规则只在 spec 里、思考回路没有检查位,
  // 漏写概率回升。这条钉死三份各自的落点口径,且 NSFW 不带年龄限定。
  it('keeps fandom identity and NSFW checkpoints inside each backend thinking', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      // ComfyUI:身份 tag 定词 + 括号转义提醒 + negative 条件自查(只有 Comfy 工作流会有
      // negative 键);Comfy spec 无 NSFW 条款,思维链也不加。
      settings.defaultBackend = 'comfyui';
      let text = (await buildAutoTagMessages(context(), 1, options, null))
        .map(m => m.content)
        .join('\n');
      expect(text).toContain("settle the final identity tag on the same line");
      expect(text).toContain(
        "Every character from an existing work has the character name \\(copyright name\\) identity tag settled in B",
      );
      expect(text).toContain("If the protocol for this image includes a negative key");
      expect(text).not.toContain("For explicit NSFW scenes");
      // spec 的转义指导必须原样到达模型:模板字符串里 \( 会被烹饪成 (,
      // 0.1.16 起这条实际发给模型的就是未转义括号,一直是坏的。
      expect(text).toContain("The actual form is character name \\(copyright name\\)");
      expect(text).toContain('"character name \\\\(copyright name\\\\)"');
      expect(text).not.toContain("The actual form is character name (copyright name)");
      // 白皙肤色词禁令只给 ComfyUI:本地模型默认肤色已够白,再叠 pale skin 会白得失真。
      expect(text).toContain("Never use pale skin, white skin, fair skin");
      expect(text).toContain("No image includes light-skin terms");

      // NAI 4 系:身份 tag 不转义 + 显式 NSFW 解剖落点(从有变无的回归,此处补回)。
      // 负面词由后端按模型固定附加,AI 不写 negative——不该有 negative 条件自查。
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-4-5-full';
      const nai45 = await buildAutoTagMessages(context(), 1, options, null);
      text = nai45.map(m => m.content).join('\n');
      expect(text).toContain("give the final identity tag on that line");
      expect(text).toContain("unescaped parentheses");
      expect(text).toContain("For explicitly NSFW scenes");
      expect(text).toContain("For explicit NSFW scenes");
      expect(text).not.toContain("If the protocol for this image includes a negative key");
      // 「成年人」是 Comfy 专属成年自查条款的标记词;破限词(NVWA 核心)自身就含这个词,
      // 故只查后端规范与思维链(messages[0] 恒为破限词)。
      expect(backendSpecAndThinking(nai45)).not.toContain("adult");
      // NAI 侧用户没有白痘问题,不引入这条禁令。
      expect(text).not.toContain("No image includes light-skin terms");
      expect(text).not.toContain("Never use pale skin, white skin, fair skin");

      // NAI V5:身份 tag 落点是 characters[].tag 首位;NSFW 按 Base/角色块分工;
      // contentRule 明令禁止 negative tags,不该有 negative 条件自查。
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const nai5 = await buildAutoTagMessages(context(), 1, options, null);
      text = nai5.map(m => m.content).join('\n');
      expect(text).toContain("Store it in fields.fandom");
      expect(text).toContain("Every fan-work identity tag matches the profile fandom verbatim");
      expect(text).toContain("For explicitly NSFW scenes");
      expect(text).toContain("For explicit NSFW scenes");
      expect(text).not.toContain("If the protocol for this image includes a negative key");
      expect(backendSpecAndThinking(nai5)).not.toContain("adult");
      expect(text).not.toContain("No image includes light-skin terms");
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // NAI V5 用 Base + characters[] 隔离每个人,其规范第 8 条明令禁止 ComfyUI 的邻接绑定。
  // 旧版三后端共用一份思维链时,V5 被要求做规范禁止的事——这条钉死不再回流。
  it('gives NAI V5 a Base/character slot block with no adjacency-binding wording', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const text = messages.map(m => m.content).join('\n');

      // 邻接绑定的每种措辞都不得出现在 V5 路径上。
      for (const banned of [
        '落 tag 时各自绑定',
        'on silver hair girl',
        'on green hair girl',
        '没主人的笼统孤立词',
        '人物：<人数 tag',
        '区分性称谓邻接绑定',
      ]) {
        expect([banned, text.includes(banned)]).toEqual([banned, false]);
      }

      // 取而代之的是 Base 块 + 每角色块。
      expect(text).toContain("■ P<number>｜Base");
      expect(text).toContain("■ P<number>｜<character name or description from the story>");
      // 角色块按取景框、不按档案:块名允许正文指称,固定外貌槽给【一次性】留了合法填法。
      // 旧口径「照抄库中/刚建档的字段」是唯一来源,无名角色在这个槽位上无路可走——
      // 于是模型宁可放弃画面(见「无名角色入画」问题文档),这条钉死不再回流。
      expect(text).toContain("exact term for 【One-off】 characters");
      expect(text).toContain("For 【One-off】 fill in appearance in one pass to suit the world");
      expect(text).toContain("Do not use adjacency binding");
      expect(text).toContain("Keep Base and character blocks strictly separate");
      expect(text).toContain("corresponding character block and its characters[].tag");
      // 单人画面没有多人互动:核心互动槽写 "-",唯一角色的动作进他角色块的个人动作——
      // 旧口径让单人接触点写进 Base 槽,与「个人动作只进角色块」的分工规则直接打架。
      expect(text).toContain("For one person write \"-\"");
      expect(text).not.toContain("for one person describe contact with the scene");
      // 第三层逐槽点名核对:实跑里模型把环境光丢了、自查却声称「覆盖了全部槽位」。
      // 点名清单必须含多人画面的核心互动——只在单人画面才允许 "-" 跳过。
      expect(text).toContain("Check each Base tag for count");
      expect(text).toContain("Include at least one concrete light source");
      expect(text).toContain("any shared core interaction");
      // 服装视觉指纹与协议形态无关,三份思维链都要保住。
      expect(text).toContain("Avoid isolated generic terms such as school uniform, dress and pantyhose");
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // 建档资格 ≠ 入画资格。实跑里模型把「一次性无名路人不建档」读成「无名者不能入画」,
  // 于是放弃了全文最强的戏剧瞬间(核心互动的另一方是个无名对手),转而挑了个能把他
  // 裁出镜头的景别。根因是造名单的谓词写错了:第一层 B 只清点「有名有姓」,那人从未
  // 上册,下游规则根本看不见他。三处必须同时成立,缺一处他就会在某一环被判死刑。
  it('lets unprofiled characters enter the frame on the NAI V5 path', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const text = messages.map(m => m.content).join('\n');

      // ① 第一层 B 清点「谁在场」而不是「谁有档案」,并逐人标出三类身份。
      expect(text).toContain("list **everyone** physically present");
      expect(text).toContain("Inventory everyone present regardless of profile status");
      expect(text).toContain("【One-off】");
      expect(text).not.toContain("list each named character actually present");

      // ② 二选一 → 三选一。只改名单不改自查,那人会以合法身份上册、却在最后一关被
      // 自己判死刑(「每个在场正式角色必须二选一」他两条都占不上)。
      expect(text).toContain("For each person present, identify a matching entry");
      expect(text).not.toContain("Every formal character present has exactly one of two");

      // 缺档不能否决核心互动;排除无关在场者仍是合法取景。
      expect(text).toContain("Registration and inclusion in the frame are separate decisions");
      expect(text).toContain("Never abandon the image, choose another moment or crop them out solely because they lack a profile");

      // 个体/人群只决定入画后的落位,不决定是否值得入画。
      expect(text).toContain("When unsure whether to treat them as individuals or a group, use a group");
      expect(text).toContain('People the story treats as a mass rather than as individuals');
      expect(text).toContain('leave them in Base');

      // 编人名是有毒的:name 会随 <characters> 落进正文,而 cleanHistoryText 保留
      // bbi_image,下一楼原样读回——一个假人名与真档案无法区分,会被误建档。
      expect(text).toContain("never invent a name");
      expect(text).toContain('Never invent a personal name for them');

      // Name consistency 原本是普世律,模型把「没有真名」读成「没有合法名」。
      // 它的全部目的是保护逐字匹配,而一次性角色不参与任何匹配,故必须限定作用域。
      expect(text).toContain('these rules govern characters who have a library entry');
      expect(text).toContain('participates in no matching at all');

      // 人数按取景框算;缺档不能成为裁掉核心互动参与者的理由。
      expect(text).toContain('number of people fully visible inside this frame');
      expect(text).toContain('a missing profile is never a reason to reject a moment or crop that participant out');

      // C 段连坐:名单放宽后,不排除【一次性】会让模型给一次性对手维护服装时间线——
      // 白烧 token,更糟的是强化「他是正经角色」的暗示,反过来诱发建档。
      expect(text).toContain("Skip 【One-off】 characters here");

      // 示例本身曾是反面教材:Base 写 2girls 却只给一条 Character Prompt,
      // 正好演示了「另一个人没有落位」。示例必须演示要求的行为。
      expect(text).toContain('三年级队长');
      expect(text).not.toContain('"tag":"2girls, classroom, sunset, medium shot"');
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // 只验证规则装配;实际取景是否突出主要角色仍需用剧情实跑。
  it.each(['nai-diffusion-4-5-full', 'nai-diffusion-5-full'] as const)(
    'prioritizes principal characters without requiring every present person in frame (%s)',
    async model => {
      const options: AutoTagSettings = {
        enabled: true,
        contextMessages: 2,
        minImages: 0,
        maxImages: 2,
        retryCount: 1,
        autoGenerate: true,
        prompts: prompts(),
      };
      const oldBackend = settings.defaultBackend;
      const oldModel = activeNaiPlan().model;
      try {
        settings.defaultBackend = 'nai';
        activeNaiPlan().model = model;
        const messages = await buildAutoTagMessages(context(), 1, options, null);
        const contract = messages.find(m => m.content.startsWith("You are a meticulous scene planner"))!.content;
        const thinking = messages.find(m => m.content.startsWith("【Pre-output checklist】"))!.content;
        const spec = messages.find(m => m.content.startsWith('[NovelAI'))!.content;
        const selection = thinking.split('E. Scene selection\n')[1].split('Layer two |')[0];

        expect(contract).toContain("Prioritize expressions, states, actions and relationships of the player protagonist and main characters");
        expect(contract).toContain("The main character can appear alone");
        expect(contract).toContain("Never add absent people");
        expect(contract).toContain("Registration alone does not make a character a lead");
        expect(contract).toContain("Mere presence is insufficient reason for inclusion");
        expect(contract).toContain('Anonymous crowds visible in the frame remain in Base');
        // 规范与思维链统一指向任务协议的出场角色策略,避免与非 auto 策略冲突
        expect(selection).toContain("cast policy for framing, off-camera roles and compositional emphasis");
        expect(selection).toContain("Give no advantage or penalty for having a profile or name");
        expect(selection).toContain("Determine the subject and core interaction first. Apply the cast policy to decide who appears");
        expect(selection).toContain("unless it carries the core interaction");
        expect(thinking).toContain("Section E chooses the cast by subject and core interaction");
        expect(thinking).toContain("one block per visible individual");
        expect(thinking).toContain("supplying appearance in their own block only if visible");
        expect(thinking).toContain("preserve the subject and core interaction chosen in E");
        expect(thinking).not.toContain("one block for everyone present");
        expect(thinking).not.toContain("framing depends only on presence");
        expect(spec).toContain('Only include them when the chosen frame needs the crowd');
        expect(spec).toContain('Decide who appears in frame according to the cast strategy in the task contract');
        expect(spec).toContain('Keep an unnamed participant when needed to show the core interaction');
        expect(spec).not.toContain('an extra body in Base costs a little rendering polish');
      } finally {
        settings.defaultBackend = oldBackend;
        activeNaiPlan().model = oldModel;
      }
    },
  );

  // 思维链要求填景别/环境光/size,V5 规范里原本没有任何判据——模型只能瞎猜。
  it('teaches NAI V5 the visual-completion doctrine its slots depend on', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const text = messages.map(m => m.content).join('\n');

      expect(text).toContain('Write exactly one shot distance');
      expect(text).toContain('must contain this image');
      expect(text).toContain('Keep body tags consistent with the shot distance');
      // 表情词表与另两份对齐:思维链是白名单制(规范没列的一律不许用),
      // 少列一个词等于禁用一个词。
      expect(text).toContain('smile, grin, laughing, blush');
      expect(text).toContain('crying, tears, angry');
      expect(text).toContain('worried, scared, smug');
      expect(text).toContain('open mouth, clenched teeth');
      // d46ae82 的地形修复此前从未覆盖 V5 路径。
      expect(text).toContain('never add muddy ground, dirt path, wetland, puddles');
      expect(text).toContain('Orientation (the size key)');
      expect(text).toContain('When unsure, write portrait');
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // 原版 NAI4 的 char_captions 恒为空(nai.ts),协议形态与 ComfyUI 一样是单条 tag 串,
  // 一样需要邻接绑定——但 NAI 规范里此前一条多人规则、一个示例都没有。
  // (4.5 起走 Character Prompts 分支,归属另一份规范,不适用邻接绑定。)
  it('gives NAI 4 the multi-character binding rules and a worked example', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-4-full';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const text = messages.map(m => m.content).join('\n');

      expect(text).toContain("Additional rules for two or more people");
      expect(text).toContain('white dress on green hair girl');
      expect(text).toContain('petite on silver hair girl');
      expect(text).toContain('black hair girl smiling, silver hair girl looking at another');
      expect(text).toContain('dark trousers on black hair boy');
      // 示例是规则的靠山:只有条文没有示例时模型照抄不到写法。
      expect(text).toContain("Example for multiple people");
      // NAI 不吃 ComfyUI 的权重括号转义,那条不该跟着复制过来。
      expect(text).not.toContain("ComfyUI interprets unescaped parentheses");
      // 排序统一到「构图紧跟人数」口径:与 Comfy 一致,也与多人规则原文一致;
      // 旧的「镜头构图放末尾」排序表和示例曾与此自相矛盾。
      expect(text).toContain("count/subject → camera and composition → appearance");
      expect(text).not.toContain("setting → lighting and mood → camera");
      expect(text).toContain('2girls, medium shot, long hair');
      expect(text).not.toContain('park, sunset, medium shot');
      // 视线词表笔误:eyes closed 是 closed eyes 的别名,同 tag 两种词序不该并列。
      expect(text).not.toContain('eyes closed');
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  it('has the library dictate copied field values instead of @ placeholders', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const library = '【角色固定外貌库(系统维护)】\n小雪: 1girl, long silver hair';
    const messages = await buildAutoTagMessages(context(), 1, options, null, undefined, library);

    // 示例改用实际外貌串;@占位符已撤回(见 charAnchors.ts 文件头)
    expect(messages.some(m => m.content.includes('"tag":"1girl, long silver hair, red eyes, white dress"'))).toBe(true);
    expect(messages.some(m => m.content.includes('@小雪'))).toBe(false);
    expect(messages.some(m => m.content.includes("the system replaces it with the latest tags"))).toBe(false);
    // 照抄库中字段 + 一张图只写一遍,是本次回退的两条核心措辞
    expect(messages.some(m => m.content.includes("copy the stored or newly registered field values verbatim"))).toBe(true);
    expect(messages.some(m => m.content.includes("Write each fixed appearance only once per image"))).toBe(true);
    expect(messages[messages.length - 1].content).toContain(library);
    expect(messages[messages.length - 1].content).not.toContain('currently empty');
  });

  it('forbids poses and scenes from entering the appearance profile', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);

    // 档案会在之后每张图被照抄,姿势/场景混进字段会让角色永远保持那个姿势
    expect(messages.some(m => m.content.includes('lying on carpet'))).toBe(true);
    expect(messages.some(m => m.content.includes("lasting physical traits"))).toBe(true);
  });

  it('keeps first-appearance profiling enabled when BaiBai Book memory exists', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(
      context(),
      1,
      options,
      {
        timing: 'before_latest',
        text: '【角色参考】已有其他角色',
        roles: [],
      },
    );

    expect(messages.some(message => message.content.includes("register them at their first appearance"))).toBe(true);
    expect(messages.some(message => message.content.includes("BaiBai Book supplied none"))).toBe(false);
  });

  it('uses the dedicated NAI V5 Base and Character Prompt contract', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      expect(messages.some(message => message.content.includes('one Base Prompt plus zero or more native Character Prompts'))).toBe(true);
      expect(messages.some(message => message.content.includes('"characters":['))).toBe(true);
      expect(messages.some(message => message.content.includes('source# / target# / mutual#'))).toBe(true);
      expect(messages.some(message => message.content.includes('Character tag uses girl/boy without a numeric count'))).toBe(true);
      expect(messages.some(message => message.content.includes('every field:"new" change must include a non-empty nl'))).toBe(true);
      expect(messages.some(message => message.content.includes('Expression and gaze are mandatory for every character'))).toBe(true);
      // Base 的全局性对 tag 与 nl 同样成立:实跑里模型把单角色的制服/体型写进 Base nl,
      // 与角色 nl 重复——旧文本只把禁令写在 tag 层面。
      expect(messages.some(message => message.content.includes('this applies to the Base nl as much as to the Base tag'))).toBe(true);
      expect(messages.some(message => message.content.includes('never put one character\'s appearance, outfit, or individual action in the Base nl'))).toBe(true);
      // 建档 nl 只写固定外貌:临时服装进了永久档案的 nl,会跟着之后每楼走。
      expect(messages.some(message => message.content.includes('temporary states never enter the profile'))).toBe(true);
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // 表情/视线此前在三个后端规范里都没有位置,思维链槽位填了也会在转 tag 时丢掉。
  it('reserves an expression/gaze slot in the tag ordering of both tag-based backends', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const oldModel = activeNaiPlan().model;
    try {
      for (const backend of ['comfyui', 'nai'] as const) {
        settings.defaultBackend = backend;
        if (backend === 'nai') activeNaiPlan().model = 'nai-diffusion-4-full';
        const messages = await buildAutoTagMessages(context(), 1, options, null);
        const spec = messages.find(m => m.content.includes('action and pose → expression and gaze'));
        expect(spec?.content).toContain("action and pose → expression and gaze → setting");
        expect(spec?.content).toContain(backend === 'nai' ? 'Include expression and gaze in every image' : 'Every image must include both expression and gaze');
        expect(spec?.content).toContain(backend === 'nai' ? 'For a blank face, explicitly include expressionless' : 'explicitly write expressionless');
        // 首轮实跑漏出 gentle smile / shy expression / neutral curious expression
        // 这类非 danbooru 词组:槽位填对了,转 tag 时原样直译。规范里要给限定词表。
        expect(spec?.content).toContain(backend === 'nai' ? 'Use recognized standard Danbooru tags and avoid invented descriptive phrases' : 'Use standard Danbooru terms the model recognizes. Do not invent descriptive phrases');
        expect(spec?.content).toContain("smile for gentle smile and blush for shy expression");
        expect(spec?.content).toContain('puffy cheeks');
      }
    } finally {
      settings.defaultBackend = oldBackend;
      activeNaiPlan().model = oldModel;
    }
  });

  // 同一轮实跑里 P11 两人各自的 looking at another 被合并成一个裸 tag,
  // petite / black pantyhose 也脱离了 on green hair girl 绑定。
  it('binds per-character expression, gaze and body type in multi-character ComfyUI tags', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    try {
      settings.defaultBackend = 'comfyui';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      const spec = messages.find(m => m.content.includes("one set per person, explicitly bound"));
      expect(spec?.content).toContain("Expression and gaze also require **one set per person, explicitly bound**");
      expect(spec?.content).toContain("leaving the other with a default blank face");
      expect(spec?.content).toContain("Even when both share an expression or gaze, write it separately");
      expect(spec?.content).toContain("Build descriptors (petite, tall, muscular, etc.) are not identifying anchors. Bind them to a specific character");
      // 规则没有示例撑腰就是空话:实跑里模型照着示例串抄结构,petite/loli 仍然裸写。
      expect(spec?.content).toContain('petite on silver hair girl');
      // 发色瞳色是绑定锚点,裸列才对——不能被上一条误伤成 black hair on black hair girl。
      expect(spec?.content).toContain("Hair and eye colors themselves identify the character. List them directly");
      // 瘦身时删掉「不许退回笼统词」当轮就复发:tag 里裸写 school uniform +
      // black opaque pantyhose,男孩的 white shirt/dark pants 干脆没进 tag。
      expect(spec?.content).toContain("outfits belong to the same category but have different designs. A generic term is insufficient");
      expect(spec?.content).toContain('dark pleated skirt on green hair girl');
      expect(spec?.content).toContain('white shirt on black hair boy');
      expect(spec?.content).toContain("put the skirt on the boy");
      // 示例串要真的示范绑定写法,否则模型照着旧示例抄裸 tag。
      expect(spec?.content).toContain('black hair girl smile, black hair girl looking at viewer');
      expect(spec?.content).toContain('silver hair girl blush, silver hair girl looking away');
    } finally {
      settings.defaultBackend = oldBackend;
    }
  });

  // 槽位本身也要挡住中文描述,否则先漏进槽位再漏进 tag。
  it('makes the per-image slot block demand canonical danbooru expression words', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const messages = await buildAutoTagMessages(context(), 1, options, null);
    const thinkingMsg = messages.find(m => m.content.includes("Pre-output checklist"));
    expect(thinkingMsg?.content).toContain("Do not substitute descriptions of feelings or invent phrases. For “smiling gently”, enter smile");
    expect(thinkingMsg?.content).toContain("For multiple people, give each person their own pair");
    expect(thinkingMsg?.content).toContain("leaves the other with a default blank face");
    // 连着两轮实跑都没照抄 ■ 格式,但七个槽位一项没漏——防漏的目的已达成,
    // 形状不是目的。故意不钉「■ 单独成行」这类形态断言,只钉槽位齐全。
    expect(thinkingMsg?.content).toContain("include all seven fields");
    // 摇摆的可执行判据:抽象的「别反复权衡」模型每次都觉得自己没在权衡。
    expect(thinkingMsg?.content).toContain("Each field may take only one value throughout <thinking>");
    // 不写推演过程的约束保留,但不设字数硬上限——上限会逼着模型为多图多人场景压缩建档判断。
    expect(thinkingMsg?.content).not.toContain("800 words");
    expect(thinkingMsg?.content).toContain("questions to yourself");
    expect(thinkingMsg?.content).toContain("alternatives side by side");
    // 第三层曾自称「落成 tag」,与「不要预写 tag 串」直接打架,实跑里 tag 被写了四遍。
    expect(thinkingMsg?.content).toContain("Layer 3 | Final checks before writing");
    // 上一版只禁「完整 tag/nl 串」,模型钻空子改成在 thinking 里预写整个 JSON 对象
    // (末尾一句 "JSON:" 加一份完整答案),白烧约 800 token。措辞要覆盖 JSON 本身。
    expect(thinkingMsg?.content).toContain("Do not write a full tag string, complete nl sentences, JSON objects");
    expect(thinkingMsg?.content).toContain("The answer appears once, after </thinking>");
    expect(thinkingMsg?.content).not.toContain("Layer 3 | Write tags and check");
    expect(thinkingMsg?.content).not.toContain("convert each item to tag/nl");
  });

  it('requests per-image negative tags only when the ComfyUI workflow uses %negative_prompt%', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    // 工作流改由「当前预设」承载(见 settings.ts 工作流库);默认值恒有一条,直接改它
    const preset = activeComfyPreset();
    const oldWorkflow = preset.workflow;
    try {
      settings.defaultBackend = 'comfyui';
      preset.workflow = JSON.stringify({
        '6': {
          class_type: 'CLIPTextEncode',
          inputs: { text: '%prompt%', negative: '%negative_prompt%' },
        },
      });
      const messages = await buildAutoTagMessages(context(), 1, options, null);

      expect(messages.some(message => message.content.includes('"negative":"extra people'))).toBe(true);
      expect(messages.some(message => message.content.includes("Never include generic quality, image quality, aesthetic or technical negatives"))).toBe(true);
      expect(messages.some(message => message.content.includes('worst quality, low quality, blurry'))).toBe(true);
      expect(messages.some(message => message.content.includes("generic negative tags already in the workflow"))).toBe(false);
      expect(messages.some(message => message.content.includes("Do not list anything you want to see or use @character placeholders"))).toBe(true);
      // 实跑里模型给下雨的正文配了 "negative":"rain, umbrella",反而抵消了 tag 的 wet asphalt。
      expect(messages.some(message => message.content.includes("Never negate an established fact from the text"))).toBe(true);
      expect(messages.some(message => message.content.includes("If the text describes rain"))).toBe(true);
      // 复发一次:nl 自己写了 drizzle,negative 仍填 rain。禁令必须覆盖「否定自己刚写的内容」。
      expect(messages.some(message => message.content.includes("or anything you just wrote in tag/nl for this image"))).toBe(true);
      expect(messages.some(message => message.content.includes("Check every negative term against the image tag and nl"))).toBe(true);
      expect(messages.some(message => message.content.includes("When unsure, leave negative empty. That is always safer than contradicting the text"))).toBe(true);
    } finally {
      settings.defaultBackend = oldBackend;
      preset.workflow = oldWorkflow;
    }
  });

  it('简易模式的动态负面词门槛由模板决定:checkpoint/anima 请求,flux 不请求', async () => {
    const options: AutoTagSettings = {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(),
    };
    const oldBackend = settings.defaultBackend;
    const preset = activeComfyPreset();
    const oldMode = preset.mode;
    const oldTemplate = preset.simple.template;
    try {
      settings.defaultBackend = 'comfyui';
      preset.mode = 'simple';
      preset.simple.template = 'checkpoint';
      const messages = await buildAutoTagMessages(context(), 1, options, null);
      expect(messages.some(message => message.content.includes('"negative":"extra people'))).toBe(true);

      preset.simple.template = 'flux';
      const fluxMessages = await buildAutoTagMessages(context(), 1, options, null);
      expect(fluxMessages.some(message => message.content.includes('"negative":"extra people'))).toBe(false);
    } finally {
      settings.defaultBackend = oldBackend;
      preset.mode = oldMode;
      preset.simple.template = oldTemplate;
    }
  });
});

describe('自然语言条件段 expandNlSections', () => {
  it('{{#nl}} 段只在开启时保留,{{^nl}} 段只在关闭时保留', () => {
    const text = 'A{{#nl}}-on{{/nl}}{{^nl}}-off{{/nl}}B';
    expect(expandNlSections(text, true)).toBe('A-onB');
    expect(expandNlSections(text, false)).toBe('A-offB');
  });

  it('段内可以跨行;没有条件段的文本原样返回(整段替换的 {{nl}} 宏不归它管)', () => {
    const text = 'x{{#nl}}\n第一行\n第二行\n{{/nl}}y';
    expect(expandNlSections(text, true)).toBe('x\n第一行\n第二行\ny');
    expect(expandNlSections(text, false)).toBe('xy');
    expect(expandNlSections('plain {{nl}} text', false)).toBe('plain {{nl}} text');
  });

  it('配不上对的标记原样留着,不吞掉后文', () => {
    // 写错了在请求历史里看得见;静默吞掉的话,漏闭合会把后面整份规范一起删光
    expect(expandNlSections('a{{#nl}}b', false)).toBe('a{{#nl}}b');
    expect(expandNlSections('a{{/nl}}b', true)).toBe('a{{/nl}}b');
  });

  // 内置文本里的标记一旦写错(漏闭合、错拼),整段会连标记带内容原样漏给模型
  it.each([true, false])('全部内置 NAI 与 ComfyUI 规范/思维链展开后不留任何标记(nl=%s)', nlOn => {
    const texts = [
      DEFAULT_NAI_V5_SPEC,
      DEFAULT_NAI_V5_THINKING,
      ...BUILTIN_NAI_PROMPT_SETS.flatMap(set => [set.spec, set.thinking]),
      ...BUILTIN_COMFY_PROMPT_SETS.flatMap(set => [set.spec, set.thinking]),
    ];
    for (const text of texts) {
      expect(expandNlSections(text, nlOn)).not.toMatch(/\{\{[#^/]nl\}\}/);
    }
  });
});

// NAI 4.5 的提示词 token 上限比 V5 紧,自然语言是最占预算的部分 —— 这是开关的由来。
// 口径与 ComfyUI 那个开关相同:只管 AI 写不写,已写进正文的 nl 照常发送。
describe('NAI「生成自然语言」开关与渠道画幅锁', () => {
  function options(overrides: Partial<AutoTagPrompts> = {}): AutoTagSettings {
    return {
      enabled: true,
      contextMessages: 2,
      minImages: 0,
      maxImages: 2,
      retryCount: 1,
      autoGenerate: true,
      prompts: prompts(overrides),
    };
  }

  /** 每条用例都会拨后端与开关:进来时快照,出去时原样放回(settings 是模块级单例)。 */
  function snapshot() {
    const preset = activeComfyPreset();
    const saved = {
      backend: settings.defaultBackend,
      model: activeNaiPlan().model,
      naiNl: activeNaiPlan().naturalLanguage,
      naiLock: activeNaiPlan().orientationLock,
      naiCast: activeNaiPlan().castMode,
      naiPromptSet: activeNaiPlan().promptSetId,
      naiSets: settings.nai.promptSets,
      presetNl: preset.naturalLanguage,
      presetLock: preset.orientationLock,
      presetCast: preset.castMode,
      presetPromptSet: preset.promptSetId,
      comfySets: settings.comfyui.promptSets,
    };
    return {
      preset,
      restore() {
        settings.defaultBackend = saved.backend;
        activeNaiPlan().model = saved.model;
        activeNaiPlan().naturalLanguage = saved.naiNl;
        activeNaiPlan().orientationLock = saved.naiLock;
        activeNaiPlan().castMode = saved.naiCast;
        activeNaiPlan().promptSetId = saved.naiPromptSet;
        settings.nai.promptSets = saved.naiSets;
        preset.naturalLanguage = saved.presetNl;
        preset.orientationLock = saved.presetLock;
        preset.castMode = saved.presetCast;
        preset.promptSetId = saved.presetPromptSet;
        settings.comfyui.promptSets = saved.comfySets;
      },
    };
  }

  const CONTRACT_MARK = "You are a meticulous scene planner and image prompt writer";
  const NAI_SPEC_MARK = '[NovelAI 4.5/V5 Prompt Specification]';
  const THINKING_MARK = "Pre-output checklist";

  function pick(messages: { content: string }[], mark: string): string {
    const found = messages.find(m => m.content.includes(mark));
    expect(found, mark).toBeTruthy();
    return found!.content;
  }

  it.each(['nai-diffusion-4-5-full', 'nai-diffusion-5-full'] as const)(
    '关掉后 %s 的协议、规范、思维链整套切成纯 tag;拨回开启即恢复',
    async model => {
      const state = snapshot();
      try {
        settings.defaultBackend = 'nai';
        activeNaiPlan().model = model;
        activeNaiPlan().naturalLanguage = false;
        const messages = await buildAutoTagMessages(context(), 1, options(), null);
        const contract = pick(messages, CONTRACT_MARK);
        const spec = pick(messages, NAI_SPEC_MARK);
        const thinking = pick(messages, THINKING_MARK);

        // 示例 JSON 里一个 nl 键都不留:模型照抄示例的倾向比照读规则强得多
        expect(contract).not.toContain('"nl"');
        expect(contract).toContain('"characters":[{"name":"Xiaoxue"');
        expect(contract).toContain('This output is tag-only');
        expect(contract).toContain('name and tag are both required');
        // 建档也不再要 nl —— runner 验收同一口径(profile.nl),否则会为不存在的要求白耗重试
        expect(contract).not.toContain('every field:"new" change must include a non-empty nl');

        // 规范第 6 条整条换成 tag-only 版本(编号不动),示例与条目形状同步去掉 nl
        expect(spec).toContain('This output is tag-only: write no nl key anywhere');
        expect(spec).toContain('{"name":"...","tag":"..."}');
        expect(spec).not.toContain('"nl":');
        expect(spec).not.toContain('Save adjectival nuance for nl');
        expect(thinking).toContain("Use tags only");
        expect(thinking).not.toContain("no full nl sentence");
        // 多角色提示词本身不受开关影响:关的只是 nl,characters[] 照样要
        expect(thinking).toContain('characters[]');

        activeNaiPlan().naturalLanguage = true;
        const on = (await buildAutoTagMessages(context(), 1, options(), null))
          .map(m => m.content)
          .join('\n');
        expect(on).toContain('"nl":"A girl stands in a classroom');
        expect(on).toContain('Save adjectival nuance for nl.');
        expect(on).toContain('every field:"new" change must include a non-empty nl');
        expect(on).toContain("no full nl sentence");
        expect(on).not.toContain('This output is tag-only');
        expect(on).not.toContain("Use tags only");
      } finally {
        state.restore();
      }
    },
  );

  it('自定义规范与思维链同样按开关展开条件段(两个后端各认各的开关)', async () => {
    const state = snapshot();
    const custom = options();
    const restoreNaiSet = useNaiPromptSet({
      spec: 'NAI-SPEC{{#nl}} with-nl{{/nl}}{{^nl}} tag-only{{/nl}}',
      thinking: 'NAI-THINK{{#nl}} with-nl{{/nl}}{{^nl}} tag-only{{/nl}}',
    });
    const restoreComfySet = useComfyPromptSet({
      spec: 'COMFY-SPEC{{#nl}} with-nl{{/nl}}{{^nl}} tag-only{{/nl}}',
      thinking: 'COMFY-THINK{{#nl}} with-nl{{/nl}}{{^nl}} tag-only{{/nl}}',
    });
    const run = async () =>
      (await buildAutoTagMessages(context(), 1, custom, null)).map(m => m.content).join('\n');
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-4-5-full';
      activeNaiPlan().naturalLanguage = false;
      // ComfyUI 那份开着也不该影响 NAI
      state.preset.naturalLanguage = true;
      let text = await run();
      expect(text).toContain('NAI-SPEC tag-only');
      expect(text).toContain('NAI-THINK tag-only');
      expect(text).not.toContain('with-nl');

      activeNaiPlan().naturalLanguage = true;
      text = await run();
      expect(text).toContain('NAI-SPEC with-nl');
      expect(text).toContain('NAI-THINK with-nl');

      settings.defaultBackend = 'comfyui';
      state.preset.naturalLanguage = false;
      text = await run();
      expect(text).toContain('COMFY-SPEC tag-only');
      expect(text).toContain('COMFY-THINK tag-only');
      expect(text).not.toContain('with-nl');

      state.preset.naturalLanguage = true;
      text = await run();
      expect(text).toContain('COMFY-SPEC with-nl');
      expect(text).toContain('COMFY-THINK with-nl');
    } finally {
      restoreComfySet();
      restoreNaiSet();
      state.restore();
    }
  });

  it('NAI 不同出图方案可各自选用不同的提示词集,切方案立即切换规范与思维链', async () => {
    const state = snapshot();
    const savedPlans = settings.nai.plans;
    const savedActive = settings.nai.activePlanId;
    const savedSets = settings.nai.promptSets;
    try {
      settings.defaultBackend = 'nai';
      const setA = { ...newNaiPromptSet('方案 A 提示词'), spec: 'NAI-PLAN-A-SPEC', thinking: 'NAI-PLAN-A-THINK' };
      const setB = { ...newNaiPromptSet('方案 B 提示词'), spec: 'NAI-PLAN-B-SPEC', thinking: '' };
      settings.nai.promptSets = [setA, setB];
      const base = activeNaiPlan();
      const planA = { ...base, id: 'np_a', name: 'A', model: 'nai-diffusion-5-full' as const, promptSetId: setA.id };
      const planB = { ...base, id: 'np_b', name: 'B', model: 'nai-diffusion-4-5-full' as const, promptSetId: setB.id };
      settings.nai.plans = [planA, planB];

      settings.nai.activePlanId = planA.id;
      let text = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(text).toContain('NAI-PLAN-A-SPEC');
      expect(text).toContain('NAI-PLAN-A-THINK');
      expect(text).not.toContain('NAI-PLAN-B-SPEC');

      // 切到方案 B:规范换 B,思维链留空则回落内置默认
      settings.nai.activePlanId = planB.id;
      text = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(text).toContain('NAI-PLAN-B-SPEC');
      expect(text).toContain("Pre-output checklist");
      expect(text).not.toContain('NAI-PLAN-A-SPEC');
      expect(text).not.toContain('NAI-PLAN-A-THINK');
    } finally {
      settings.nai.plans = savedPlans;
      settings.nai.activePlanId = savedActive;
      settings.nai.promptSets = savedSets;
      state.restore();
    }
  });

  // 只锁出图不改协议的话,模型照样按横竖判据取景:锁竖时为群像构思宽画面,出图却是竖的
  it('NAI 锁横屏:协议改口为每张都填 landscape,示例同步,不再给选向兜底', async () => {
    const state = snapshot();
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-4-5-full';
      activeNaiPlan().orientationLock = 'landscape';
      const contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("Set every image to \"landscape\"");
      expect(contract).toContain("ignore the backend criteria");
      expect(contract).toContain('"size":"landscape"}],"changes":[]}');
      expect(contract).not.toContain("When unsure, choose \"portrait\"");
    } finally {
      state.restore();
    }
  });

  it('ComfyUI 锁看当前工作流那份;NAI 的锁不串过来', async () => {
    const state = snapshot();
    try {
      settings.defaultBackend = 'comfyui';
      activeNaiPlan().orientationLock = 'landscape';
      state.preset.orientationLock = 'portrait';
      let contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("Set every image to \"portrait\"");
      expect(contract).toContain('"size":"portrait"}],"changes":[]}');

      state.preset.orientationLock = 'auto';
      contract = pick(await buildAutoTagMessages(context(), 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("When unsure, choose \"portrait\"");
      expect(contract).not.toContain("The user locked size");
    } finally {
      state.restore();
    }
  });

  it('autoTagProfile:按当前后端与其开关算一次,写协议与 runner 验收共用这一份', () => {
    const state = snapshot();
    try {
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-4-5-full';
      activeNaiPlan().naturalLanguage = true;
      activeNaiPlan().orientationLock = 'auto';
      activeNaiPlan().castMode = 'auto';
      expect(autoTagProfile()).toEqual({
        naiCharPrompts: true,
        nl: true,
        lockedSize: null,
        comic: false,
        castMode: 'auto',
      });

      activeNaiPlan().naturalLanguage = false;
      activeNaiPlan().orientationLock = 'portrait';
      activeNaiPlan().castMode = 'char-only';
      expect(autoTagProfile()).toEqual({
        naiCharPrompts: true,
        nl: false,
        lockedSize: 'portrait',
        comic: false,
        castMode: 'char-only',
      });

      // 单串分支(NAI4)的协议本来就不写 nl,开关对它不起作用
      activeNaiPlan().model = 'nai-diffusion-4-full';
      activeNaiPlan().naturalLanguage = true;
      expect(autoTagProfile()).toMatchObject({ naiCharPrompts: false, nl: false, castMode: 'char-only' });

      // ComfyUI:自然语言、画幅锁与出场策略都取当前工作流
      settings.defaultBackend = 'comfyui';
      state.preset.naturalLanguage = true;
      state.preset.orientationLock = 'landscape';
      state.preset.castMode = 'pair';
      expect(autoTagProfile()).toEqual({
        formats: { tags: true, nl: true, json: false, bbox: false },
        naiCharPrompts: false,
        nl: true,
        lockedSize: 'landscape',
        comic: false,
        castMode: 'pair',
      });

      state.preset.naturalLanguage = false;
      state.preset.orientationLock = 'auto';
      state.preset.castMode = 'auto';
      expect(autoTagProfile()).toEqual({
        formats: { tags: true, nl: false, json: false, bbox: false },
        naiCharPrompts: false,
        nl: false,
        lockedSize: null,
        comic: false,
        castMode: 'auto',
      });
    } finally {
      state.restore();
    }
  });

  it('漫画方案:协议换成整楼分页 + 分镜,规范与思维链取漫画内置,不看自然语言开关', async () => {
    const state = snapshot();
    const savedKind = state.preset.kind;
    const savedSet = state.preset.promptSetId;
    try {
      settings.defaultBackend = 'comfyui';
      state.preset.kind = 'comic';
      state.preset.promptSetId = 'builtin_comic';
      state.preset.naturalLanguage = true;
      state.preset.orientationLock = 'auto';
      expect(autoTagProfile()).toMatchObject({ comic: true, nl: false });

      const all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain("You are a meticulous comic storyboard artist");
      expect(all).not.toContain(CONTRACT_MARK);
      expect(all).toContain('"pages":[{"position":"P3"');
      // 精选改编而非全覆盖:「从头到尾、不跳过」曾让两千字一楼画出 7 页
      expect(all).toContain("Select only plot-driving events");
      expect(all).not.toContain("Do not skip any events");
      // 插画协议的张数区间与 nl 一个都不能漏进来
      expect(all).not.toContain("images must contain");
      expect(all).not.toContain('"nl":');
      expect(all).toContain("【MOSS Comic Guidelines】");
      expect(all).toContain("Storyboard by page");
      // 建档口径与插画共用
      expect(all).toContain("Register before drawing");

      state.preset.orientationLock = 'landscape';
      const locked = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(locked).toContain('"size":"landscape"');
      expect(locked).toContain("Set every page to \"landscape\"");
    } finally {
      state.preset.kind = savedKind;
      state.preset.promptSetId = savedSet;
      state.restore();
    }
  });

  it('当前预设模式保留虚构创作免责前提，把生图规范与剧情归入 system，末尾只留精简 user 执行指令', async () => {
    const ctx = context();
    ctx.chat = [
      { name: 'Char', is_user: false, is_system: false, mes: '之前 AI 楼' },
      { name: 'User', is_user: true, is_system: false, mes: '中间用户楼' },
      { name: 'Char', is_user: false, is_system: false, mes: '目标正文' },
    ];
    ctx.characterId = 0;
    ctx.characters = [{ name: 'Char', avatar: 'char.png', description: '不应重复装配的角色卡' }];
    const opts = options({ jailbreak: '不应出现的插件破限' });

    const messages = await buildAutoTagMessages(
      ctx,
      2,
      opts,
      null,
      undefined,
      null,
      '',
      undefined,
      'current-preset',
    );
    const prompt = messages.map(message => message.content).join('\n\n');
    const lastMessage = messages[messages.length - 1];

    expect(prompt).not.toContain('不应出现的插件破限');
    expect(prompt).not.toContain('不应重复装配的角色卡');
    expect(prompt).not.toContain("Stop roleplay");
    expect(prompt).not.toContain('<blend>');
    expect(prompt).toContain('COMPANION ILLUSTRATION METADATA MODE');
    expect(prompt).toContain("Retain the current preset’s fictional creative identity");
    expect(prompt).toContain('<readonly_story_source>');
    expect(prompt).toContain("You are a meticulous scene planner and image prompt writer");
    expect(prompt).toContain('之前 AI 楼');
    expect(prompt).toContain('中间用户楼');
    expect(prompt).toContain('目标正文 ⟦P1⟧');
    expect(messages.slice(0, -1).every(m => m.role === 'system')).toBe(true);
    expect(lastMessage.role).toBe('user');
    expect(lastMessage.content).toContain("Do not continue the story");
    expect(lastMessage.content).toContain("only to the target text above");
    expect(lastMessage.content).toContain('"images"');

    const wiPrompts = buildPresetWorldInfoScanPrompts(ctx, 2, opts.contextMessages);
    expect(wiPrompts).toEqual([
      { role: 'assistant', content: '之前 AI 楼' },
      { role: 'user', content: '中间用户楼' },
      { role: 'assistant', content: '目标正文' },
    ]);
  });

  it('选段生成:张数恰好等于组数、position 照抄,不得返回空数组', async () => {
    const all = (
      await buildAutoTagMessages(context(), 1, options(), null, undefined, null, '【用户指定画面】', undefined, 'independent', 2)
    )
      .map(m => m.content)
      .join('\n');
    expect(all).toContain("images must contain exactly 2 images");
    expect(all).toContain("copy the exact P number specified for that group in 【User-selected scenes】");
    expect(all).toContain("【User-selected scenes】");
    // 整楼口径的区间与「可以返回空数组」一条都不能漏进来:用户点名要画,模型不能交白卷
    expect(all).not.toContain("images must contain between");
    expect(all).not.toContain("You may return an empty array");
  });

  it('选段生成 + 漫画:页数恰好等于组数,每页只改编本组', async () => {
    const state = snapshot();
    const savedKind = state.preset.kind;
    const savedSet = state.preset.promptSetId;
    try {
      settings.defaultBackend = 'comfyui';
      state.preset.kind = 'comic';
      state.preset.promptSetId = 'builtin_comic';
      const all = (
        await buildAutoTagMessages(context(), 1, options(), null, undefined, null, '', undefined, 'independent', 3)
      )
        .map(m => m.content)
        .join('\n');
      expect(all).toContain("pages must contain exactly 3 pages");
      expect(all).toContain("Adapt only the passages in each group on its page");
      expect(all).toContain("For each page, copy the exact P number");
      expect(all).not.toContain("One message usually needs only 1–2 pages");
    } finally {
      state.preset.kind = savedKind;
      state.preset.promptSetId = savedSet;
      state.restore();
    }
  });

  it('内置多套提示词(电影镜头 / 涩图特化)在 NAI 与 ComfyUI 下都能选中,且用户从某套派生后留空回落该套基线', async () => {
    const state = snapshot();
    try {
      // NAI 电影镜头 + 涩图特化
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      activeNaiPlan().promptSetId = BUILTIN_NAI_CINEMATIC_ID;
      let all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('Cinematic Framing');
      expect(all).toContain('dutch angle');
      expect(all).toContain("Camera and composition");

      activeNaiPlan().promptSetId = BUILTIN_NAI_NSFW_ID;
      all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('Sensual & Explicit Focus');
      expect(all).toContain('anti-euphemism');
      expect(all).toContain("Sensual & Explicit Focus");

      // 从 NAI 涩图特化派生自定义条目,只改规范、思维链留空 → 思维链精准回落涩图特化内置而非标准默认
      const forkedNai = {
        ...newNaiPromptSet('我的涩图', BUILTIN_NAI_NSFW_ID),
        spec: 'CUSTOM-NSFW-SPEC',
        thinking: '',
      };
      settings.nai.promptSets = [...settings.nai.promptSets, forkedNai];
      activeNaiPlan().promptSetId = forkedNai.id;
      all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('CUSTOM-NSFW-SPEC');
      expect(all).toContain("【Pre-output Checklist｜Sensual & Explicit Focus】");

      // ComfyUI 电影镜头 + 涩图特化 + baseId 留空回落
      settings.defaultBackend = 'comfyui';
      state.preset.promptSetId = BUILTIN_COMFY_CINEMATIC_ID;
      all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('【ComfyUI Prompt Specification | Cinematic Shots】');
      expect(all).toContain('【Pre-output Checklist | Cinematic Shots】');

      state.preset.promptSetId = BUILTIN_COMFY_NSFW_ID;
      all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('【ComfyUI Prompt Specification | NSFW Specialization】');
      expect(all).toContain('Euphemisms are strictly forbidden');

      const forkedComfy = {
        ...newComfyPromptSet('illustration', '我的电影', BUILTIN_COMFY_CINEMATIC_ID),
        spec: '',
        thinking: 'CUSTOM-CINEMATIC-THINK',
      };
      settings.comfyui.promptSets = [...settings.comfyui.promptSets, forkedComfy];
      state.preset.promptSetId = forkedComfy.id;
      all = (await buildAutoTagMessages(context(), 1, options(), null)).map(m => m.content).join('\n');
      expect(all).toContain('【ComfyUI Prompt Specification | Cinematic Shots】');
      expect(all).toContain('CUSTOM-CINEMATIC-THINK');
    } finally {
      state.restore();
    }
  });

  it('出场角色策略:按 char-only / user-only / pair / group 动态注入点名与 POV 防穿帮条款', async () => {
    const state = snapshot();
    try {
      const ctx = context();
      ctx.name1 = '阿明';
      ctx.name2 = '小雪';

      // NAI char-only:点名玩家与主角色,三档 POV + 禁 characters[] 防穿帮
      settings.defaultBackend = 'nai';
      activeNaiPlan().model = 'nai-diffusion-5-full';
      activeNaiPlan().castMode = 'char-only';
      let contract = pick(await buildAutoTagMessages(ctx, 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("【Casting: characters only, excluding me】");
      expect(contract).toContain("player protagonist “阿明”");
      expect(contract).toContain("main character “小雪”");
      expect(contract).toContain('pov hands');
      expect(contract).toContain('pov crotch');
      expect(contract).toContain("Never create characters[] blocks for anyone outside the frame or only partially shown");
      expect(contract).toContain("Do not put unpaired source#/target# tags in the sole character block");
      expect(contract).not.toContain("if the checklist conflicts with the policy");
      expect(contract).toContain("does not affect registration in changes");

      // ComfyUI user-only:只画玩家,且防穿帮口径为单串人数 tag 而非 characters[]
      settings.defaultBackend = 'comfyui';
      state.preset.castMode = 'user-only';
      contract = pick(await buildAutoTagMessages(ctx, 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("【Casting: protagonist only, just me】");
      expect(contract).toContain("player protagonist “阿明”");
      expect(contract).toContain("Never include fixed appearance details for anyone outside the frame in tag");
      expect(contract).not.toContain("characters[] blocks");

      // pair & group
      state.preset.castMode = 'pair';
      contract = pick(await buildAutoTagMessages(ctx, 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("【Casting: favour two people together】");
      expect(contract).toContain("player protagonist “阿明”");
      expect(contract).toContain("main character “小雪”");

      state.preset.castMode = 'group';
      contract = pick(await buildAutoTagMessages(ctx, 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("【Casting: favour groups】");

      // 群聊时 groupId 非空:不硬贴 name2,提示非玩家角色
      ctx.groupId = 'grp_1';
      state.preset.castMode = 'char-only';
      contract = pick(await buildAutoTagMessages(ctx, 1, options(), null), CONTRACT_MARK);
      expect(contract).toContain("and other non-player characters present");
      expect(contract).not.toContain("main character “小雪”");
    } finally {
      state.restore();
    }
  });
});

# BaiBai Image — English

Illustrate story moments with ComfyUI or NovelAI. Keep permanent character appearances consistent, manage artist tags and reference images, edit prompts, and browse generated images and request history.

An English adaptation of [baibai-git/ST-BaiBai-Image](https://github.com/baibai-git/ST-BaiBai-Image). Original authors and public interfaces remain credited and compatible.

## Scene selection and editing

- Select passages to illustrate, with one image per scene group, and add illustrations while keeping existing images.
- Restore earlier prompts and their associated image results from **Prompt history**.
- Find character appearances through **Character Search**, including names containing spaces.
- Copy and paste labeled appearance profiles; edit the optional Bust field separately from Build.
- Use **Edit prompt only** to revise a draft with AI without sending story context. Review the result before applying it.

New controls and AI instructions use natural English. Names and saved-data keys are preserved. These features do not require NPC Codex. See the [scene-editing guide](docs/SCENE-EDITING.md) for details and source attribution.

## ComfyUI image controls

MOSS and MOSS Anime use [natural-language prompts](docs/MOSS-NL-TRIAL.md) by default. To generate spatially structured prompts, open **Backend → ComfyUI → Workflow**, choose a MOSS dialect and turn on **Native MOSS layout** for that workflow. Use a new scene or an AI scene rewrite to try it. Redraw keeps the saved prompt, including older prose.

Native mode keeps BaiBai's image positions and character updates. Each image's `nl` contains a MOSS object with `summary`, `items` and centered pixel boxes in top, left, bottom, right order. The planner receives the actual dimensions when a sampler is linked directly to a fixed empty latent, otherwise it uses the preset sizes. Check those sizes if your graph calculates its canvas elsewhere. Invalid layouts trigger the existing planner retry policy.

### G26.4 for MOSS Anime

G26.4 plans one visible moment per image. It sizes boxes from the pose, camera distance and canvas, keeps both hands on the intended object and locates contact between crossing objects. Set the art style and LoRAs in ComfyUI. For shared objects it places each grip inside both relevant boxes. For body contact it establishes which surfaces meet before choosing the viewpoint. The planner returns a short `beat` and one final `nl` per image, even with **Refine new scenes** enabled.

1. Choose **MOSS Anime**, **Native MOSS layout** and **Dialect defaults** in the selected ComfyUI workflow.
2. In **Custom prompts**, save the [specification](docs/G26.4/MOSS%20Anime%20Specification.txt) under **MOSS Anime Specification** and the [scene process](docs/G26.4/MOSS%20Anime-COT.txt) under **MOSS Anime Thought Chain**. Keep both G26 headers and all twelve numbered sections. The extension pairs each step with its matching instruction and adds the current canvas limits.
3. Generate a new scene. In **Request History**, check for `CURRENT BAIBAI IMAGE REQUEST`, the requested dimensions and a single final layout per image. The planner lists visible names in `tag`. BaiBai adds matching saved appearance tags for the workflow.

Installing this version preserves your custom prompts. Save both files to opt in. Dialect defaults apply to all workflows using the same dialect defaults. A workflow with a selected prompt set uses that set instead.

### Other native layouts and framing options

With **Native MOSS layout** enabled, turn on **Refine new scenes** to request a compact draft, a revised composition and a complete final layout in one planner response. The planner is instructed to silently check the scene against the story before each revision. This costs extra output tokens and may take longer. In **Request History**, open the automatic planner response to compare `draft`, `revision` and `nl`. Only `nl` supplies the rendered layout. A valid final layout still works if the model skips a draft. The normal retry policy still applies to request failures or invalid final layouts. Manual scene rewrites and redraws keep their existing behavior.

For group scenes, enable **Keep the full cast** under **Refine new scenes**. With G26.4 this emphasizes the essential participants and witnesses whose reactions matter in the chosen view. With the standard layout it asks the planner to show everyone present, including the player when involved, with a distinct place and action for each person. It uses the same planner request. Selecting **Focus on a gesture** turns group framing off and vice versa.

The planner corrects reversed box edges and clips overlapping boxes to the canvas locally. If a box has no visible area, it tries the corresponding revision or draft box while keeping the final caption. An unusable layout still follows your retry policy. For troubleshooting, open the failed request in **Request History** to inspect the rejected response before reloading the page. This history is held in memory.

For custom workflows, a single positive input using only `%nl%` or only `%prompt%` receives the complete native layout. To include character tags too, put both placeholders in one text field in the desired order, or route them through separate fields. BaiBai preserves the separator in a shared field and bypasses style prefixes in a directly connected **StringConcatenate**. Check **Request History** for the final text. Other custom nodes can still modify it downstream.

Under **Backend → Workflow**, custom API workflows show the image model, up to 12 editable LoRA slots with individual strengths, sampler, scheduler, steps, and CFG. Lists come from your connected ComfyUI server. You can also enter file names directly. Changes save to the selected workflow preset.

Standard LoRA loaders and rgthree LoRA stacks are supported, including negative strengths. Custom mode shows directly connected loaders in chain order and edits their existing slots. Extra slots and linked inputs remain available in Workflow JSON. For standard LoRA loaders, changing strength updates both model and CLIP strength. Simple mode starts with six visible slots and accepts additional LoRAs.

## Optional NPC Codex integration

When NPC Codex exposes `imageActors`, chat-image planning reads accepted appearance for the matching chat/message boundary. It overlays unlocked automatic profiles for that request only, preserves manual/global overrides, and rejects a changed appearance before saving a plan. Book and the existing render library remain the fallback for unavailable or ambiguous identities/history. No dossiers or stored image profiles are rewritten. For semantic models, enable the workflow's Natural language option and connect `%nl%` to its positive encoder; `%nl%`-only workflows are supported. NPC Codex portraits supply that same input. Seeds remain scene-specific and do not establish character identity.

## Install

In SillyTavern, open **Extensions → Install extension** and enter:

```text
https://github.com/fadust/ST-BaiBai-Image-English
```

Reload SillyTavern. Keep one copy of this extension enabled: the English fork uses the same settings and chat-data keys as upstream. Back up settings and chats before replacing an existing installation. A ZIP installation should be extracted into one folder under `public/scripts/extensions/third-party/`; built runtime files are already included.

## First use

Open the wand menu → BaiBai Image. Configure your image backend under Backend, then configure the text model under Settings. NanoGPT can plan prompts through its OpenAI-compatible text endpoint; actual images still use ComfyUI or NovelAI. Turn off automatic image generation to review planned prompts first.

Generated descriptions, summaries, explanations, and actions are requested in English. Proper names, quoted evidence, JSON keys, macros, IDs, and saved structures stay unchanged. Existing custom prompts remain yours; exact built-in prompts are migrated only where a matching legacy value can be identified safely.

## Development and verification

```sh
npm ci
npm test
npm run typecheck
npm run build
```

See [the full feature guide](GUIDE.md), [localization notes](LOCALIZATION.md), and [original Chinese documentation](README.zh-CN.md).

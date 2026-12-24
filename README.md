# BaiBai Image English

Turn a SillyTavern story into a photograph, illustration or comic page. A language model picks the moment and writes the image prompt. ComfyUI or NovelAI renders it. You can review the prompt between those steps.

**[Illustrated guide](docs/guide.md)** · [Character sheets](docs/guide.md#character-sheets) · [ComfyUI formats](docs/guide.md#choose-the-output) · [Troubleshooting](docs/guide.md#troubleshooting) · [中文原版说明](README.zh-CN.md)

![ComfyUI controls for an example Illustration workflow with a model, watercolor style, negative prompt, ink LoRA and sampling settings](docs/images/front.png)

*Example workflow in 0.6.0-rc.3. The controls you see depend on your ComfyUI nodes. The example model and LoRA names are fictional.*

## Install and try one scene

1. In SillyTavern **1.12.13 or later**, open **Extensions → Install extension** and paste the address below. Keep one BaiBai Image installation per profile.

   ```text
   https://github.com/fadust/ST-BaiBai-Image-English
   ```

2. Open **BaiBai Image** from the wand menu. In **Settings**, choose the planning connection. Under **Automatic image planning**, turn off **Generate images automatically** if you want to inspect the first prompt before paying for a render. The planner can still make billable requests.
3. In **Backend**, configure **NAI** for NovelAI or **ComfyUI** for a local or remote workflow. For ComfyUI, load an API-format workflow under **Connection & workflow JSON ↗**. For a basic tag workflow, put `%prompt%` in its positive text input, choose **Illustration**, then open the gear and select **Tags**.
4. Try a short scene with two clearly described characters. Check **Characters** for saved appearances and review the prompt on the message. Use **Apply and regenerate** in the prompt editor when ready to render.

## What changed in the English rebuild

| Release | What you can do |
| --- | --- |
| [0.6.0-rc.1](https://github.com/fadust/ST-BaiBai-Image-English/commit/258616760d12be5e913519a4857cb15490058887) | Switch between Realistic, Illustration and Comic with remembered settings. Adjust supported model, LoRA, style and sampling controls on the main panel. Save individual visual styles, preview edits and restore older prompts. |
| [0.6.0-rc.2](https://github.com/fadust/ST-BaiBai-Image-English/commit/13d1b3b70cdce62043ae65100febefb91a4148c2) | Keep character details with their owner in captions and prose. Deliver selected outputs to older single-input workflows. Catch missing required natural-language output before rendering. |
| [0.6.0-rc.3](https://github.com/fadust/ST-BaiBai-Image-English/commit/8e58fd06fd76937770fe28c9aba12aa8d04c167d) | When a structured single-image plan names someone without a profile, request the missing registration within the retry limit. [See the example and limits](docs/guide.md#missing-characters). |

## Upgrading

Back up your extension and SillyTavern profile first, especially if you edited the installed files. Update the English installation and reload SillyTavern. Review the selected workflow and its mode before starting automatic generation. Upgrading leaves existing chat records as they are. [Migration and update details](docs/guide.md#upgrading-and-rolling-back)

## Credits and development

This English fork builds on [BaiBai Image by 柏柏](https://github.com/baibai-git/ST-BaiBai-Image/tree/65350fa55077057fff80a38289641513ead2d11a). The [original Chinese guide](README.zh-CN.md) covers the upstream project. The illustrated guide describes the English release.

Use Node.js 22 and the pnpm version pinned in [package.json](package.json). Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test` and `pnpm build`. For code releases, commit the manifest and built dist files together. See the [public API](PUBLIC_API.md).

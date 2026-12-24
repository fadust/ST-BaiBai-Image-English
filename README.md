# BaiBai Image English

A SillyTavern companion for turning selected moments in a story into illustrations, photographs or comic pages. Based on [BaiBai Image by 柏柏](https://github.com/baibai-git/ST-BaiBai-Image/tree/65350fa55077057fff80a38289641513ead2d11a). See the [original Chinese guide](README.zh-CN.md) for upstream features.

## Getting started

1. In SillyTavern 1.12.13 or later, open Extensions → Install extension and enter `https://github.com/fadust/ST-BaiBai-Image-English`. Use one installation per profile. Back up the extension and profile before upgrading from a locally modified checkout.
2. Open BaiBai Image from the wand menu. In Backend, configure ComfyUI or NovelAI. In Settings choose the planning connection and review automatic planning and generation. Each service may charge for its own requests.
3. For ComfyUI, select a workflow and generation mode. The gear opens the mode's attached prompt set, paired checklist and output options. Edit a copy to preserve shared presets. Check the model, LoRAs, style, negative prompt and dimensions before generation.
4. Use an API-format workflow. Send tags through `%prompt%` and prose or structured scenes through `%nl%`. Use JSON and spatial boxes only with compatible nodes. Single-image boxes use normalized yxyx before conversion at delivery. Comic uses its own page format.
5. Check Characters for persistent appearances. Registration depends on the planner returning valid changes. An empty changes list creates no profiles. Book can provide story context without appearance data. Keep temporary outfits in scenes. Fandom identifies the character and work. Optional visual style belongs to the individual.
6. Inspect the plan and assembled request in Request History. Graph inspection follows supported paths and cannot resolve every external node. Review edits before regenerating an image.

## Upgrade notes for 0.6.0-rc.1

Realistic, Illustration and Comic retain separate choices per workflow. The earlier English dialect settings are archived locally on migration. The G26 prompt pair stays inactive. Back up settings separately before downgrading. A code rollback alone cannot undo profile edits made after upgrade.

Automatic installation is disabled. Upstream checks are informational. English updates require confirmation. The modification check covers the manifest and built JavaScript and CSS. Keep source changes in version control.

## Development

Use Node.js 22 and the pnpm version in package.json. Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test` and `pnpm build`. Commit the manifest and built dist files together. See [public API](PUBLIC_API.md).

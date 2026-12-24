# BaiBai Image English · Illustrated guide

[Install](../README.md#install-and-try-one-scene) · [Workflow](#configure-comfyui) · [Formats](#choose-the-output) · [Characters](#character-sheets) · [Missing profiles](#missing-characters) · [Editing](#change-one-image) · [Troubleshooting](#troubleshooting)

This guide follows **0.6.0-rc.3**. The screenshots show the English extension running offline with a fictional character and sample workflow. The release checks appear unavailable in the offline example.

## Plan first, render when ready

Suppose a story says *Mira hands Rowan a folded map on the ferry deck.* You want the moment both are holding it. Three parts of BaiBai Image control the result.

| Where | What belongs there | Ferry example |
| --- | --- | --- |
| Characters | Persistent identity | Mira has a black bob, freckles and amber eyes. |
| Scene prompt | The action, clothes and camera for this moment | Mira grips the left edge of the map. Rowan takes the right edge. The camera frames both hands. |
| Backend | How the workflow draws the scene | Watercolor, daylight, an ink LoRA and a landscape canvas. |

**Settings → Automatic image planning** lets you separate the two requests. With planning on and **Generate images automatically** off, the planner can choose a scene after a reply and leave the prompt for review. With both on, rendering can start immediately. A *floor* means a chat message. A minimum of zero lets the planner skip a message.

<details>
<summary>Show planning, image limits and the retry setting</summary>

![Settings showing the two automatic switches, recent context count, minimum and maximum images and one retry](images/settings.png)

</details>

The planner uses a language model. The renderer uses the image backend. Each service may charge separately. **Number of failed automatic retries** allows up to five more planner attempts after a failed or invalid response. Zero disables retries. A corrected plan can therefore cost more than a first-pass success.

## Configure ComfyUI

![Backend with Illustration selected and the model, style, negative, LoRA, sampler and dimensions together](images/front.png)

1. Open **Backend → ComfyUI → Connection & workflow JSON ↗**. Configure the server and import the workflow exported in API format. Use **Duplicate** before experimenting with a working setup.
2. Choose the workflow and a **Generation** mode. Each workflow remembers the attached prompt set and output choices by mode. Switching modes does not install a model or add missing nodes to a custom graph.
3. Use **Refresh lists** to fetch available models. The number beside a model identifies its node. If an expected control is missing, expand **Node mapping** and check which node provides it.
4. Set **Style / Global Positive** for the whole workflow and **Global Negative** for recurring exclusions. Keep the scene placeholders in the graph. In the example, every scene gets watercolor and daylight while the ferry and map change with the story.
5. Review LoRA strengths, sampler, scheduler, steps, CFG, portrait and landscape sizes, and orientation. The simple workflow offers 12 LoRA slots. A custom workflow exposes the slots detected in its graph, including supported rgthree loaders. The example has one.

| Mode | Use it for | Check before generating |
| --- | --- | --- |
| Realistic | A single photographic or cinematic frame | Camera guidance, lighting and the text format your model accepts |
| Illustration | A single drawn scene, including anime | Standard Illustration or a compatible MOSS set, then the output options below |
| Comic | A page with panels showing successive moments | A graph that accepts the Comic page layout through `%prompt%` |

**NovelAI users** can choose **NAI** instead. The English release retains upstream NovelAI artist management and precise references. The ComfyUI graph and placeholder instructions here apply only to ComfyUI.

## Choose the output

Open the **gear** beside Generation. **Attached prompt set** selects the instructions for the active mode. **Paired COT** is the accompanying planner checklist. **Camera guidance** is a place for framing preferences. Editing the instruction text here creates a workflow copy. Use **Prompt library** to edit a shared set.

![Illustration settings with Standard Illustration attached, Tags enabled, and the camera, prompt and paired checklist fields](images/gear.png)

Start with the input your graph already understands. The checkboxes decide what the planner produces. The placeholders decide where that output goes.

| What your graph expects | Enable | Text input |
| --- | --- | --- |
| Short tags | Tags | `%prompt%` |
| A descriptive paragraph | Natural language | `%nl%` |
| Tags and a paragraph | Tags + Natural language | `%prompt%` and `%nl%` |
| A structured scene | JSON, optionally Tags | JSON in `%nl%`, optional tags in `%prompt%` |
| A structured scene with spatial regions | JSON + BBOX, optionally Tags | Boxes travel inside the JSON |

Natural language and JSON share one slot. Selecting one replaces the other. BBOX requires JSON. Single-image boxes use normalized top, left, bottom, right coordinates before delivery conversion. Comic has its own page layout. Only enable boxes when the receiving nodes understand them.

**Older workflow with one placeholder?** With a single `%prompt%` or `%nl%`, RC2 can send both selected outputs together, tags first and the second output after a blank line. A plain text encoder still needs a format it understands. If your model only accepts tags, leave JSON off.

### Keep two people distinct

With MOSS, group each person's appearance, props and position together. Use established ages when known. For the ferry scene, a compact example is

```text
2 person, 1woman, 1man,
1woman, black bob, amber eyes, freckles, yellow coat, left, holding the left edge of a folded map,
1man, silver curls, brown eyes, navy jacket, right, holding the right edge of the same map,
passing the map between them, medium shot, ferry deck, morning light
```

For prose, describe the contact directly. *Mira and Rowan hold opposite edges of the same folded map at chest height.* With Tags and JSON together, **Separate character tags** lets you keep individual tags distinct from the shared description. A model can still misplace hands or blend styles. Check the generated prompt before adjusting the character sheet.

## Character sheets

![Global and chat character sections with an example global profile for Mira and a plus button for each library](images/sheet.png)

- **Global characters** are reusable across chats and maintained by you. Use this for a fixed design. A chat entry with the same name takes priority in its own chat.
- **Chat characters** belong to the current story. The planner can register characters and record permanent changes. Review their history if a later appearance seems wrong. Use **Promote to global** when a local design should be reusable.
- **BaiBai Book** can supply story roles and context. A role such as “ferry captain” gives no eye color. Sparse Book data should leave saved appearance details intact. A description on a SillyTavern card can inform planning even before an Image profile exists.

### Add or repair a profile

1. Open **Characters → Chat characters → +**. Enter the exact name used in the story. If you use **Paste appearance**, enter the name separately. Renaming a profile leaves earlier references unchanged.
2. Fill in hair and eyes first. Add details such as face, race or species, skin, build, bust and distinctive features where useful. Use **Signature outfit** for a recurring outfit. Keep a borrowed raincoat in the scene.
3. For an established fictional character, put the character and work in **Fan-work identity tag**. Leave it empty for an original character. **Visual Style** affects that individual in prose and structured captions. Leave it blank to inherit the workflow style. Only you can edit it.
4. Review and save. Use **Copy appearance** to reuse structured fields. The full tag string is a fallback when structured fields are blank. The natural-language appearance field can supply a sentence for prose references.

<details>
<summary>Show Mira’s appearance fields and individual style</summary>

![Global editor showing Mira’s freckles, black bob, amber eyes and manual fine ink and wash style](images/editor.png)

</details>

## Missing characters

**A name in an image plan and a saved appearance are separate records.** Before RC3 a scene could name Mira and Rowan while only Mira had a usable profile. The image could proceed with little detail for Rowan.

```mermaid
flowchart TD
    A[Named characters in a single-image JSON plan] --> B{All profiles accounted for?}
    B -->|Yes| C[Continue with the planned scene]
    B -->|No| D{Planner retries left?}
    D -->|Yes| E[Ask for missing profiles only]
    E --> F[Keep valid registrations and the original scene]
    F --> B
    D -->|No| G[Report missing names and stop this plan]
```

RC3 checks existing sheet names and valid new registrations. If Rowan is missing, the correction asks for Rowan, preserves known traits and requests completion of required hair and eye details. The planner must return a valid entry. Look for **registration correction** in **Request History**. If attempts run out, add the missing profile manually using the steps above.

This check applies to named characters in structured single-image JSON planning. It skips anonymous figures, tags-only or prose-only plans, Comic pages, NovelAI and individual image rewrites. It cannot detect someone the planner omitted from the scene altogether. Upgrading does not backfill old chats.

## Change one image

| Goal | Action |
| --- | --- |
| Change the crop without rereading the story | Open the image prompt editor. Enter a small instruction and choose **Edit prompt only**. |
| Fix the wrong story moment | Use **Scene correction** and **AI rewrite prompt**. This rereads the scene and character sheets. Try “Show the instant both hands still touch the map.” |
| Keep a correction for later | Compare the draft with **Saved prompt**, then choose **Apply**. |
| Render the revised prompt now | Choose **Apply and regenerate**. This starts an image request. |
| Return to an earlier result | Open **Prompt history** on that image, compare the changes and choose **Restore version**. The current version remains available to switch back. |

A prompt-only AI edit can still use a language-model request. Editing the draft and applying it are separate steps. For a permanent identity correction, edit the character sheet and then rewrite the relevant scene.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| One person looks generic | Compare the exact name in the scene with both character libraries. Check hair and eyes, then look for a registration correction. |
| No image appeared | Check the minimum image count and automatic generation switch. Look for a rejected plan or missing required prose in Request History. |
| Style or a character detail disappears | Compare the planner output with the assembled request. Check the active mode, placeholders and node mapping. The extension can trace supported paths to encoders. A custom node may change text beyond what the inspector can show. |
| A model or LoRA is missing | Check the selected server, refresh its lists and confirm the loader exists in the active graph. |
| A request disconnected | Check the ComfyUI queue and history before submitting again. The extension limits read retries and can recover identifiable proxy results. A lost response alone cannot tell you whether a job ran. |

**Request History** can include rejected planner responses for the current session and cache usage when the provider reports it. Inspect these before reloading. Remove private chat text, endpoints and credentials before sharing diagnostics.

## Upgrading and rolling back

The English rebuild uses [upstream commit 65350fa](https://github.com/baibai-git/ST-BaiBai-Image/tree/65350fa55077057fff80a38289641513ead2d11a) as its baseline. Earlier English users will find anime under Illustration and individual style under Characters. The former Character Search and NPC Codex tools are absent. Earlier English prompt settings are archived locally during migration. The older G26 pair stays inactive.

English updates require confirmation. The original upstream check is informational and never merges changes automatically. The local modification check covers the manifest and built JavaScript and CSS. Keep source changes in version control. For a downgrade, preserve the latest profile first. Restoring old extension files alone cannot reverse changes to saved settings or chats.

[Back to installation and release notes](../README.md)

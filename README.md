# 🧩 LoRA Discovery Hub

**A visual LoRA manager for ComfyUI.** Browse your local collection, build an ordered stack and recall the right LoRAs when you change checkpoints.

🇬🇧 English · 🇫🇷 Français · 🇪🇸 Español · 🇨🇳 简体中文 · 🇹🇼 繁體中文 · 🇯🇵 日本語 · 🇰🇷 한국어 · 🇷🇺 Русский

**[🇫🇷 Lire le guide en français](README.fr.md)** · **[☕ Support Light_x02 on Ko-fi](https://ko-fi.com/light_x02)** · [Changelog](CHANGELOG.md)

[![LoRA Discovery Hub in ComfyUI, with two enabled LoRAs on the left and the searchable thumbnail library on the right](assets/0475864034.png)](assets/0475864034.png)

## Install

**ComfyUI Manager** · Search for `lora-discovery-hub`, select the package by **lightx02**, and click **Install**. Restart ComfyUI and refresh your browser. You can also install it with `comfy node install lora-discovery-hub`.

**Manual installation with Git**

1. Open a terminal in your ComfyUI `custom_nodes` folder and run the command below.
2. Restart ComfyUI, then refresh the browser tab.
3. Double-click the canvas and search for **LoRA Discovery Hub**. The node also appears under **Lightx02 → Discovery Hub**.

```sh
git clone https://github.com/Light-x02/LoRA-Discovery-Hub.git
```

The node uses the LoRA folders already configured in ComfyUI, including `models/loras` and extra model paths. It uses ComfyUI’s built-in LoRA loader. To update a Git installation, run `git pull --ff-only` inside the cloned folder and restart ComfyUI.

## Your first workflow

1. Connect the checkpoint loader’s **MODEL** and **CLIP** outputs to the hub. Connect the hub’s **MODEL** to your sampler and its **CLIP** to your prompt encoders. With a model-only loader, you can leave **CLIP** disconnected or supply a separate text encoder.
2. Click a thumbnail in **Library**. The LoRA appears in **Active selection** on the left. Click **Enabled** to toggle it, or use **Solo** to audition one LoRA while keeping the rest of the stack.
3. Adjust its strength with the slider or type a value. **Linked** moves MODEL and CLIP together. Switch to **Separate** for independent values.
4. Queue your workflow. Enabled rows apply in their displayed order. Drag a row or use its arrows to change that order.

### Reading the strength slider

![LoRA strength slider showing the green recommended range, the round handle for the current weight and the gold marker for the recommended weight](assets/857460857069.png)

When the author provides both a minimum and a maximum weight on Civitai, the **green band** on the MODEL slider spans that range. The **gold vertical line** marks the author’s recommended weight when available. The **round handle** shows the weight you have selected. These guides also appear when MODEL and CLIP are linked.

If the author leaves any of these values out, open **Details → My recommended weights**, enter the missing values under **Minimum**, **Recommended** or **Maximum**, then click **Save my settings**.

### Connections

| Connection | What it carries |
| --- | --- |
| **MODEL** in → **MODEL** out | The diffusion model with the selected LoRAs applied. |
| **CLIP** in → **CLIP** out | The optional text encoder with its own LoRA strengths. |
| **trigger_words** out · string | Trigger words from the applied stack, deduplicated in loading order. Connect to the LoRA trigger input on **Prompt Studio**. |
| **applied_loras** out · JSON string | Files actually applied, in order, with SHA-256, effective MODEL and CLIP strengths, and the Civitai version ID when known. Connect to the applied-LoRAs input on **Export Studio**. |

Prompt Studio and Export Studio are optional and belong to [ComfyUI Lightx02 Image Studio](https://github.com/Light-x02/ComfyUI-Lightx02-Image-Studio).

## Working with a large library

Use the folder, name, model family, tags and favorites filters together. Drag the divider to give either column more room. The library footer lets you change thumbnail size, choose how many LoRAs appear per page and move between pages. **Hide thumbnails** releases the gallery previews while your selected LoRAs remain available for generation. The interface follows the ComfyUI language setting and falls back to English.

<details>
<summary><strong>LoRA details, covers and Civitai sync</strong></summary>

Click **Details** on a card to inspect its family, tags, trigger words and any published strength recommendations. Set your own minimum, recommended and maximum values under **My recommended weights**. Clear an individual field to use Civitai’s value again. **My strength** sets your preferred starting weight for that LoRA. You can also choose a local cover or select an image from the Civitai gallery.

Use the sync icon at the bottom right of a card to look up that specific file on Civitai by its SHA-256 fingerprint. **Sync folder** fills in missing details and covers for the selected folder and its subfolders. Follow the counts and warnings in the library footer. You can stop a batch after the current file, or dismiss its completion message with **×**. The completion message also clears after 15 seconds.

LoRAs stay on your machine. A file absent from Civitai can still be selected and used locally. Some authors publish no weight guidance or preview images. You can supply these yourself.

</details>

<details>
<summary><strong>Model profiles, automatic selection and combinations</strong></summary>

Use **Combinations** to save an ordered stack under a name and load it on demand. Use **Model profiles** when a stack belongs to a particular checkpoint or family.

1. Connect the model loader and prepare the active selection.
2. In **Model profiles**, choose **Exact model file** or **Family**, then **Save**.
3. Enable **Auto** and change the upstream checkpoint. An exact match takes precedence over a family match. Pin rows you want to carry across profiles. With no matching profile, only the pinned rows carry over.
4. Turn **Auto** off to return to your manual selection.

The active profile can travel with the saved workflow. Use **Additional profiles to include in the workflow** to choose other profiles to share. Recipients need the corresponding LoRA files on their own machine.

</details>

<details>
<summary><strong>Backups, moved files and troubleshooting</strong></summary>

Personal settings live in `Documents/Comfyui Light_x02/LoRA Discovery Hub/` on the computer running ComfyUI. Back up the entire folder with ComfyUI closed to preserve covers, card settings, profiles, combinations and the fingerprint index. The extension respects redirected Windows Documents folders and the Linux XDG Documents setting. On multi-user installations, card data and combinations are separated by ComfyUI user.

- **A file was renamed or moved.** Keep it in a configured LoRA folder and click **Refresh**. A saved SHA-256 fingerprint lets the hub recover the same file. If several files have used the same name and the original identity is ambiguous, select the intended file again.
- **A recommendation is missing.** Open **Details**, sync the card or enter your own weights.
- **A LoRA is missing from the export.** Check Solo, the enabled state, the connected encoder and both strengths. The output lists rows that actually patched the model or encoder. A row set to zero on both has no effect.
- **The node is missing after installation.** Check that `__init__.py` is directly inside `custom_nodes/LoRA-Discovery-Hub`, restart ComfyUI and review its startup log for import errors.

</details>

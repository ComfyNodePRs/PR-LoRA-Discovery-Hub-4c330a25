import { t, loadComfyLocale, useComfyLocale, weightText } from "./i18n.js";
import { app } from "../../scripts/app.js";
import { createCovers, createLibrary, labelOf } from "./library.js";
import { installCombinations } from "./combinations.js";
import { installProfiles } from "./profiles.js";
import { selectionFiles } from "./files.js";

const sheet = document.createElement("link");
sheet.rel = "stylesheet";
sheet.href = new URL("./hub.css", import.meta.url).href;
document.head.append(sheet);

function button(text, title, action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.title = b.ariaLabel = title;
    b.onclick = action;
    return b;
}

function installCanvasNavigation(root, rowsEl) {
    const vueNodes = () => app.ui.settings.getSettingValue("Comfy.VueNodes.Enabled");
    // Nodes 2.0 captures the wheel before it reaches DOM widgets.
    const wheel = event => {
        if (!vueNodes() || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !event.deltaY) return;
        const path = event.composedPath();
        if (path.includes(root) && path.some(el => (el === root || el === rowsEl || el.matches?.(".ldh-grid,.ldh-sidebar,.ldh-library,.ldh-sheet,.ldh-sync-issues ul"))
            && el.scrollHeight > el.clientHeight)) event.stopPropagation();
    };
    const release = () => document.removeEventListener("wheel", wheel, true);
    root.onpointerenter = () => document.addEventListener("wheel", wheel, {capture:true, passive:true});
    root.onpointerleave = release;
    root.addEventListener("wheel", e => {
        if (vueNodes() || e.target.closest("dialog[open]")) return;
        e.stopPropagation();
        if (e.altKey && !e.ctrlKey && !e.metaKey) return; // Scroll the widget itself.
        app.canvas.processMouseWheel(e);
    }, {capture:true, passive:false});

    // Classic DOM widgets are siblings of the canvas. Capture the drag even when it leaves this node.
    let pan = null;
    root.addEventListener("pointerdown", e => {
        if (e.button !== 1 || vueNodes() || !app.canvas.allow_dragcanvas || e.target.closest("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        root.setPointerCapture(e.pointerId);
        pan = {id:e.pointerId, x:e.clientX, y:e.clientY};
    }, true);
    root.addEventListener("pointermove", e => {
        if (pan?.id !== e.pointerId || !(e.buttons & 4)) return;
        e.stopPropagation();
        app.canvas.ds.mouseDrag(e.clientX - pan.x, e.clientY - pan.y);
        pan.x = e.clientX; pan.y = e.clientY;
        app.canvas.setDirty(true, true);
    }, true);
    const endPan = e => { if (pan?.id === e.pointerId) pan = null; };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) root.addEventListener(type, endPan, true);
    root.addEventListener("auxclick", e => {
        if (e.button === 1 && !vueNodes() && !e.target.closest("dialog[open]")) e.preventDefault();
    });
    return () => {
        release();
        if (pan && root.hasPointerCapture(pan.id)) root.releasePointerCapture(pan.id);
        pan = null;
    };
}

function install(node) {
    node.properties ??= {};
    const data = node.widgets.find(w => w.name === "selection");
    data.hidden = true;
    data.computeSize = () => [0, -4];
    const initial = JSON.parse(data.value);
    let stack = {rows:initial.rows, solo:initial.solo ?? null};
    const defaults = {folder:"", search:"", family:"", tags:[], favorites:false, tileSize:126, page:0};
    node.properties.loraHub = {...defaults, ...node.properties.loraHub};
    const prefs = () => node.properties.loraHub;
    const root = document.createElement("div");
    root.className = "ldh";
    root.lang = useComfyLocale(app);
    const supportLabel = t("Soutenir Light_x02 sur Ko-fi");
    root.innerHTML = `
      <header class="ldh-bar"><strong class="ldh-brand"><i aria-hidden="true"><b></b><b></b><b></b></i>LoRA Discovery Hub</strong>
        <a class="ldh-support" href="https://ko-fi.com/light_x02" target="_blank" rel="noopener noreferrer"
          draggable="false" title="${supportLabel}" aria-label="${supportLabel}"><span aria-hidden="true">☕︎</span> Ko-fi</a>
        <button type="button" class="ldh-refresh">${t("Actualiser")}</button></header>
      <div class="ldh-columns"><div class="ldh-sidebar">
      <section class="ldh-selection"><h3 class="ldh-heading ldh-selection-title"></h3>
        <div class="ldh-rows"></div></section>
      <details class="ldh-profiles"><summary class="ldh-profile-summary">${t("Profils par modèle")}</summary>
        <div class="ldh-profile-body"><div class="ldh-profile-line"><button type="button" class="ldh-auto" aria-pressed="false"
          title="${t("Activer les profils automatiques du modèle connecté")}">${t("Auto OFF")}</button><span class="ldh-profile-state">${t("Modèle non identifié")}</span></div>
        <div class="ldh-profile-line"><select aria-label="${t("Cible du profil")}"><option value="exact">${t("Fichier exact")}</option><option value="family">${t("Famille")}</option></select>
        <button type="button" class="ldh-profile-save" disabled>${t("Enregistrer")}</button><button type="button" class="ldh-profile-load" disabled>${t("Charger")}</button>
        <button type="button" class="ldh-profile-remove" disabled>${t("Supprimer")}</button></div>
        <details class="ldh-sharing" hidden><summary>${t("Autres profils à inclure dans le workflow")}</summary><div></div></details>
        <output role="status"></output></div></details>
      <details class="ldh-mixes"><summary>${t("Combinaisons")}</summary><div class="ldh-mix-fields">
        <div><select aria-label="${t("Combinaison enregistrée")}"></select><button type="button" class="ldh-load" disabled>${t("Charger")}</button></div>
        <form><input aria-label="${t("Nom de la combinaison")}" placeholder="${t("Nom de la combinaison")}" maxlength="64" required><button>${t("Enregistrer")}</button></form></div></details></div>
      <button type="button" class="ldh-divider" role="separator" aria-orientation="vertical" aria-label="${t("Largeur de la sélection")}"
        title="${t("Glisser pour répartir la largeur entre la sélection et la bibliothèque")}"></button>
      <section class="ldh-library"><div class="ldh-heading"><h3>${t("Bibliothèque")}</h3>
        <button type="button" class="ldh-gallery-toggle">${t("Masquer les vignettes")}</button></div>
        <div class="ldh-body"><div class="ldh-filters"><label>${t("Dossier")}<select class="ldh-folder"><option value="">${t("Tous les dossiers")}</option></select></label>
        <label>${t("Rechercher")}<input class="ldh-search" type="search" placeholder="${t("Nom du LoRA…")}" autocomplete="off"></label></div>
        <div class="ldh-classify"><select class="ldh-family" aria-label="${t("Filtrer par famille")}"><option value="">${t("Toutes les familles")}</option></select>
        <select class="ldh-tag" aria-label="${t("Ajouter un filtre par tag")}"><option value="">${t("Filtrer par tag…")}</option></select>
        <button type="button" class="ldh-favorites" aria-pressed="false">${t("★ Favoris")}</button>
        <button type="button" class="ldh-sync-folder" title="${t("Synchroniser les fiches ou couvertures manquantes de ce dossier et de ses sous-dossiers")}">${t("Synchroniser le dossier")}</button>
        <div class="ldh-tag-list" hidden></div></div>
        <div class="ldh-grid"></div><footer><div class="ldh-footer-status"><span class="ldh-results"></span>
        <div class="ldh-sync-feedback" hidden><div class="ldh-sync-heading"><output role="status" aria-label="${t("Synchronisation Civitai")}"></output>
        <button type="button" class="ldh-sync-dismiss" aria-label="${t("Fermer le message de synchronisation")}" title="${t("Fermer le message")}">×</button></div>
        <progress aria-label="${t("Progression de la synchronisation")}" hidden></progress>
        <details class="ldh-sync-issues" hidden><summary>${t("Détails de la synchronisation")}</summary><ul></ul></details></div></div>
        <label class="ldh-size-label">${t("Vignettes")} <input type="range" class="ldh-tile-size" aria-label="${t("Taille des vignettes")}"
          min="96" max="232" step="1" value="126"><span class="ldh-size-value" aria-hidden="true"></span></label>
        <label class="ldh-size-label">${t("LoRA par page")} <input class="ldh-page-size" type="number" min="1" step="1" value="24"></label>
        <nav aria-label="${t("Pages de la bibliothèque")}">
        <button type="button" class="ldh-prev" aria-label="${t("Page précédente")}">‹</button><span class="ldh-page"></span>
        <button type="button" class="ldh-next" aria-label="${t("Page suivante")}">›</button></nav></footer></div></section></div>
      <output class="ldh-message" aria-live="polite" hidden></output>`;
    const $ = sel => root.querySelector(sel);
    const rowsEl = $(".ldh-rows");
    const message = $(".ldh-message");
    const selectionTitle = $(".ldh-selection-title");
    const rowCovers = createCovers();
    const columns = $(".ldh-columns"), sidebar = $(".ldh-sidebar"), divider = $(".ldh-divider");
    const setSplit = percent => columns.style.setProperty("--ldh-sidebar-width", percent + "%");
    function saveSplit() {
        prefs().sidebarPercent = 100 * sidebar.offsetWidth / columns.clientWidth;
        setSplit(prefs().sidebarPercent);
        divider.setAttribute("aria-valuenow", Math.round(prefs().sidebarPercent));
    }
    let splitDrag = null;
    divider.onpointerdown = e => {
        if (e.button !== 0 || splitDrag) return;
        e.preventDefault();
        divider.focus({preventScroll:true});
        divider.setPointerCapture(e.pointerId);
        splitDrag = {id:e.pointerId, x:e.clientX, width:sidebar.getBoundingClientRect().width, moved:false};
        divider.classList.add("ldh-dragging");
        document.addEventListener("pointermove", moveSplit, true);
        document.addEventListener("pointerup", endSplit, true);
        document.addEventListener("pointercancel", endSplit, true);
    };
    function moveSplit(e) {
        if (splitDrag?.id !== e.pointerId || (e.clientX === splitDrag.x && !splitDrag.moved)) return;
        if (!splitDrag.moved) { node.graph?.beforeChange(); splitDrag.moved = true; }
        const width = columns.getBoundingClientRect().width;
        if (width) setSplit(100 * (splitDrag.width + e.clientX - splitDrag.x) / width);
        e.stopPropagation();
    }
    const finishSplit = () => {
        if (!splitDrag) return;
        const {id, moved} = splitDrag;
        splitDrag = null;
        document.removeEventListener("pointermove", moveSplit, true);
        document.removeEventListener("pointerup", endSplit, true);
        document.removeEventListener("pointercancel", endSplit, true);
        if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
        divider.classList.remove("ldh-dragging");
        if (moved) {
            if (divider.offsetWidth && columns.clientWidth) saveSplit();
            node.graph?.afterChange();
        }
    };
    function endSplit(e) {
        if (splitDrag?.id === e.pointerId) finishSplit();
    }
    divider.onlostpointercapture = endSplit;
    divider.onfocus = () => divider.setAttribute("aria-valuenow", Math.round(100 * sidebar.offsetWidth / columns.clientWidth));
    divider.onkeydown = e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault(); e.stopPropagation();
        node.graph?.beforeChange();
        setSplit(100 * sidebar.offsetWidth / columns.clientWidth + (e.key === "ArrowLeft" ? -2 : 2));
        saveSplit(); node.graph?.afterChange();
    };
    const tileSize = $(".ldh-tile-size");
    const sizeValue = $(".ldh-size-value");
    const showTileSize = () => {
        const value = tileSize.value + " px";
        root.style.setProperty("--ldh-tile-width", tileSize.value + "px");
        sizeValue.textContent = value;
        tileSize.setAttribute("aria-valuetext", value);
    };
    let sizing = false;
    tileSize.oninput = () => {
        if (!sizing) { node.graph?.beforeChange(); sizing = true; }
        prefs().tileSize = tileSize.valueAsNumber;
        showTileSize();
    };
    tileSize.onchange = tileSize.onblur = () => {
        if (sizing) { sizing = false; node.graph?.afterChange(); }
    };
    const report = text => { message.textContent = text; message.hidden = !text; };
    const save = () => { data.value = JSON.stringify(profiles.pack(stack)); node.setDirtyCanvas(true, false); };
    const total = () => stack.solo ? 1 : stack.rows.filter(r => r.enabled).length;
    const files = selectionFiles();
    const fileInfo = new WeakMap();
    const library = createLibrary(root, {
        preferences: prefs, selected: name => stack.rows.some(r => r.name === name),
        setGalleryHidden: hidden => {
            node.graph?.beforeChange();
            prefs().galleryHidden = hidden;
            node.graph?.afterChange();
        },
        setPagination: (pageSize, page) => {
            node.graph?.beforeChange();
            Object.assign(prefs(), {pageSize, page});
            node.graph?.afterChange();
        },
        toggle, updated: () => { files.clear(); updateFiles(); renderRows(); profiles.catalogUpdated(); }, report,
    });
    const triggers = row => row.triggers ?? fileInfo.get(row)?.triggers ?? library.get(row.name)?.triggers ?? [];
    async function identify(current, all = false) {
        const rows = current.rows.filter(row => all || (current.solo ? row.name === current.solo : row.enabled !== false));
        const found = await files.lookup(rows);
        let changed = false, redraw = false;
        rows.forEach((row, i) => {
            const file = found[i];
            if (!file) {
                if (fileInfo.get(row) !== null) redraw = true;
                fileInfo.set(row, null);
                return;
            }
            if (fileInfo.get(row) === null || file.name !== row.name) redraw = true;
            fileInfo.set(row, file);
            if (row.name === file.name && row.sha256 === file.sha256 && row.size === file.size) return;
            if (current.solo === row.name) current.solo = file.name;
            Object.assign(row, {name:file.name, sha256:file.sha256, size:file.size});
            delete row.current;
            changed = true;
        });
        if (stack === current) {
            if (changed) save();
            if (redraw) { renderRows(); library.markSelection(); }
        }
    }
    function updateFiles() { identify(stack).catch(e => report(e.message)); }
    async function snapshot(all = true) {
        const current = stack;
        await identify(current, all);
        return {solo:current.solo, rows:current.rows.map(row => ({...row, triggers:triggers(row),
            versionId:fileInfo.get(row)?.versionId ?? library.get(row.name)?.versionId ?? row.versionId ?? null}))};
    }
    const profiles = installProfiles(root, node, {stack:() => stack, snapshot, save, catalogReady:library.hasLoaded,
        apply:next => change(() => { stack = next; })});
    profiles.restore(initial.auto);
    data.serializeValue = async () => { await profiles.prepare(); return JSON.stringify(profiles.pack(await snapshot(false))); };

    function change(action) {
        node.graph?.beforeChange();
        action();
        save();
        updateFiles();
        renderRows();
        library.markSelection();
        node.graph?.afterChange();
    }
    function toggle(name) {
        change(() => {
            const i = stack.rows.findIndex(row => row.name === name);
            if (i < 0) {
                const item = library.get(name);
                stack.rows.push({name, current:true, enabled:true, strength:item?.strength ?? item?.weights?.recommended ?? 1});
            }
            else {
                stack.rows.splice(i, 1);
                if (stack.solo === name) stack.solo = null;
            }
        });
    }
    function move(from, to) {
        if (to < 0 || from === to || to >= stack.rows.length) return;
        change(() => stack.rows.splice(to, 0, stack.rows.splice(from, 1)[0]));
    }

    function weight(row, key, title) {
        const label = document.createElement("div");
        label.className = "ldh-weight";
        const caption = document.createElement("span");
        caption.textContent = title;
        const slider = document.createElement("input"), number = document.createElement("input");
        const rail = document.createElement("div"), track = document.createElement("span");
        rail.className = "ldh-weight-slider"; track.className = "ldh-weight-track";
        track.setAttribute("aria-hidden", "true");
        rail.append(track, slider);
        slider.type = "range"; slider.step = "0.01";
        number.type = "number"; number.step = "any";
        slider.setAttribute("aria-label", title + " · " + labelOf(row.name));
        number.setAttribute("aria-label", t("Valeur {title} · {name}", {title, name:labelOf(row.name)}));
        const bounds = key === "strength" ? library.get(row.name)?.weights : null;
        const hasRange = Number.isFinite(bounds?.min) && Number.isFinite(bounds?.max) && bounds.min <= bounds.max;
        const recommended = bounds?.recommended;
        const hasMarker = Number.isFinite(recommended);
        track.classList.toggle("ldh-guided", hasRange);
        track.classList.toggle("ldh-recommended", hasMarker);
        const hints = [];
        if (hasRange) hints.push(t("Plage conseillée de {min} à {max}", {min:weightText(bounds.min), max:weightText(bounds.max)}));
        if (hasMarker) hints.push(t("Trait doré · poids conseillé {weight}", {weight:weightText(recommended)}));
        if (hints.length) {
            slider.title = hints.join(" · ");
            slider.setAttribute("aria-description", slider.title);
        }
        const setRange = value => {
            const min = Math.min(-2, Math.floor(value), bounds?.min ?? 0, hasMarker ? recommended : 0);
            const max = Math.max(2, Math.ceil(value), bounds?.max ?? 0, hasMarker ? recommended : 0);
            slider.min = min; slider.max = max;
            const percent = n => 100 * (n - min) / (max - min) + "%";
            if (hasRange) {
                track.style.setProperty("--low", percent(bounds.min));
                track.style.setProperty("--high", percent(bounds.max));
            }
            if (hasMarker) track.style.setProperty("--recommended", percent(recommended));
            slider.value = value;
        };
        setRange(row[key]);
        number.value = row[key];
        let editing = false;
        const finish = () => {
            number.value = row[key];
            if (editing) { editing = false; node.graph?.afterChange(); }
        };
        for (const field of [slider, number]) {
            field.oninput = () => {
                const value = field.valueAsNumber;
                if (!Number.isFinite(value)) return;
                if (!editing) { node.graph?.beforeChange(); editing = true; }
                row[key] = value;
                if (field === slider) number.value = value;
                else setRange(value);
                save();
            };
            field.onchange = field.onblur = finish;
        }
        label.append(caption, rail, number);
        return label;
    }

    let dragged = null;
    function renderRows() {
        selectionTitle.textContent = t("Sélection active") + " · " + total() + " / " + stack.rows.length;
        rowCovers.clear();
        rowsEl.replaceChildren();
        if (!stack.rows.length) {
            const hint = document.createElement("p");
            hint.className = "ldh-empty"; hint.textContent = t("Clique sur une vignette pour ajouter un LoRA.");
            rowsEl.append(hint);
        }
        stack.rows.forEach((row, i) => {
            const el = document.createElement("div");
            el.className = "ldh-row";
            const active = stack.solo ? stack.solo === row.name : row.enabled;
            el.dataset.active = String(active);
            const top = document.createElement("div"); top.className = "ldh-row-top";
            const grip = document.createElement("span");
            grip.className = "ldh-grip"; grip.textContent = "⠿"; grip.title = t("Glisser pour déplacer"); grip.draggable = true;
            grip.ondragstart = event => {
                dragged = row; event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", row.name); event.stopPropagation();
            };
            grip.ondragend = () => { dragged = null; };
            el.ondragover = event => { if (dragged) { event.preventDefault(); event.stopPropagation(); } };
            el.ondrop = event => {
                if (!dragged) return;
                event.preventDefault(); event.stopPropagation();
                const from = stack.rows.indexOf(dragged); dragged = null;
                if (from >= 0) move(from, i);
            };
            const enabled = button(row.enabled ? t("Activé") : t("Désactivé"), t(stack.solo ? "Activer ou désactiver {name} hors mode solo" : "Activer ou désactiver {name}", {name:row.name}), () => change(() => { row.enabled = !row.enabled; }));
            enabled.setAttribute("aria-pressed", String(row.enabled)); enabled.className = "ldh-enable";
            const name = document.createElement("strong");
            name.className = "ldh-name"; name.title = row.name; name.textContent = labelOf(row.name);
            const item = library.get(row.name);
            if (library.hasLoaded() && (!item || fileInfo.get(row) === null)) {
                name.textContent += " · " + (item && row.sha256 ? t("empreinte différente") : t("introuvable"));
                name.classList.add("ldh-missing");
            }
            const solo = button(stack.solo === row.name ? t("Solo actif") : t("Solo"), t("Isoler {name}", {name:row.name}), () => change(() => { stack.solo = stack.solo === row.name ? null : row.name; }));
            solo.className = "ldh-solo";
            solo.setAttribute("aria-pressed", String(stack.solo === row.name));
            const pin = button("📌", t("Épingler ou désépingler {name}", {name:row.name}), () => change(() => {
                if (row.pinned) delete row.pinned; else row.pinned = true;
            }));
            pin.setAttribute("aria-pressed", String(!!row.pinned));
            pin.className = "ldh-pin";
            const up = button("↑", t("Monter"), () => move(i, i-1)), down = button("↓", t("Descendre"), () => move(i, i+1));
            up.disabled = !i; down.disabled = i === stack.rows.length-1;
            const remove = button("×", t("Retirer {name}", {name:row.name}), () => toggle(row.name));
            const actions = document.createElement("div"); actions.className = "ldh-row-actions";
            actions.append(enabled, solo, pin, up, down, remove);
            top.append(grip, rowCovers.cover(item), name, actions);
            const controls = document.createElement("div"); controls.className = "ldh-weights";
            const linked = row.clipStrength === undefined;
            const link = button(linked ? t("Liées") : t("Séparées"), t("Lier ou séparer les forces MODEL et CLIP"), () => change(() => {
                if (linked) row.clipStrength = row.strength;
                else delete row.clipStrength;
            }));
            link.setAttribute("aria-pressed", String(linked));
            controls.append(weight(row, "strength", linked ? "MODEL + CLIP" : "MODEL"));
            if (!linked) controls.append(weight(row, "clipStrength", "CLIP"));
            controls.append(link);
            const words = document.createElement("details"), summary = document.createElement("summary");
            words.className = "ldh-row-words"; summary.textContent = t("Mots déclencheurs");
            const field = document.createElement("input");
            field.setAttribute("aria-label", t("Mots déclencheurs") + " · " + labelOf(row.name));
            field.placeholder = t("Séparés par des virgules");
            field.value = triggers(row).join(", ");
            let editingWords = false;
            field.oninput = () => {
                if (!editingWords) { node.graph?.beforeChange(); editingWords = true; }
                row.triggers = field.value.split(",").map(s => s.trim()).filter(Boolean);
                save();
            };
            field.onchange = field.onblur = () => {
                if (editingWords) { editingWords = false; node.graph?.afterChange(); }
            };
            words.append(summary, field);
            el.append(top, controls, words); rowsEl.append(el);
        });
    }

    function renderPanels() {
        if (Number.isFinite(prefs().sidebarPercent)) setSplit(prefs().sidebarPercent);
        else columns.style.removeProperty("--ldh-sidebar-width");
        const savedSize = prefs().tileSize;
        const legacySizes = {small:96, medium:126, large:176, xlarge:232};
        tileSize.value = Number.isFinite(savedSize) ? savedSize : legacySizes[savedSize] ?? defaults.tileSize;
        showTileSize();
        renderRows(); library.render();
    }
    installCombinations(root, () => snapshot(), saved => {
        if (!Array.isArray(saved?.rows) || !saved.rows.every(r => typeof r?.name === "string" &&
            typeof r.enabled === "boolean" && Number.isFinite(r.strength) &&
            (r.clipStrength === undefined || Number.isFinite(r.clipStrength))) ||
            (saved.solo != null && !saved.rows.some(r => r.name === saved.solo)))
            throw new Error(t("Cette combinaison contient une sélection invalide."));
        change(() => { stack = {rows:saved.rows, solo:saved.solo ?? null}; });
    }, report);

    const cleanupNavigation = installCanvasNavigation(root, rowsEl);
    for (const type of ["pointerdown", "mousedown", "click", "dblclick"]) {
        root.addEventListener(type, e => { if (!e.button && e.target.closest("a[href],button,input,select,summary,[draggable]")) e.stopPropagation(); });
    }
    for (const type of ["keydown", "keyup"]) {
        root.addEventListener(type, e => {
            if (!e.target.closest("a[href],button,input,select,summary")) return;
            if (e.ctrlKey || e.metaKey) {
                if (!e.target.matches("input") || !["a","c","v","x","y","z"].includes(e.key.toLowerCase())) return;
            }
            e.stopPropagation();
        });
    }
    const dom = node.addDOMWidget("lora_library", "div", root, {serialize:false, hideOnZoom:false, getMinHeight:() => 100});
    dom.serialize = false;
    node.color = "#19262a"; node.bgcolor = "#11171b"; node.boxcolor = "#8edacb";
    node.setSize([1040, 660]);
    const configure = node.onConfigure, removed = node.onRemoved, added = node.onAdded, executed = node.onExecuted;
    node.onConfigure = function(info) {
        configure?.call(this, info);
        const restored = JSON.parse(data.value);
        stack = {rows:restored.rows, solo:restored.solo ?? null};
        profiles.restore(restored.auto);
        if (restored.auto) save();
        if (library.hasLoaded()) updateFiles();
        const {libraryOpen, selectionOpen, expandedHeight, ...saved} = node.properties.loraHub || {};
        node.properties.loraHub = {...defaults, galleryHidden:libraryOpen === false, ...saved};
        if (libraryOpen === false && Number.isFinite(expandedHeight) && expandedHeight > node.size[1]) {
            node.setSize([node.size[0], expandedHeight]);
        }
        renderPanels();
    };
    node.onExecuted = function(message) {
        executed?.call(this, message);
        profiles.executed(message?.ldh_model?.[0], message?.ldh_family?.[0]);
    };
    node.onRemoved = function(...args) { finishSplit(); rowCovers.clear(); cleanupNavigation(); profiles.stop(); library.cancel(); return removed?.apply(this,args); };
    node.onAdded = function(...args) { const result = added?.apply(this,args); library.reload(); profiles.start(); return result; };
    renderPanels();
}

app.registerExtension({
    name: "Lightx02.LoRADiscoveryHub",
    beforeConfigureGraph() { return loadComfyLocale(app); },
    async beforeRegisterNodeDef(type, definition) {
        if (definition.name !== "LoRADiscoveryHub") return;
        await loadComfyLocale(app);
        const created = type.prototype.onNodeCreated;
        type.prototype.onNodeCreated = function(...args) {
            const result = created?.apply(this,args);
            install(this);
            return result;
        };
    },
});

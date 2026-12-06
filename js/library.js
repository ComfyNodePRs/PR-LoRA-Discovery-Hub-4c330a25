import { t, familyLabel, serverMessage, weightText } from "./i18n.js";
import { api } from "../../scripts/api.js";
import { cardRequest, createCardDialog, post, SYNC_NOTICE_MS, urlFor } from "./card.js";

export const basename = name => name.split("/").pop();
const folderOf = name => name.slice(0, Math.max(0, name.lastIndexOf("/")));
export const labelOf = name => basename(name).replace(/\.[^.]+$/, "");

function loadCover(box, item) {
    const video = !item.coverId && /\.(webm|mp4)$/i.test(item.preview);
    const media = document.createElement(video ? "video" : "img");
    if (video) {
        media.muted = true;
        media.playsInline = true;
        media.preload = "metadata";
    } else {
        media.alt = "";
        media.decoding = "async";
    }
    let url = null, controller = null;
    const releaseURL = () => {
        if (url) URL.revokeObjectURL(url);
        url = null;
    };
    media.onerror = () => { releaseURL(); media.remove(); };
    box.append(media);
    if (item.coverId) {
        controller = new AbortController();
        const {signal} = controller;
        api.fetchApi(urlFor("cover", item.name) + "&rev=" + encodeURIComponent(item.coverId), {signal})
            .then(async response => {
                if (!response.ok) throw new Error();
                const blob = await response.blob();
                if (signal.aborted) return;
                media.onload = releaseURL;
                url = URL.createObjectURL(blob);
                media.src = url;
            }).catch(() => media.remove());
    } else {
        media.src = api.apiURL("/lora-discovery-hub/preview?" + new URLSearchParams({name:item.name, suffix:item.preview}));
    }
    return () => {
        controller?.abort();
        media.onload = media.onerror = null;
        media.removeAttribute("src");
        if (video) media.load();
        media.remove();
        releaseURL();
    };
}

export function createCovers() {
    let items = new WeakMap();
    const visible = new Map();
    const observer = new IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
            if (!items.has(target)) continue;
            if (isIntersecting && !visible.has(target)) {
                visible.set(target, loadCover(target, items.get(target)));
            } else if (!isIntersecting && visible.has(target)) {
                visible.get(target)();
                visible.delete(target);
            }
        }
    });
    return {
        cover(item) {
            const box = document.createElement("span");
            box.className = "ldh-cover";
            if (item?.preview || item?.coverId) {
                items.set(box, item);
                observer.observe(box);
            }
            return box;
        },
        release(box) {
            observer.unobserve(box);
            items.delete(box);
            visible.get(box)?.();
            visible.delete(box);
        },
        clear() {
            observer.disconnect();
            items = new WeakMap();
            for (const release of visible.values()) release();
            visible.clear();
        },
    };
}

export function createLibrary(root, { preferences, selected, setGalleryHidden, setPagination, toggle, updated, report }) {
    const grid = root.querySelector(".ldh-grid");
    const covers = createCovers();
    const galleryToggle = root.querySelector(".ldh-gallery-toggle");
    let hiddenScroll = 0;
    galleryToggle.onclick = () => {
        const hide = !preferences().galleryHidden;
        if (hide) hiddenScroll = grid.scrollTop;
        setGalleryHidden(hide);
        render();
        if (!hide) { grid.scrollTop = hiddenScroll; drawWindow(); }
    };
    const folder = root.querySelector(".ldh-folder");
    const search = root.querySelector(".ldh-search");
    const prev = root.querySelector(".ldh-prev");
    const next = root.querySelector(".ldh-next");
    const pageLabel = root.querySelector(".ldh-page");
    const pageSizeInput = root.querySelector(".ldh-page-size");
    const pageSizeOf = prefs => Number.isSafeInteger(prefs.pageSize) && prefs.pageSize > 0
        ? prefs.pageSize : Number(pageSizeInput.defaultValue);
    const count = root.querySelector(".ldh-results");
    const refresh = root.querySelector(".ldh-refresh");
    const family = root.querySelector(".ldh-family"), tag = root.querySelector(".ldh-tag");
    const chips = root.querySelector(".ldh-tag-list"), favorites = root.querySelector(".ldh-favorites");
    const syncButton = root.querySelector(".ldh-sync-folder");
    const feedback = root.querySelector(".ldh-sync-feedback");
    const status = feedback.querySelector("output"), progress = feedback.querySelector("progress");
    const issues = feedback.querySelector("details");
    const dismiss = feedback.querySelector(".ldh-sync-dismiss");
    let feedbackTimer;
    function hideFeedback() {
        clearTimeout(feedbackTimer);
        feedback.hidden = true;
    }
    dismiss.onclick = () => { hideFeedback(); syncButton.focus({preventScroll:true}); };
    let items = new Map(), request = null, loaded = false, detached = false, syncJob = null;
    const dialog = createCardDialog(root, replaceCard, syncOne);
    function replaceCard(card) {
        if (detached) return;
        items.set(card.name, card);
        refreshCards();
    }
    function refreshCards() {
        const top = grid.scrollTop;
        filterOptions(); render(); grid.scrollTop = top; drawWindow(); updated();
    }
    function filterOptions() {
        const all = [...items.values()];
        const options = (field, label, values, format = v => v) => field.replaceChildren(new Option(label,""),
            ...[...new Set(values)].sort((a,b) => a.localeCompare(b)).map(v => new Option(format(v),v)));
        options(family, t("Toutes les familles"), all.map(i => i.family), familyLabel);
        options(tag, t("Filtrer par tag…"), all.flatMap(i => i.tags));
    }
    function inFolder(name, filter) {
        const dir = folderOf(name);
        return !filter || (filter === "." ? !dir : dir === filter || dir.startsWith(filter + "/"));
    }

    function markSelection() {
        for (const card of grid.querySelectorAll(".ldh-card")) {
            card.setAttribute("aria-pressed", String(selected(card.dataset.name)));
        }
    }
    function showSync(state, text, completed = null, total = null) {
        if (detached) return;
        clearTimeout(feedbackTimer);
        feedback.hidden = false;
        feedback.dataset.state = state;
        dismiss.hidden = state === "running";
        issues.hidden = true;
        issues.open = false;
        status.textContent = text;
        progress.hidden = state !== "running";
        if (total === null) progress.removeAttribute("value");
        else { progress.max = total; progress.value = completed; }
        if (state !== "running") feedbackTimer = setTimeout(hideFeedback, SYNC_NOTICE_MS);
    }

    function syncControls() {
        const batch = syncJob?.kind === "folder";
        syncButton.disabled = !loaded || !!(syncJob && (!batch || syncJob.stop));
        syncButton.textContent = batch ? (syncJob.stop ? t("Arrêt demandé…") : t("Arrêter la synchronisation")) : t("Synchroniser le dossier");
        for (const b of grid.querySelectorAll(".ldh-tile-sync")) {
            b.disabled = !!syncJob;
            b.setAttribute("aria-busy", String(b.dataset.name === syncJob?.name));
        }
    }

    async function syncOne(name) {
        if (syncJob) throw new Error(t("Une synchronisation est déjà en cours."));
        const label = labelOf(name);
        syncJob = {kind:"card", name};
        syncControls();
        showSync("running", t("Synchronisation avec Civitai") + " · " + label);
        try {
            const result = await cardRequest("sync", name, {method:"POST"});
            showSync(result.warning ? "warning" : "success", label + " · " + (serverMessage(result.warning) || t("Fiche synchronisée avec Civitai.")));
            return result;
        } catch (e) {
            showSync("error", t("Échec de la synchronisation") + " · " + label + " · " + e.message);
            throw e;
        } finally {
            syncJob = null; syncControls();
        }
    }

    function render() {
        const prefs = preferences();
        const pageSize = pageSizeOf(prefs);
        if (document.activeElement !== pageSizeInput) pageSizeInput.value = pageSize;
        search.value = prefs.search;
        folder.value = prefs.folder;
        family.value = prefs.family;
        favorites.setAttribute("aria-pressed", String(prefs.favorites));
        chips.replaceChildren();
        for (const value of prefs.tags) {
            const chip = document.createElement("button");
            chip.type = "button"; chip.textContent = value + " ×"; chip.title = t("Retirer le filtre {tag}", {tag:value});
            chip.onclick = () => { prefs.tags = prefs.tags.filter(t => t !== value); prefs.page = 0; render(); };
            chips.append(chip);
        }
        chips.hidden = !prefs.tags.length;
        covers.clear();
        galleryToggle.textContent = prefs.galleryHidden ? t("Afficher les vignettes") : t("Masquer les vignettes");
        galleryToggle.setAttribute("aria-expanded", String(!prefs.galleryHidden));
        const query = prefs.search.trim().toLocaleLowerCase();
        const matches = Array.from(items.values()).filter(i => inFolder(i.name,prefs.folder)
            && (!prefs.family || i.family === prefs.family) && (!prefs.favorites || i.favorite)
            && prefs.tags.every(t => i.tags.includes(t)) && i.name.toLocaleLowerCase().includes(query));
        const pages = Math.max(1, Math.ceil(matches.length / pageSize));
        if (loaded) prefs.page = Math.min(Math.max(0, prefs.page), pages - 1);
        pageLabel.textContent = (prefs.page + 1) + " / " + pages;
        count.textContent = loaded ? (matches.length === 1 ? t("1 LoRA") : t("{count} LoRA", {count:matches.length})) : "";
        prev.disabled = prefs.page <= 0;
        next.disabled = prefs.page >= pages - 1;
        if (prefs.galleryHidden) {
            pageItems = [];
            mounted.clear();
            grid.classList.remove("ldh-windowed");
            grid.replaceChildren();
            syncControls();
            return;
        }
        pageItems = matches.slice(prefs.page * pageSize, (prefs.page + 1) * pageSize);
        mounted.clear();
        grid.scrollTop = 0;
        grid.classList.toggle("ldh-windowed", pageItems.length > 72);
        if (pageItems.length > 72) {
            grid.replaceChildren(before, after);
            drawWindow();
        } else if (pageItems.length) {
            grid.replaceChildren(...pageItems.map(createTile));
        } else {
            const empty = document.createElement("p");
            empty.className = "ldh-empty";
            empty.textContent = !loaded ? t("Chargement de la bibliothèque…") :
                items.size ? t("Aucun LoRA ne correspond aux filtres.") : t("Aucun LoRA installé.");
            grid.replaceChildren(empty);
        }
        syncControls();
    }

    let pageItems = [], frame = 0;
    const mounted = new Map();
    const before = document.createElement("div"), after = document.createElement("div");
    for (const spacer of [before, after]) {
        spacer.className = "ldh-spacer";
        spacer.setAttribute("aria-hidden", "true");
    }
    function drawWindow() {
        if (pageItems.length <= 72 || !grid.clientWidth) return;
        const style = getComputedStyle(grid);
        const tracks = style.gridTemplateColumns.split(" ");
        const columns = tracks.length, gap = parseFloat(style.rowGap);
        const pitch = parseFloat(tracks[0]) + gap;
        if (!Number.isFinite(pitch) || pitch <= 0) return;
        const rows = Math.ceil(pageItems.length / columns);
        const top = Math.max(0, grid.scrollTop - parseFloat(style.paddingTop));
        const start = Math.min(rows - 1, Math.max(0, Math.floor(top / pitch) - 2));
        const end = Math.min(rows, Math.ceil((top + grid.clientHeight) / pitch) + 2);
        before.hidden = !start; before.style.height = Math.max(0, start * pitch - gap) + "px";
        after.hidden = end === rows; after.style.height = Math.max(0, (rows - end) * pitch - gap) + "px";
        for (const [i, tile] of mounted) {
            if (i >= start * columns && i < end * columns) continue;
            covers.release(tile.querySelector(".ldh-cover"));
            tile.remove(); mounted.delete(i);
        }
        let next = before.nextSibling;
        for (let i = start * columns; i < Math.min(end * columns, pageItems.length); i++) {
            let tile = mounted.get(i);
            if (!tile) {
                tile = createTile(pageItems[i]);
                mounted.set(i, tile); grid.insertBefore(tile, next);
            }
            next = tile.nextSibling;
        }
    }
    function scheduleWindow() {
        if (pageItems.length > 72 && !frame) frame = requestAnimationFrame(() => { frame = 0; drawWindow(); });
    }
    const resize = new ResizeObserver(scheduleWindow);
    grid.addEventListener("scroll", scheduleWindow, {passive:true});
    root.querySelector(".ldh-tile-size").addEventListener("input", scheduleWindow);

    function createTile(item) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "ldh-card";
        card.dataset.name = item.name;
        card.title = item.name;
        card.setAttribute("aria-pressed", String(selected(item.name)));
        const name = document.createElement("strong");
        name.textContent = labelOf(item.name);
        const dir = document.createElement("small");
        dir.textContent = folderOf(item.name) || t("Racine");
        dir.textContent = [familyLabel(item.family), dir.textContent].filter(Boolean).join(" · ");
        const preview = covers.cover(item);
        const check = document.createElement("span");
        check.className = "ldh-check";
        check.setAttribute("aria-hidden", "true");
        check.textContent = "✓";
        preview.append(check);
        card.append(preview, name, dir);
        if (Object.keys(item.weights).length || item.strength != null) {
            const values = document.createElement("small");
            values.className = "ldh-card-weights";
            const w = item.weights;
            values.textContent = [w.min != null && t("Min {weight}", {weight:weightText(w.min)}), w.recommended != null && t("Conseil {weight}", {weight:weightText(w.recommended)}),
                w.max != null && t("Max {weight}", {weight:weightText(w.max)}), item.strength != null && t("Moi {weight}", {weight:weightText(item.strength)})].filter(Boolean).join(" · ");
            values.title = values.textContent; card.append(values);
        }
        card.onclick = () => {
            const top = card.getBoundingClientRect().top;
            toggle(item.name);
            // In the narrow, stacked layout the selection can move the clicked tile.
            const newTop = card.getBoundingClientRect().top;
            if (newTop === top) return;
            const viewport = grid.getBoundingClientRect();
            const scale = viewport.height / grid.offsetHeight;
            if (scale > 0) grid.scrollTop += (newTop - Math.max(top, viewport.top)) / scale;
        };
        const tile = document.createElement("div"); tile.className = "ldh-tile";
        const star = document.createElement("button"), info = document.createElement("button");
        star.type = info.type = "button"; star.className = "ldh-star"; info.className = "ldh-info";
        star.textContent = item.favorite ? "★" : "☆"; star.setAttribute("aria-pressed", String(item.favorite));
        star.title = star.ariaLabel = t("Favori") + " · " + labelOf(item.name);
        star.onclick = async () => {
            star.disabled = true;
            try { replaceCard(await cardRequest("personal", item.name, post({favorite:!item.favorite}))); }
            catch (e) { report(e.message); star.disabled = false; }
        };
        info.textContent = t("Fiche"); info.title = info.ariaLabel = t("Ouvrir la fiche") + " · " + labelOf(item.name);
        info.onclick = () => dialog.open(item.name);
        const sync = document.createElement("button");
        sync.type = "button"; sync.className = "ldh-tile-sync"; sync.dataset.name = item.name;
        sync.title = sync.ariaLabel = t("Synchroniser avec Civitai") + " · " + item.name;
        sync.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M20 9a8.5 8.5 0 0 0-14-3L3 9m0-5v5h5M4 15a8.5 8.5 0 0 0 14 3l3-3m0 5v-5h-5"/></svg>`;
        sync.onclick = async () => {
            let result;
            try { result = await syncOne(item.name); }
            catch { return; } // syncOne has already shown the error beside the controls.
            replaceCard(result.card);
        };
        sync.disabled = !!syncJob;
        sync.setAttribute("aria-busy", String(item.name === syncJob?.name));
        tile.append(card, star, info, sync);
        return tile;
    }
    function filter() {
        Object.assign(preferences(), {folder: folder.value, search: search.value, page: 0});
        render();
    }
    search.oninput = folder.onchange = filter;
    family.onchange = () => { preferences().family = family.value; preferences().page = 0; render(); };
    favorites.onclick = () => { const p=preferences(); p.favorites = !p.favorites; p.page=0; render(); };
    tag.onchange = () => {
        const p = preferences(); if (tag.value && !p.tags.includes(tag.value)) p.tags = [...p.tags,tag.value];
        tag.value = ""; p.page = 0; render();
    };
    syncButton.onclick = async () => {
        if (syncJob) {
            if (syncJob.kind === "folder") { syncJob.stop = true; syncControls(); status.textContent = t("Arrêt après la fiche en cours…"); }
            return;
        }
        const directory = preferences().folder;
        if (!directory) { showSync("info", t("Choisis un dossier à synchroniser dans la liste Dossier.")); return; }
        const label = directory === "." ? t("Racine") : directory;
        const entries = [...items.values()].filter(i => inFolder(i.name, directory));
        const pending = entries.filter(i => !i.hasInfo || (!i.coverId && !i.preview));
        const skipped = entries.length - pending.length;
        if (!pending.length) {
            showSync("success", label + " · " + (skipped ? t("Déjà à jour ({count} LoRA). Aucune requête nécessaire.", {count:skipped}) : t("Aucun LoRA dans ce dossier.")));
            return;
        }
        const job = {kind:"folder", stop:false};
        syncJob = job;
        let done = 0, failed = 0, warnings = 0, paused = false;
        const messages = [];
        try {
            for (const [index,item] of pending.entries()) {
                if (job.stop) break;
                job.name = item.name; syncControls();
                const file = directory === "." ? item.name : item.name.slice(directory.length + 1);
                showSync("running", label + " · " + t("Fiche {current}/{total}", {current:index+1, total:pending.length}) + " · " + file, index, pending.length);
                try {
                    const result = await cardRequest("sync", item.name, {method:"POST"});
                    if (detached) return;
                    items.set(result.card.name, result.card);
                    done++;
                    if (result.warning) { warnings++; messages.push(file + " · " + serverMessage(result.warning)); }
                    paused = result.pause;
                } catch (e) {
                    failed++; messages.push(file + " · " + e.message);
                    paused = !e.status || e.status === 429 || e.status >= 500;
                }
                if (paused) break;
            }
        } finally {
            syncJob = null;
            if (done && !detached) refreshCards();
            else syncControls();
        }
        const remaining = pending.length - done - failed;
        const outcome = job.stop && remaining ? t("Synchronisation arrêtée") : paused && remaining ? t("Synchronisation interrompue") : t("Synchronisation terminée");
        const counts = [t(done === 1 ? "{count} fiche synchronisée" : "{count} fiches synchronisées", {count:done}), t("{count} déjà à jour", {count:skipped}),
            t(failed === 1 ? "{count} échec" : "{count} échecs", {count:failed})];
        if (warnings) counts.push(t(warnings === 1 ? "{count} avertissement" : "{count} avertissements", {count:warnings}));
        if (remaining) counts.push(t(remaining === 1 ? "{count} non traitée" : "{count} non traitées", {count:remaining}));
        showSync(failed ? "error" : warnings || remaining ? "warning" : "success",
            outcome + " · " + label + " · " + counts.join(" · ") + (messages.length === 1 ? "\n" + messages[0] : ""));
        if (messages.length > 1) {
            const list = issues.querySelector("ul");
            list.replaceChildren(...messages.map(text => {
                const line = document.createElement("li"); line.textContent = text; return line;
            }));
            issues.hidden = false;
        }
    };
    function commitPageSize() {
        const prefs = preferences(), previous = pageSizeOf(prefs), nextSize = pageSizeInput.valueAsNumber;
        if (!Number.isSafeInteger(nextSize) || nextSize < 1) {
            pageSizeInput.value = previous;
            return;
        }
        if (nextSize === previous) return;
        setPagination(nextSize, Math.floor(prefs.page * previous / nextSize));
        render();
    }
    pageSizeInput.onchange = pageSizeInput.onblur = commitPageSize;
    pageSizeInput.onkeydown = e => {
        if (e.key === "Enter") {
            e.preventDefault(); e.stopPropagation();
            commitPageSize();
            pageSizeInput.blur();
        }
    };
    prev.onclick = () => { preferences().page--; render(); };
    next.onclick = () => { preferences().page++; render(); };
    async function reload() {
        detached = false;
        resize.observe(grid);
        request?.abort();
        const controller = new AbortController();
        request = controller;
        refresh.disabled = true;
        try {
            const response = await api.fetchApi("/lora-discovery-hub/catalog", {signal: controller.signal});
            if (!response.ok) throw new Error("HTTP " + response.status);
            const catalog = await response.json();
            if (controller.signal.aborted) return;
            items = new Map(catalog.map(item => [item.name, item]));
            loaded = true;
            filterOptions();
            const dirs = new Set();
            for (const {name} of catalog) {
                let dir = folderOf(name);
                while (dir && !dirs.has(dir)) { dirs.add(dir); dir = folderOf(dir); }
            }
            folder.replaceChildren(new Option(t("Tous les dossiers"), ""), new Option(t("Racine uniquement"), "."));
            for (const dir of [...dirs].sort((a,b) => a.localeCompare(b))) folder.add(new Option(dir, dir));
            if (![...folder.options].some(o => o.value === preferences().folder)) preferences().folder = "";
            render();
            updated();
        } catch (error) {
            if (!controller.signal.aborted) {
                report(t("Bibliothèque inaccessible") + " · " + error.message);
                if (!loaded) grid.replaceChildren();
            }
        } finally {
            if (request === controller) refresh.disabled = false;
        }
    }
    refresh.onclick = reload;
    return {get: name => items.get(name), hasLoaded: () => loaded, render, reload, markSelection,
        cancel: () => { detached = true; resize.disconnect(); cancelAnimationFrame(frame); frame = 0;
            pageItems = []; mounted.clear(); covers.clear(); grid.replaceChildren(); hideFeedback();
            request?.abort(); if (syncJob?.kind === "folder") syncJob.stop = true; dialog.close(); }};
}

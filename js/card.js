import { t, familyLabel, serverMessage, weightText } from "./i18n.js";
import { api } from "../../scripts/api.js";

const base = "/lora-discovery-hub/";
export const SYNC_NOTICE_MS = 15000;
export const urlFor = (action, name) => base + action + "?" + new URLSearchParams({name});
export async function cardRequest(action, name, options) {
    const r = await api.fetchApi(urlFor(action, name), options);
    if (!r.ok) {
        const error = new Error(serverMessage(await r.text()).slice(0, 250) || "HTTP " + r.status);
        error.status = r.status;
        throw error;
    }
    return r.json();
}
export const post = data => ({method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)});

export function createCardDialog(root, update, syncOne) {
    const dlg = document.createElement("dialog");
    dlg.className = "ldh-sheet";
    dlg.setAttribute("aria-label", t("Fiche du LoRA"));
    dlg.innerHTML = `<header><div><h3></h3><small class="ldh-file"></small></div><button type="button" class="ldh-close" aria-label="${t("Fermer la fiche")}">×</button></header>
      <div class="ldh-sheet-body">
      <div class="ldh-sheet-actions"><button type="button" class="ldh-sync-one">${t("Synchroniser avec Civitai")}</button><a class="ldh-source" target="_blank" rel="noopener noreferrer" hidden>${t("Ouvrir sur Civitai ↗")}</a></div>
      <p class="ldh-origin"></p>
      <h4>${t("Poids indiqués sur Civitai")}</h4>
      <dl class="ldh-values"><div><dt>${t("Min. conseillé")}</dt><dd></dd></div><div><dt>${t("Force conseillée")}</dt><dd></dd></div><div><dt>${t("Max. conseillé")}</dt><dd></dd></div></dl>
      <small class="ldh-weight-source"></small>
      <p class="ldh-tags-info"></p><p class="ldh-triggers"></p>
      <form class="ldh-personal"><fieldset class="ldh-manual-weights"><legend>${t("Mes poids conseillés")}</legend>
      <div><label>${t("Minimum")}<input type="number" step="any" name="min"></label>
      <label>${t("Conseillé")}<input type="number" step="any" name="recommended"></label>
      <label>${t("Maximum")}<input type="number" step="any" name="max"></label></div>
      <small>${t("Efface un champ pour reprendre la valeur Civitai.")}</small></fieldset>
      <label>${t("Ma force")}<input type="number" step="any" name="strength" placeholder="${t("Par défaut")}"></label>
      <label>${t("Ma famille")}<input name="family" placeholder="${t("Automatique")}"></label>
      <label>${t("Mes tags")}<input name="tags" placeholder="${t("Séparés par des virgules")}"></label><button>${t("Enregistrer mes réglages")}</button></form>
      <h4>${t("Couverture")}</h4><div class="ldh-sheet-actions"><button type="button" class="ldh-images">${t("Voir les images Civitai")}</button>
      <button type="button" class="ldh-upload">${t("Choisir mon image…")}</button><input type="file" class="ldh-file-input" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden></div>
      <div class="ldh-choices" hidden></div>
      </div><output role="status" aria-live="polite"></output>`;
    root.append(dlg);
    const el = s => dlg.querySelector(s);
    const form = el("form"), choices = el(".ldh-choices"), status = el("output");
    let active = null, version = 0, busy = false;
    let messageTimer;
    const message = (s, temporary = false) => {
        clearTimeout(messageTimer);
        status.textContent = s;
        if (temporary) messageTimer = setTimeout(() => { status.textContent = ""; }, SYNC_NOTICE_MS);
    };
    const lock = value => {
        busy = value;
        for (const b of dlg.querySelectorAll("button:not(.ldh-close),input")) b.disabled = value;
        if (!value) el(".ldh-images").disabled = !active?.info?.images?.length;
    };
    function render(card) {
        active = card;
        const i = card.info || {}, p = card.personal || {};
        el("h3").textContent = i.title || card.name.split("/").pop();
        el(".ldh-file").textContent = card.name;
        el(".ldh-origin").textContent = [familyLabel(card.family), i.base !== card.family && i.base, i.version,
            card.synced ? t("Synchronisée avec Civitai") : card.hasInfo ? t("Fiche Civitai locale") : t("Fiche locale")].filter(Boolean).join(" · ");
        const link = el(".ldh-source");
        link.hidden = !Number.isInteger(i.modelId) || !Number.isInteger(i.versionId);
        if (!link.hidden) link.href = "https://civitai.com/models/" + i.modelId + "?modelVersionId=" + i.versionId;
        else link.removeAttribute("href");
        ["min","recommended","max"].forEach((key,k) => {
            const source = weightText(i.weights?.[key]);
            dlg.querySelectorAll("dd")[k].textContent = source;
            form.elements[key].value = p.weights?.[key] ?? "";
            form.elements[key].placeholder = source;
        });
        el(".ldh-weight-source").textContent = t(i.weightSource) || t("Aucune recommandation de force trouvée dans cette fiche.");
        for (const [selector,label,values] of [[".ldh-tags-info",t("Tags Civitai"),i.tags],[".ldh-triggers",t("Mots déclencheurs"),i.triggers]]) {
            const line = el(selector); line.hidden = !values?.length;
            line.textContent = line.hidden ? "" : label + " · " + values.join(", ");
        }
        form.elements.strength.value = p.strength ?? "";
        form.elements.family.value = p.family || "";
        form.elements.family.placeholder = familyLabel(card.family);
        form.elements.tags.value = (p.tags || []).join(", ");
        el(".ldh-images").textContent = t("Voir les images Civitai") + (i.images?.length ? " (" + i.images.length + ")" : "");
        choices.replaceChildren(); choices.hidden = true;
    }
    async function run(task, success) {
        if (busy || !active) return;
        const current = version, name = active.name;
        lock(true); message(t("En cours…"));
        try {
            const result = await task(name);
            const card = result.card || result;
            update(card);
            if (version === current) { render(card); message(serverMessage(result.warning) || success, task === syncOne); }
        } catch (e) { if (version === current) message(e.message, task === syncOne); }
        finally { if (version === current) lock(false); }
    }
    el(".ldh-close").onclick = () => dlg.close();
    dlg.onclose = () => { version++; active = null; choices.replaceChildren(); message(""); };
    el(".ldh-sync-one").onclick = () => run(syncOne, t("Fiche synchronisée."));
    form.onsubmit = e => {
        e.preventDefault();
        const strength = form.elements.strength;
        const weights = {};
        for (const key of ["min","recommended","max"]) {
            const input = form.elements[key];
            if (input.value !== "") weights[key] = input.valueAsNumber;
        }
        const values = {weights, strength:strength.value === "" ? null : strength.valueAsNumber, family:form.elements.family.value.trim(),
            tags:form.elements.tags.value.split(",").map(s => s.trim()).filter(Boolean)};
        run(name => cardRequest("personal", name, post(values)), t("Réglages enregistrés."));
    };
    el(".ldh-images").onclick = () => {
        choices.hidden = !choices.hidden;
        if (choices.hidden || choices.children.length) return;
        active.info.images.forEach((url,index) => {
            const b = document.createElement("button"), img = document.createElement("img");
            b.type = "button"; b.title = b.ariaLabel = t("Utiliser l’image Civitai {n}", {n:index+1});
            img.loading = "lazy"; img.referrerPolicy = "no-referrer"; img.alt = t("Image {n}", {n:index+1}); img.src = url;
            b.append(img); b.onclick = () => run(name => cardRequest("cover", name, post({url})), t("Couverture Civitai enregistrée."));
            choices.append(b);
        });
    };
    const upload = el(".ldh-file-input");
    el(".ldh-upload").onclick = () => upload.click();
    upload.onchange = () => {
        const file = upload.files[0]; upload.value = "";
        if (file) run(name => cardRequest("cover", name, {method:"POST",body:file}), t("Couverture personnelle enregistrée."));
    };
    return {
        async open(name) {
            const current = ++version;
            active = null; lock(true); message(t("Chargement…")); el("h3").textContent = name.split("/").pop();
            el(".ldh-file").textContent = name; el(".ldh-sheet-body").hidden = true; dlg.showModal();
            try {
                const card = await cardRequest("card", name);
                if (version === current) { render(card); el(".ldh-sheet-body").hidden = false; message(""); lock(false); }
            } catch (e) { if (version === current) message(e.message); }
        },
        close() { if (dlg.open) dlg.close(); },
    };
}

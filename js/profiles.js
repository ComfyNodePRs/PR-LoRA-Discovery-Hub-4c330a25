import { t, serverMessage } from "./i18n.js";
import { api } from "../../scripts/api.js";

const changes = new EventTarget();
const endpoint = "/lora-discovery-hub/profiles";

function connectedModel(node) {
    if (!node.graph) return "";
    const seen = new Set();
    let source = node.getInputNode?.(node.inputs.findIndex(i => i.name === "model"));
    while (source && !seen.has(source)) {
        seen.add(source);
        const widget = name => {
            const input = source.inputs?.findIndex(i => i.name === name && i.link != null) ?? -1;
            if (input >= 0) {
                const linked = source.getInputNode(input);
                return linked?.type === "PrimitiveNode" ? linked.widgets?.[0]?.value : null;
            }
            return source.widgets?.find(w => w.name === name)?.value;
        };
        if (source.mode !== 4) {
            if (source.type === "CheckpointDiscoveryHub") {
                try {
                    const name = JSON.parse(widget("selection_data")).ckpt.replaceAll("\\", "/");
                    if (!name) return "";
                    return name.startsWith("/checkpoints/") ? name.slice(1) : "diffusion_models/" + name;
                } catch { return ""; }
            }
            for (const [field, category] of [["ckpt_name","checkpoints"], ["unet_name","diffusion_models"]]) {
                const name = widget(field);
                if (typeof name === "string" && name) return category + "/" + name.replaceAll("\\", "/");
            }
        }
        if (source.type === "ImageStudioSignalReceive") {
            source = source.findSetter?.()?.getInputNode?.(0);
        } else if (source.type === "Reroute") {
            source = source.getInputNode?.(0);
        } else {
            const inputs = (source.inputs || []).filter(i => i.link != null && (i.type === "MODEL" || i.name === "model"));
            if (inputs.length !== 1) return "";
            source = source.getInputNode(source.inputs.indexOf(inputs[0]));
        }
    }
    return "";
}

function withPins(profile, current) {
    const pins = new Map(current.rows.filter(row => row.pinned).map(row => [row.name, row]));
    let solo = profile?.solo ?? null;
    const rows = (profile?.rows || []).map(original => {
        const row = {...original};
        delete row.pinned;
        const pinned = pins.get(row.name) || (row.sha256 && [...pins.values()].find(p => p.sha256 === row.sha256));
        if (pinned) {
            pins.delete(pinned.name);
            if (solo === row.name) solo = pinned.name;
        }
        return pinned || row;
    });
    return {rows:structuredClone([...rows, ...pins.values()]), solo};
}

export function installProfiles(root, node, {stack, apply, save, snapshot, catalogReady}) {
    const panel = root.querySelector(".ldh-profiles");
    const el = s => panel.querySelector(s);
    const mode = el(".ldh-auto"), target = el("select"), store = el(".ldh-profile-save");
    const forget = el(".ldh-profile-remove"), load = el(".ldh-profile-load"), state = el(".ldh-profile-state");
    const note = el("output");
    const sharing = el(".ldh-sharing");
    let book = {}, embedded = {}, models = {}, auto = null, ready = false, pending = null, timer = null;
    let runtime = null, previousLabel = "", observed = null, busy = false, alive = false;
    const origin = () => node.graph && node.getInputNode?.(node.inputs.findIndex(i => i.name === "model"));
    function renderSharing() {
        sharing.hidden = !auto;
        if (!auto || !sharing.open) return;
        const options = Object.keys(book).filter(key => key !== auto.profile).sort();
        sharing.querySelector("div").replaceChildren(...options.map(key => {
            const label = document.createElement("label"), box = document.createElement("input");
            box.type = "checkbox"; box.checked = auto.shared.includes(key);
            box.onchange = () => {
                node.graph?.beforeChange();
                auto.shared = box.checked ? [...auto.shared, key] : auto.shared.filter(k => k !== key);
                save(); node.graph?.afterChange();
            };
            label.append(box, key); return label;
        }));
    }
    sharing.ontoggle = renderSharing;

    async function manualSelection(write, manual) {
        const url = endpoint + "/manual/" + node.properties.ldhManualId;
        const response = await api.fetchApi(url, write ? {method:"PUT", headers:{"Content-Type":"application/json"},
            body:JSON.stringify(manual)} : {});
        if (!response.ok) throw new Error(t("Profils indisponibles") + " · HTTP " + response.status);
        return response.json();
    }
    async function storeManual(manual) {
        node.properties.ldhManualId ||= Array.from(crypto.getRandomValues(new Uint8Array(16)),
            b => b.toString(16).padStart(2, "0")).join("");
        await manualSelection(true, manual);
    }
    function context() {
        const direct = connectedModel(node);
        const last = runtime?.source && runtime.source === origin() ? runtime : null;
        const key = direct || last?.key || "";
        const savedFamily = key && key === auto?.model && auto.profile?.startsWith("family/") ? auto.profile.slice(7) : "";
        const family = models[key] || (key === last?.key ? last.family : "") || savedFamily;
        const familyKey = family ? "family/" + family : "";
        return {key, family, familyKey, match:book[key] ? key : book[familyKey] ? familyKey : "", direct};
    }
    function refresh(force = false) {
        const c = context();
        observed = c.key;
        const candidate = target.value === "family" ? c.familyKey : c.key;
        const label = c.key ? [c.key.slice(c.key.indexOf("/") + 1), c.family || t("Famille inconnue"),
            !c.direct && t("dernière exécution")].filter(Boolean).join(" · ") : c.family ? c.family + " · " + t("dernière exécution") : t("Modèle non identifié");
        const detail = auto && (c.match ? (c.match === c.key ? t("Profil exact") : t("Profil de famille")) : t("Épinglés uniquement"));
        const text = [label, detail].filter(Boolean).join(" · ");
        if (previousLabel !== text) { state.textContent = text; state.title = text; previousLabel = text; }
        mode.textContent = auto ? t("Auto ON") : t("Auto OFF");
        mode.setAttribute("aria-pressed", String(!!auto));
        el(".ldh-profile-summary").textContent = auto ? t("Profils par modèle") + " · " + t("Auto ON") : t("Profils par modèle");
        target.options[1].textContent = c.family ? t("Famille") + " · " + c.family : t("Famille");
        target.options[1].disabled = !c.family;
        store.disabled = busy || !ready || !candidate || !catalogReady();
        store.textContent = book[candidate] ? t("Mettre à jour") : t("Enregistrer");
        load.disabled = busy || !ready || !!auto || !book[candidate];
        forget.disabled = busy || !ready || !book[candidate];
        if (auto && (c.key || c.family || !auto.profile) && (ready || c.key && book[c.key])
                && (auto.model !== c.key || auto.profile !== c.match || force)) {
            auto.model = c.key; auto.profile = c.match;
            apply(withPins(book[c.match], stack()));
        }
        renderSharing();
    }
    function ensureLoaded() {
        if (ready) return Promise.resolve();
        if (pending) return pending;
        pending = (async () => {
            const response = await api.fetchApi(endpoint);
            if (!response.ok) throw new Error(t("Profils indisponibles") + " · HTTP " + response.status);
            const data = await response.json();
            if (!alive) return;
            const prior = book[auto?.profile];
            models = data.models; book = {...book, ...data.profiles, ...embedded}; ready = true;
            for (const key of data.deleted || []) if (!Object.hasOwn(embedded, key)) delete book[key];
            embedded = {};
            refresh(!!auto && JSON.stringify(prior) !== JSON.stringify(book[auto.profile]));
            if (auto) save();
        })().finally(() => { pending = null; });
        return pending;
    }
    const report = e => { note.textContent = e.message; };
    function watch() {
        clearInterval(timer);
        // Some loaders change their widget value without emitting a graph change event.
        if (alive && (auto || panel.open))
            timer = setInterval(() => { if (context().key !== observed) refresh(); }, 450);
    }
    mode.onclick = async () => {
        if (busy) return;
        try {
            busy = true; mode.disabled = true;
            if (auto) {
                const saved = auto.manual || (node.properties.ldhManualId && await manualSelection(false));
                const manual = withPins(saved || stack(), stack());
                auto = null; apply(manual);
            } else {
                await ensureLoaded();
                if (!alive) return;
                const manual = await snapshot();
                await storeManual(manual);
                if (!alive) return;
                auto = {manual, model:null, profile:null, shared:[]};
            }
            note.textContent = ""; refresh();
        } catch (e) { report(e); }
        finally { busy = false; mode.disabled = false; refresh(); watch(); }
    };
    async function write(remove) {
        if (busy) return;
        refresh();
        const c = context(), key = target.value === "family" ? c.familyKey : c.key;
        if (!key || !ready) return;
        if (remove && !window.confirm(t("Supprimer le profil « {name} » ?", {name:key}))) return;
        try {
            busy = true; refresh();
            const value = remove ? null : await snapshot();
            if (value) for (const row of value.rows) delete row.pinned;
            const response = await api.fetchApi(endpoint, {method:"PUT", headers:{"Content-Type":"application/json"},
                body:JSON.stringify({key, stack:value})});
            if (!response.ok) throw new Error(serverMessage(await response.text()) || t("Écriture du profil impossible."));
            changes.dispatchEvent(new CustomEvent("edit", {detail:{key,value}}));
            note.textContent = remove ? t("Profil supprimé.") : t("Profil enregistré.");
        } catch (e) { report(e); }
        finally { busy = false; refresh(); }
    }
    function edited({detail:{key,value}}) {
        if (value) book[key] = value; else delete book[key];
        refresh(!!auto && auto.profile === key);
        if (auto) save();
    }
    store.onclick = () => write(false);
    forget.onclick = () => write(true);
    load.onclick = () => {
        const c = context(), profile = book[target.value === "family" ? c.familyKey : c.key];
        if (profile) { apply(withPins(profile, stack())); note.textContent = t("Profil chargé."); }
    };
    target.onchange = () => { note.textContent = ""; refresh(); };
    function reload() {
        ready = false; refresh();
        ensureLoaded().catch(report);
    }
    root.querySelector(".ldh-refresh").addEventListener("click", () => { if (auto || panel.open) reload(); });
    panel.ontoggle = () => {
        if (panel.open && alive) reload();
        watch();
    };
    return {
        restore(policy) {
            auto = policy ? {...policy, shared:policy.shared || []} : null;
            if (auto) {
                embedded = Object.fromEntries([auto.profile, ...auto.shared].filter(k => policy.profiles?.[k])
                    .map(k => [k, policy.profiles[k]]));
                book = {...auto.profiles, ...(ready ? book : {}), ...embedded};
                if (auto.manual) storeManual(auto.manual).catch(report);
            }
            runtime = null; previousLabel = "";
            if (alive && auto) ensureLoaded().then(() => refresh()).catch(report);
            if (!auto) refresh();
            watch();
        },
        pack(current) {
            if (!auto) return current;
            const shared = auto.shared.filter(key => book[key]);
            const profiles = Object.fromEntries([...new Set([auto.profile, ...shared])]
                .filter(key => key && book[key]).map(key => [key, book[key]]));
            return {...current, auto:{model:auto.model, profile:auto.profile, shared, profiles,
                localProfiles:!connectedModel(node)}};
        },
        async prepare() {
            if (auto) { await ensureLoaded(); refresh(); }
        },
        executed(key, family) {
            runtime = key || family ? {source:origin(), key:key || "", family:family || ""} : null;
            if (auto || panel.open) refresh();
        },
        catalogUpdated() { if (panel.open) refresh(); },
        start() {
            if (alive) return;
            alive = true;
            changes.addEventListener("edit", edited);
            if (auto || panel.open) ensureLoaded().catch(report);
            watch();
        },
        stop() { alive = false; clearInterval(timer); changes.removeEventListener("edit", edited); },
    };
}

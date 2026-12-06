import { t } from "./i18n.js";
import { api } from "../../scripts/api.js";

const endpoint = "/lora-discovery-hub/combinations";
const pathFor = name => endpoint + "?" + new URLSearchParams({name});

export function installCombinations(root, getStack, loadStack, report) {
    const panel = root.querySelector(".ldh-mixes");
    const select = panel.querySelector("select");
    const form = panel.querySelector("form");
    const nameField = form.querySelector("input");
    const save = form.querySelector("button");
    const load = panel.querySelector(".ldh-load");
    let revision = 0;

    async function list(preferred = select.value) {
        const version = ++revision;
        const response = await api.fetchApi(endpoint);
        if (!response.ok) throw new Error("HTTP " + response.status);
        const names = await response.json();
        if (version !== revision) return;
        select.replaceChildren(new Option(t("Choisir une combinaison"), ""));
        for (const name of names.sort((a,b) => a.localeCompare(b))) {
            select.add(new Option(name, name));
        }
        select.value = preferred;
        load.disabled = !select.value;
    }
    select.onchange = () => { load.disabled = !select.value; };
    panel.ontoggle = () => { if (panel.open) list().catch(error => report(error.message)); };
    form.onsubmit = async event => {
        event.preventDefault();
        const name = nameField.value.trim();
        if (!name || /[%<>:"/\\|?*\x00-\x1f]/.test(name)) {
            report(t("Choisis un nom de combinaison valide."));
            return;
        }
        save.disabled = true;
        try {
            const response = await api.fetchApi(pathFor(name), {
                method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(await getStack()),
            });
            if (response.status === 409) throw new Error(t("Ce nom existe déjà. Choisis un autre nom."));
            if (!response.ok) throw new Error(t("Enregistrement impossible") + " · HTTP " + response.status);
            nameField.value = "";
            await list(name);
            report(t("Combinaison enregistrée · {name}", {name}));
        } catch (error) { report(error.message); }
        finally { save.disabled = false; }
    };
    load.onclick = async () => {
        const name = select.value;
        load.disabled = true;
        try {
            const response = await api.fetchApi(pathFor(name));
            if (!response.ok) throw new Error(t("Chargement impossible") + " · HTTP " + response.status);
            const stack = await response.json();
            if (select.value === name) { loadStack(stack); report(t("Combinaison chargée · {name}", {name})); }
        } catch (error) { report(error.message); }
        finally { load.disabled = !select.value; }
    };
}

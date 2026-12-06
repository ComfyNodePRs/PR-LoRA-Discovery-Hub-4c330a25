import { t, serverMessage } from "./i18n.js";
import { api } from "../../scripts/api.js";

export function selectionFiles() {
    let entries = new Map();
    const key = row => JSON.stringify([row.name, row.sha256 || "", !row.sha256 && row.current === true]);
    async function lookup(rows) {
        const cache = entries, missing = new Map();
        for (const row of rows) {
            const id = key(row);
            if (!cache.has(id)) missing.set(id, {name:row.name, sha256:row.sha256, size:row.size, current:row.current});
        }
        if (missing.size) {
            const response = api.fetchApi("/lora-discovery-hub/resolve", {
                method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify([...missing.values()]),
            }).then(async r => {
                if (!r.ok) throw new Error(serverMessage(await r.text()) || t("Empreintes des LoRA indisponibles."));
                return r.json();
            });
            [...missing.keys()].forEach((id, i) => {
                const promise = response.then(items => {
                    if (items[i]) cache.set(key(items[i]), Promise.resolve(items[i]));
                    return items[i];
                }).catch(error => { cache.delete(id); throw error; });
                cache.set(id, promise);
            });
        }
        return Promise.all(rows.map(row => cache.get(key(row))));
    }
    return {lookup, clear() { entries = new Map(); }};
}

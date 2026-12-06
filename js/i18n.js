import english from "./locales/en.js";

const catalogs = {en: english, fr: null};
const extraLocales = ["zh", "zh-TW", "ja", "ko", "es", "ru"];
const pending = new Map();
let language = "en";
let decimal = ".";

function comfyLocale(app) {
    const locale = app.extensionManager?.setting?.get?.("Comfy.Locale")
        || app.ui?.settings?.getSettingValue?.("Comfy.Locale") || document.documentElement.lang || navigator.language;
    const [base, ...parts] = locale.toLowerCase().split(/[-_]/);
    if (base === "zh") {
        const script = parts.find(part => part === "hans" || part === "hant");
        const traditional = script ? script === "hant" : parts.some(part => ["tw", "hk", "mo"].includes(part));
        return traditional ? "zh-TW" : "zh";
    }
    return base === "fr" || extraLocales.includes(base) ? base : "en";
}

export function loadComfyLocale(app) {
    const code = comfyLocale(app);
    if (Object.hasOwn(catalogs, code)) return;
    if (!pending.has(code)) {
        const request = fetch(new URL(`./locales/${code}.json`, import.meta.url)).then(async response => {
            if (!response.ok) throw new Error("HTTP " + response.status);
            catalogs[code] = await response.json();
        }).catch(error => console.warn(`LoRA Discovery Hub: could not load ${code}.`, error))
            .finally(() => pending.delete(code));
        pending.set(code, request);
    }
    return pending.get(code);
}

// ComfyUI recreates the workflow's nodes when the interface language changes.
export function useComfyLocale(app) {
    const code = comfyLocale(app);
    const next = Object.hasOwn(catalogs, code) ? code : "en";
    if (next !== language) {
        language = next;
        decimal = new Intl.NumberFormat(language).formatToParts(1.1).find(part => part.type === "decimal").value;
    }
    return language;
}

export function t(key, values) {
    const catalog = catalogs[language];
    const text = catalog && Object.hasOwn(catalog, key) ? catalog[key] : key;
    return values ? text.replace(/\{(\w+)\}/g, (_, field) => values[field]) : text;
}

export function weightText(value) {
    if (!Number.isFinite(value)) return t("n.d.");
    return String(value).replace(".", decimal);
}

export const familyLabel = value => value === "Non classée" ? t("Non classée") : value;

export function serverMessage(text) {
    const status = /^Civitai a répondu HTTP (\d+)\.$/.exec(text);
    if (status) return t("Civitai a répondu HTTP {status}.", {status:status[1]});
    const changed = /^Le fichier a changé pendant le calcul de son empreinte : (.+)$/s.exec(text);
    if (changed) return t("Le fichier a changé pendant le calcul de son empreinte : {name}", {name:changed[1]});
    const invalid = /^Empreinte SHA-256 invalide pour (.+)\.$/s.exec(text);
    if (invalid) return t("Empreinte SHA-256 invalide pour {name}.", {name:invalid[1]});
    const ambiguous = /^Plusieurs LoRA ont porté ce nom\. Sélectionne à nouveau le fichier : (.+)$/s.exec(text);
    if (ambiguous) return t("Plusieurs LoRA ont porté ce nom. Sélectionne à nouveau le fichier : {name}", {name:ambiguous[1]});
    return t(text);
}

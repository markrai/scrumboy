export function isSafeLinkHref(href) {
    const value = href.trim();
    if (!value) {
        return false;
    }
    if (value.startsWith("#") ||
        value.startsWith("?") ||
        (value.startsWith("/") && !value.startsWith("//")) ||
        value.startsWith("./") ||
        value.startsWith("../")) {
        return true;
    }
    if (value.startsWith("//")) {
        return false;
    }
    const normalized = value.replace(/[\u0000-\u001f\u007f\s]+/g, "");
    const schemeMatch = normalized.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (!schemeMatch) {
        return true;
    }
    const scheme = schemeMatch[1].toLowerCase();
    return scheme === "http" || scheme === "https";
}

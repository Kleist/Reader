import DOMPurify from "dompurify";
import { stripInlineAds } from "./stripAds.ts";

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node instanceof HTMLAnchorElement) {
    node.target = "_blank";
    node.rel = "noopener noreferrer";
  }
  if (node instanceof HTMLImageElement) {
    node.loading = "lazy";
    node.referrerPolicy = "no-referrer";
  }
});

/**
 * Turns untrusted article HTML from a feed into inert DOM: no scripts, event
 * handlers, forms, styles, or inline ads/sponsor blocks, so a feed can neither
 * run code nor restyle the app.
 */
export function sanitizeArticleHtml(html: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"],
    FORBID_ATTR: ["style"],
    RETURN_DOM_FRAGMENT: true,
  });
  if (!fragment) return document.createDocumentFragment();
  stripInlineAds(fragment);
  return fragment;
}

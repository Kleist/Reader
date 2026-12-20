import DOMPurify from "dompurify";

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
 * handlers, forms or styles, so a feed can neither run code nor restyle the app.
 */
export function sanitizeArticleHtml(html: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"],
    FORBID_ATTR: ["style"],
    RETURN_DOM_FRAGMENT: true,
  });
  return fragment ?? document.createDocumentFragment();
}

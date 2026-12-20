const MAX_SPONSOR_ELEMENTS = 10;
const MAX_SPONSOR_CHARS = 3000;
const MAX_UNBOUNDED_ELEMENTS = 6;
const MAX_UNBOUNDED_CHARS = 2000;

const AD_HOSTS = new Set([
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "carbonads.com",
  "carbonads.net",
  "buysellads.com",
  "ethicalads.io",
  "liveintent.com",
  "liadm.com",
  "paved.com",
  "swapstack.co",
  "passionfroot.me",
  "adzerk.net",
  "feedsportal.com",
  "adnxs.com",
]);

const EXACT_AD_TOKEN =
  /^(?:ad|ads|advert|advertisement|adsbygoogle|carbonads|carbon-wrap|sponsor|sponsored|sponsorship|annonce|sponsoreret)$/i;

const AD_PARTS = new Set([
  "sponsored",
  "sponsorship",
  "advertisement",
  "adsbygoogle",
  "carbonads",
  "sponsoreret",
]);

const AD_SUFFIXES = new Set([
  "banner",
  "block",
  "box",
  "card",
  "container",
  "label",
  "placeholder",
  "section",
  "slot",
  "unit",
  "wrapper",
]);

const AD_PREFIXES = new Set(["banner", "google", "inline", "native", "promo", "sponsor"]);

const SPONSOR_SUFFIXES = new Set([
  "banner",
  "block",
  "box",
  "card",
  "container",
  "section",
  "wrapper",
]);

const AD_COMPONENT_NAME = /^(?:ad|ads|advert|advertisement|adunit|adslot|adbanner)$/i;

const AD_ARIA_LABEL =
  /^(?:advertisement|sponsored(?:\s+(?:content|ad|post|message|section))?|sponsor(?:\s+message)?|annonce|sponsoreret(?:\s+indhold)?)$/i;

const TRACKING_DIM = /^[01](?:px)?$/i;

const EMPTY_WRAPPER_TAGS = new Set(["DIV", "P", "FIGURE", "ASIDE", "BLOCKQUOTE", "A", "PICTURE"]);

const DIVIDER_WRAPPER_TAGS = new Set(["DIV", "P", "SECTION"]);

const MARKER_TEXT_TAGS = new Set(["P", "DIV", "SMALL", "FIGCAPTION"]);

const BOX_CONTAINER_TAGS = new Set(["ASIDE", "BLOCKQUOTE"]);

const SKIP_ID_MATCH_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "ARTICLE"]);

const MEDIA_SELECTOR = "img, picture, video, audio, svg, table";

const BLOCK_DESCENDANT_SELECTOR =
  "p, div, section, article, ul, ol, blockquote, pre, table, hr, h1, h2, h3, h4, h5, h6";

const SPONSOR_TAG =
  /(?:\((?:sponsored|advertisement|annonce|sponsoreret|paid\s+promotion)\)|\[(?:sponsored|advertisement|annonce|sponsoreret|paid\s+promotion)\])\s*[.:!?]?$/i;

// Keep bare "ad" case-sensitive so uppercase "(AD)" / "[AD]" acronyms are preserved.
const AD_TAG = /(?:\([Aa]d\)|\[[Aa]d\])\s*[.:!?]?$/;

const SPONSOR_PREFIX =
  /^(?:\((?:sponsored|advertisement|annonce|sponsoreret|paid\s+promotion)\)|\[(?:sponsored|advertisement|annonce|sponsoreret|paid\s+promotion)\])(?:\s|[:\-–—]|$)/i;

const AD_PREFIX = /^(?:\([Aa]d\)|\[[Aa]d\])(?:\s|[:\-–—]|$)/;

const SPONSOR_EXACT =
  /^(?:sponsored(?:\s+(?:post|content|message|ad|link|section|placement))?|sponsor(?:\s+message)?|advertisement|annonce|sponsoreret(?:\s+indhold)?|betalt\s+(?:indhold|samarbejde)|paid\s+(?:promotion|sponsorship|partnership)|a\s+word\s+from\s+our\s+sponsors?)\s*[.:!?]?$/i;

const SPONSOR_BY =
  /^(?:sponsored\s+by|presented\s+by|brought\s+to\s+you\s+by|sponsoreret\s+af)\s+\S.+$/i;

function tagName(el: Element): string {
  return el.tagName.toUpperCase();
}

function normalizedText(node: Node): string {
  return (node.textContent ?? "").replace(/\s+/g, " ").trim();
}

function isAdToken(token: string): boolean {
  if (EXACT_AD_TOKEN.test(token)) return true;
  const parts = token.toLowerCase().split(/[-_]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (AD_PARTS.has(part)) return true;
    const next = parts[i + 1];
    if (part === "ad" && next && AD_SUFFIXES.has(next)) return true;
    if (AD_PREFIXES.has(part) && next === "ad") return true;
    if (part === "sponsor" && next && SPONSOR_SUFFIXES.has(next)) return true;
  }
  return false;
}

function isAdUrl(raw: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  const candidate = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  if (!URL.canParse(candidate)) return false;
  const parsed = new URL(candidate);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  for (const adHost of AD_HOSTS) {
    if (host === adHost || host.endsWith(`.${adHost}`)) return true;
  }
  return false;
}

function isSoleNonEmptyInBlock(el: Element): boolean {
  const parent = el.parentElement;
  if (!parent) return false;
  const parentTag = tagName(parent);
  if (
    parentTag !== "DIV" &&
    parentTag !== "P" &&
    parentTag !== "FIGURE" &&
    parentTag !== "ASIDE" &&
    parentTag !== "BLOCKQUOTE" &&
    parentTag !== "SECTION"
  ) {
    return false;
  }
  if (normalizedText(parent) !== normalizedText(el)) return false;
  for (const child of Array.from(parent.children)) {
    if (child === el) continue;
    if (
      normalizedText(child) !== "" ||
      child.matches(MEDIA_SELECTOR) ||
      child.querySelector(MEDIA_SELECTOR) !== null
    ) {
      return false;
    }
  }
  return true;
}

function isExplicitAdElement(el: Element): boolean {
  const componentName = el.getAttribute("data-component-name")?.trim() ?? "";
  if (componentName && (/sponsor/i.test(componentName) || AD_COMPONENT_NAME.test(componentName))) {
    return true;
  }

  const ariaLabel = el.getAttribute("aria-label")?.trim() ?? "";
  if (ariaLabel && AD_ARIA_LABEL.test(ariaLabel)) {
    return true;
  }

  const tag = tagName(el);
  if (!SKIP_ID_MATCH_TAGS.has(tag)) {
    const id = el.getAttribute("id")?.trim() ?? "";
    if (id && isAdToken(id)) {
      return true;
    }
  }

  const classAttr = el.getAttribute("class") ?? "";
  for (const token of classAttr.split(/\s+/)) {
    if (token && isAdToken(token)) return true;
  }

  if (tag === "IMG") {
    const width = el.getAttribute("width")?.trim() ?? "";
    const height = el.getAttribute("height")?.trim() ?? "";
    if (width && height && TRACKING_DIM.test(width) && TRACKING_DIM.test(height)) {
      return true;
    }
    if (isAdUrl(el.getAttribute("src"))) {
      return true;
    }
  }

  if (tag === "A" && isAdUrl(el.getAttribute("href"))) {
    if (el.querySelector("img") !== null || isSoleNonEmptyInBlock(el)) {
      return true;
    }
  }

  return false;
}

function removeExplicitAds(node: ParentNode): boolean {
  let removedAny = false;
  for (const child of Array.from(node.children)) {
    if (isExplicitAdElement(child)) {
      child.remove();
      removedAny = true;
      continue;
    }
    const childRemoved = removeExplicitAds(child);
    if (childRemoved) {
      removedAny = true;
      if (
        EMPTY_WRAPPER_TAGS.has(tagName(child)) &&
        normalizedText(child) === "" &&
        child.querySelector("img, picture, video, audio, hr, svg, table") === null
      ) {
        child.remove();
      }
    }
  }
  return removedAny;
}

function isDivider(el: Element): boolean {
  const tag = tagName(el);
  if (tag === "HR") return true;
  if (!DIVIDER_WRAPPER_TAGS.has(tag)) return false;
  return (
    el.querySelector("hr") !== null &&
    normalizedText(el) === "" &&
    el.querySelector("img, picture, video, audio, svg, table, ul, ol, pre, blockquote") === null
  );
}

function headingLevel(el: Element): number | null {
  const match = tagName(el).match(/^H([1-6])$/);
  return match ? Number(match[1]) : null;
}

function hasSponsorTagOrPrefix(text: string): boolean {
  return (
    SPONSOR_TAG.test(text) || AD_TAG.test(text) || SPONSOR_PREFIX.test(text) || AD_PREFIX.test(text)
  );
}

function isShortSponsorBy(text: string): boolean {
  return (
    text.length <= 60 &&
    !text.includes(",") &&
    text.split(/\s+/).length <= 8 &&
    SPONSOR_BY.test(text)
  );
}

function isSponsorMarker(el: Element): boolean {
  if (el.querySelector(BLOCK_DESCENDANT_SELECTOR) !== null) return false;
  const text = normalizedText(el);
  if (!text) return false;

  if (headingLevel(el) !== null) {
    return (
      (text.length <= 200 && (hasSponsorTagOrPrefix(text) || SPONSOR_EXACT.test(text))) ||
      isShortSponsorBy(text)
    );
  }

  if (!MARKER_TEXT_TAGS.has(tagName(el))) return false;
  if (text.length <= 120 && hasSponsorTagOrPrefix(text)) {
    return true;
  }
  if (text.length <= 80 && SPONSOR_EXACT.test(text)) {
    return true;
  }
  return isShortSponsorBy(text);
}

function removeRange(elements: Element[], start: number, endInclusive: number): void {
  for (let k = start; k <= endInclusive; k += 1) {
    elements[k]?.remove();
  }
}

function stripSponsoredSections(parent: ParentNode, parentElement?: Element): void {
  for (const child of Array.from(parent.children)) {
    if (!isDivider(child) && !isSponsorMarker(child)) {
      stripSponsoredSections(child, child);
    }
  }

  const elements = Array.from(parent.children);
  let consumedTrailingDivider = false;

  for (let i = 0; i < elements.length; i += 1) {
    const marker = elements[i];
    if (!marker || !isSponsorMarker(marker)) {
      consumedTrailingDivider = false;
      continue;
    }

    const prev = i > 0 ? elements[i - 1] : undefined;
    const prevDivider = prev !== undefined && prev.parentNode === parent && isDivider(prev);
    const hasOpeningDivider = prevDivider || consumedTrailingDivider;
    consumedTrailingDivider = false;
    const start = prevDivider ? i - 1 : i;
    const level = headingLevel(marker);

    let bodyCount = 0;
    let bodyChars = 0;
    let removed = false;
    let exceeded = false;

    for (let j = i + 1; j < elements.length; j += 1) {
      const candidate = elements[j];
      if (!candidate) continue;

      if (isDivider(candidate)) {
        removeRange(elements, start, j);
        consumedTrailingDivider = true;
        i = j;
        removed = true;
        break;
      }

      const nextLevel = headingLevel(candidate);
      if (nextLevel !== null) {
        if (level !== null && nextLevel <= level) {
          removeRange(elements, start, j - 1);
          i = j - 1;
          removed = true;
          break;
        }
        // A major heading inside a non-heading sponsor block means the closing divider was missing.
        if (level === null && nextLevel <= 2) {
          exceeded = true;
          break;
        }
      }

      bodyCount += 1;
      bodyChars += normalizedText(candidate).length;
      if (bodyCount > MAX_SPONSOR_ELEMENTS || bodyChars > MAX_SPONSOR_CHARS) {
        exceeded = true;
        break;
      }
    }

    if (removed) continue;

    const reachedEnd = !exceeded;
    if (level !== null && reachedEnd) {
      removeRange(elements, start, elements.length - 1);
      break;
    }

    if (
      level === null &&
      hasOpeningDivider &&
      reachedEnd &&
      bodyCount <= MAX_UNBOUNDED_ELEMENTS &&
      bodyChars <= MAX_UNBOUNDED_CHARS
    ) {
      removeRange(elements, start, elements.length - 1);
      break;
    }

    if (
      level === null &&
      parentElement !== undefined &&
      BOX_CONTAINER_TAGS.has(tagName(parentElement)) &&
      start === 0 &&
      reachedEnd &&
      bodyCount <= MAX_UNBOUNDED_ELEMENTS &&
      bodyChars <= MAX_UNBOUNDED_CHARS
    ) {
      parentElement.remove();
      return;
    }

    marker.remove();
  }
}

/**
 * Removes inline ads, sponsorship widgets, tracking pixels, and clearly marked
 * sponsored sections from article DOM without mutating stored source HTML.
 */
export function stripInlineAds(root: ParentNode): void {
  removeExplicitAds(root);
  stripSponsoredSections(root);
}

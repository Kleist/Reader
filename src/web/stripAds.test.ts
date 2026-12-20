import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { stripInlineAds } from "./stripAds.ts";

/** Parses HTML into a detached DocumentFragment, matching DOMPurify's output shape. */
function strip(html: string): string {
  const { document } = parseHTML(`<div id="root">${html}</div>`);
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing root element");
  const fragment = document.createDocumentFragment();
  while (root.firstChild) fragment.appendChild(root.firstChild);
  stripInlineAds(fragment);
  root.appendChild(fragment);
  return root.innerHTML;
}

describe("stripInlineAds", () => {
  it("removes a mid-article sponsored section bounded by divider divs", () => {
    const html = [
      "<p>Opening paragraph about software design.</p>",
      "<div><hr></div>",
      "<h3>Build faster with Acme Cloud (sponsored).</h3>",
      '<div class="captioned-image-container"><figure><img src="https://example.com/banner.png" alt=""></figure></div>',
      "<p>Acme Cloud helps teams ship reliable services quickly. Terms apply.</p>",
      '<p class="button-wrapper"><a href="https://example.com/acme">Try Acme Cloud</a></p>',
      "<div><hr></div>",
      "<h2>Next section</h2>",
      "<p>Closing paragraph of the real essay.</p>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("Opening paragraph about software design.");
    expect(result).toContain("<h2>Next section</h2>");
    expect(result).toContain("Closing paragraph of the real essay.");
    expect(result).not.toContain("Acme Cloud");
    expect(result).not.toContain("banner.png");
    expect(result).not.toContain("Try Acme Cloud");
    expect(result).not.toContain("<hr>");
  });

  it("handles leading whitespace, inline markup, and uppercase (Sponsored)", () => {
    const html = [
      "<p>Intro.</p>",
      "<div><hr></div>",
      "<h3><strong> </strong>Explore Northwind Tools (Sponsored).</h3>",
      "<p>Short sponsor blurb for synthetic testing.</p>",
      "<div><hr></div>",
      "<p>Real continuation.</p>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("Intro.");
    expect(result).toContain("Real continuation.");
    expect(result).not.toContain("Northwind");
    expect(result).not.toContain("Short sponsor blurb");
  });

  it("handles prefixed sponsored and ad markers with trailing text", () => {
    for (const marker of [
      "(sponsored) Check out Acme Cloud",
      "(sponsored): Acme Cloud",
      "[Ad] Try Example Suite",
      "(sponsoreret) Reklametekst",
    ]) {
      const result = strip(
        `<p>Intro.</p><hr><p>${marker}</p><p>Promo detail.</p><hr><p>Real ending.</p>`,
      );
      expect(result, marker).toBe("<p>Intro.</p><p>Real ending.</p>");
    }
  });

  it("removes end-of-article sponsored sections with or without a closing divider", () => {
    const withClosing = strip(
      "<p>Main essay.</p><div><hr></div><h3>Widget Suite (sponsored)</h3><p>Check it out.</p><div><hr></div>",
    );
    expect(withClosing).toBe("<p>Main essay.</p>");

    const withoutClosing = strip(
      "<p>Main essay.</p><div><hr></div><h3>Widget Suite (sponsored)</h3><p>Check it out.</p><p>Terms apply.</p>",
    );
    expect(withoutClosing).toBe("<p>Main essay.</p>");
  });

  it("removes top-of-article sponsored-by blocks bounded by hr", () => {
    const result = strip(
      "<p><strong>Sponsored by Acme</strong></p><p>Try Acme today for fast builds.</p><hr><p>Real intro.</p>",
    );
    expect(result).toBe("<p>Real intro.</p>");
  });

  it("does not delete a following major heading when a non-heading sponsor block lacks a closing divider", () => {
    const html = [
      "<p>Intro.</p>",
      "<hr>",
      "<p>Sponsored by Acme</p>",
      "<p>Promo blurb.</p>",
      "<h2>Real section</h2>",
      "<p>Important article paragraph.</p>",
      "<hr>",
      "<p>After divider.</p>",
    ].join("");

    const result = strip(html);
    expect(result).not.toContain("Sponsored by Acme");
    expect(result).toContain("<h2>Real section</h2>");
    expect(result).toContain("Important article paragraph.");
    expect(result).toContain("After divider.");
  });

  it("removes back-to-back sponsored blocks sharing a divider even when the second lacks a closing divider", () => {
    const html = [
      "<p>Main essay.</p>",
      "<hr>",
      "<p>Sponsored by Alpha</p>",
      "<p>Alpha promo copy.</p>",
      "<hr>",
      "<p>Sponsored by Beta</p>",
      "<p>Beta promo copy.</p>",
    ].join("");

    expect(strip(html)).toBe("<p>Main essay.</p>");
  });

  it("stops a heading-scoped sponsored section before the next sibling or higher heading", () => {
    const html = [
      "<p>Intro.</p>",
      "<h3>Acme Cloud (Sponsored)</h3>",
      "<p>Promo text here.</p>",
      "<h4>Included feature</h4>",
      "<p>Promo detail.</p>",
      "<h2>Real section</h2>",
      "<p>Actual article prose.</p>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("Intro.");
    expect(result).toContain("<h2>Real section</h2>");
    expect(result).toContain("Actual article prose.");
    expect(result).not.toContain("Acme Cloud");
    expect(result).not.toContain("Promo text");
    expect(result).not.toContain("Promo detail");
  });

  it("removes only the marker when a sponsored section exceeds element bounds without a closing divider", () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1}.</p>`).join("");
    const result = strip(`<h3>Example Promo (sponsored)</h3>${paragraphs}`);
    expect(result).not.toContain("Example Promo");
    expect(result).toContain("<p>Paragraph 1.</p>");
    expect(result).toContain("<p>Paragraph 12.</p>");
  });

  it("removes Danish sponsored markers", () => {
    for (const marker of [
      "Annonce",
      "Sponsoreret",
      "(Sponsoreret)",
      "Sponsoreret af Eksempel",
      "Betalt indhold",
      "Betalt samarbejde",
    ]) {
      const result = strip(
        `<p>Dansk artikel.</p><hr><p>${marker}</p><p>Reklametekst.</p><hr><p>Fortsættelse.</p>`,
      );
      expect(result, marker).toContain("Dansk artikel.");
      expect(result, marker).toContain("Fortsættelse.");
      expect(result, marker).not.toContain("Reklametekst.");
    }
  });

  it("removes boxed sponsor callouts inside aside and blockquote", () => {
    for (const tag of ["aside", "blockquote"]) {
      const result = strip(
        `<p>Before.</p><${tag}><p>Sponsored by Acme</p><p>Try Acme for your next project.</p></${tag}><p>After.</p>`,
      );
      expect(result, tag).toBe("<p>Before.</p><p>After.</p>");
    }
  });

  it("removes explicit ad and sponsor elements while keeping harmless classes and heading/section ids", () => {
    const html = [
      '<header class="article-header"><p>Title</p></header>',
      '<div class="reading-time shadow-md padding">5 min read</div>',
      '<h2 id="sponsorship">Sponsorship models</h2>',
      '<section id="ads"><p>History of digital ads.</p></section>',
      '<div class="sponsorship-campaign-embed" data-component-name="SponsorshipCampaignToDOM"><p>Embed</p></div>',
      '<div class="ad-slot"><p>Slot</p></div>',
      '<section aria-label="Advertisement"><p>Banner</p></section>',
      '<div id="sponsor-box"><p>Box</p></div>',
      "<p>Body text.</p>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("article-header");
    expect(result).toContain("reading-time shadow-md padding");
    expect(result).toContain("Sponsorship models");
    expect(result).toContain("History of digital ads.");
    expect(result).toContain("Body text.");
    expect(result).not.toContain("SponsorshipCampaignToDOM");
    expect(result).not.toContain("ad-slot");
    expect(result).not.toContain("aria-label=");
    expect(result).not.toContain("sponsor-box");
  });

  it("removes tracking pixels, protocol-relative and absolute ad-network banners, and nested empty wrappers", () => {
    const html = [
      '<figure><picture><img src="https://example.com/pixel.gif" width="1" height="1" alt=""></picture></figure>',
      '<p><a href="https://ad.doubleclick.net/click"><img src="https://example.com/creative.png" alt="Ad"></a></p>',
      '<div><img src="//srv.carbonads.net/static/logo.png" alt=""></div>',
      '<p><a href="//cdn.doubleclick.net/promo">Banner link</a></p>',
      '<p><img src="https://example.com/photo.png" alt="Photo"><a href="https://ad.doubleclick.net/ref">Caption link</a></p>',
      '<p>Read the <a href="https://example.com/docs">documentation</a> and see <img src="https://example.com/diagram.png" alt="Diagram">.</p>',
      '<p>See <a href="https://ad.doubleclick.net/ref">this reference</a> for context.</p>',
    ].join("");

    const result = strip(html);
    expect(result).not.toContain("pixel.gif");
    expect(result).not.toContain("<figure>");
    expect(result).not.toContain("creative.png");
    expect(result).not.toContain("carbonads.net");
    expect(result).not.toContain("Banner link");
    expect(result).not.toContain("<p></p>");
    expect(result).not.toContain("<div></div>");
    expect(result).toContain("photo.png");
    expect(result).toContain("Caption link");
    expect(result).toContain("diagram.png");
    expect(result).toContain("documentation");
    expect(result).toContain("this reference");
  });

  it("does not drop a bare top-level ad link inside a DocumentFragment root", () => {
    const html = '<a href="https://ad.doubleclick.net/promo">Inline reference</a>';
    expect(strip(html)).toContain("Inline reference");
  });

  it("handles nested Readability container divs", () => {
    const html = [
      '<div id="readability-page-1"><div>',
      "<p>Real lead paragraph.</p>",
      "<div><hr></div>",
      "<h3>Example Sponsor (sponsored)</h3>",
      "<p>Sponsor message.</p>",
      "<div><hr></div>",
      "<p>Real second paragraph.</p>",
      "</div></div>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("Real lead paragraph.");
    expect(result).toContain("Real second paragraph.");
    expect(result).not.toContain("Example Sponsor");
    expect(result).not.toContain("Sponsor message.");
  });

  it("preserves articles about advertising, uppercase (AD) acronyms, casual mentions, and prose clauses", () => {
    const html = [
      "<h2>How Online Advertising Works</h2>",
      "<h3>Active Directory (AD)</h3>",
      "<p>The technique is called automatic differentiation (AD).</p>",
      "<h2>Presented by the research team at our annual conference</h2>",
      "<h2>Sponsored by the city, the bridge reopened Monday</h2>",
      "<p>This essay examines digital sponsorship models and newsletter monetization.</p>",
      "<p>Acme is sponsoring the meetup, and seats are free for everyone.</p>",
      "<p>Sponsored by the city, the bridge opened in 1998 and still carries rail traffic.</p>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("How Online Advertising Works");
    expect(result).toContain("Active Directory (AD)");
    expect(result).toContain("automatic differentiation (AD).");
    expect(result).toContain("Presented by the research team at our annual conference");
    expect(result).toContain("Sponsored by the city, the bridge reopened Monday");
    expect(result).toContain("digital sponsorship models");
    expect(result).toContain("Acme is sponsoring the meetup");
    expect(result).toContain("Sponsored by the city, the bridge opened in 1998");
  });

  it("removes only an unbounded standalone Advertisement label inside a short div", () => {
    const html = [
      "<div>",
      "<p>First real paragraph.</p>",
      "<p>Advertisement</p>",
      "<p>Second real paragraph.</p>",
      "<p>Third real paragraph.</p>",
      "</div>",
    ].join("");

    const result = strip(html);
    expect(result).toContain("First real paragraph.");
    expect(result).toContain("Second real paragraph.");
    expect(result).toContain("Third real paragraph.");
    expect(result).not.toContain("Advertisement");
  });
});

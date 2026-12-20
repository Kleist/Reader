import { describe, expect, it } from "vitest";
import indexHtml from "./index.html?raw";
import manifestText from "./public/manifest.webmanifest?raw";

// Paths under public/ as the server serves them, e.g. "/icons/icon-192.png".
const publicFiles = new Set(
  Object.keys(import.meta.glob("./public/**/*")).map((path) => path.slice("./public".length)),
);

type Icon = { src: string; sizes: string; purpose?: string };
const manifest: { icons?: Icon[] } = JSON.parse(manifestText);
const icons = manifest.icons ?? [];

describe("web app manifest", () => {
  // Chrome only offers "Install app" with both of these sizes.
  it.each(["192x192", "512x512"])("lists a %s icon for any purpose", (sizes) => {
    expect(icons).toContainEqual(expect.objectContaining({ sizes, purpose: "any" }));
  });

  it("lists a maskable icon", () => {
    expect(icons).toContainEqual(expect.objectContaining({ purpose: "maskable" }));
  });

  it("references only icon files that exist", () => {
    for (const { src } of icons) expect(publicFiles).toContain(src);
  });
});

describe("index.html", () => {
  it("links only to public files that exist", () => {
    const hrefs = [...indexHtml.matchAll(/<link [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/manifest.webmanifest",
        "/icon.svg",
        "/icons/apple-touch-icon-180.png",
      ]),
    );
    for (const href of hrefs) expect(publicFiles).toContain(href);
  });
});

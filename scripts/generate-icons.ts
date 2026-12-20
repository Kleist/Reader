// Renders src/web/public/icon.svg to the PNG icons in src/web/public/icons/ with the
// Playwright Chromium already used for e2e tests, so no image library is needed.
// Run after editing the SVG: pnpm tsx scripts/generate-icons.ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const publicDir = new URL("../src/web/public/", import.meta.url);
const svg = await readFile(new URL("icon.svg", publicDir), "utf8");

// Maskable and Apple icons are cropped by the platform, so their background fills the square.
const icons = [
  { file: "icon-192.png", size: 192, square: false },
  { file: "icon-512.png", size: 512, square: false },
  { file: "icon-maskable-512.png", size: 512, square: true },
  { file: "apple-touch-icon-180.png", size: 180, square: true },
];

const browser = await chromium.launch();
try {
  for (const { file, size, square } of icons) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const style = `body{margin:0}svg{display:block;width:${size}px;height:${size}px}${square ? "#bg{rx:0}" : ""}`;
    await page.setContent(`<style>${style}</style>${svg}`);
    await page.screenshot({
      path: fileURLToPath(new URL(`icons/${file}`, publicDir)),
      omitBackground: true,
    });
    await page.close();
    console.info(`wrote icons/${file}`);
  }
} finally {
  await browser.close();
}

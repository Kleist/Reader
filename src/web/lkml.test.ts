import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectPatchLang,
  formatLkmlFragment,
  hasUnifiedDiff,
  isLoreUrl,
  segmentEmailLines,
  tokenizeCodeLine,
} from "./lkml.ts";

const originalDocument = globalThis.document;

afterEach(() => {
  if (originalDocument) {
    globalThis.document = originalDocument;
  } else {
    // @ts-expect-error Node test environment has no document global before mocking.
    delete globalThis.document;
  }
});

function createFragment(html: string): DocumentFragment {
  const { document } = parseHTML("<!doctype html><html><body></body></html>");
  globalThis.document = document;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl.content;
}

describe("isLoreUrl", () => {
  it("matches lore.kernel.org URLs only", () => {
    expect(isLoreUrl("https://lore.kernel.org/linux-media/msg@example.org/")).toBe(true);
    expect(isLoreUrl("http://lore.kernel.org/lkml/msg/")).toBe(true);
    expect(isLoreUrl("https://example.com/lore.kernel.org/foo")).toBe(false);
    expect(isLoreUrl("not a url")).toBe(false);
    expect(isLoreUrl(null)).toBe(false);
  });
});

describe("hasUnifiedDiff", () => {
  it("detects git diffs and plain unified diffs", () => {
    expect(hasUnifiedDiff("intro\ndiff --git a/foo.c b/foo.c\nindex 1..2\n")).toBe(true);
    expect(hasUnifiedDiff("--- a/foo.c\n+++ b/foo.c\n@@ -1,2 +1,3 @@\n int x;\n")).toBe(true);
    expect(hasUnifiedDiff("Just a normal email with\n> quoted text\nand ---\n")).toBe(false);
  });
});

describe("segmentEmailLines", () => {
  it("separates prose, attribution+quote blocks, and patch blocks with diffstat", () => {
    const lines = [
      "On Sun, 20 Dec 2026, Alice wrote:",
      "> First quoted line",
      ">",
      "> Second quoted line",
      "",
      "Here is the fix.",
      "",
      "---",
      " drivers/media/widget.c | 2 +-",
      " 1 file changed, 1 insertion(+), 1 deletion(-)",
      "",
      "diff --git a/drivers/media/widget.c b/drivers/media/widget.c",
      "--- a/drivers/media/widget.c",
      "+++ b/drivers/media/widget.c",
      "@@ -1,1 +1,1 @@",
      "-static int old_val = 1;",
      "+static int new_val = 2;",
      "-- ",
      "2.47.0",
    ];
    const segments = segmentEmailLines(lines);
    expect(segments.map((s) => s.kind)).toEqual(["quote", "prose", "patch", "prose"]);
    expect(segments[0]).toEqual({
      kind: "quote",
      attributionLine: 0,
      lines: [1, 2, 3],
    });
    expect(segments[1]).toEqual({
      kind: "prose",
      lines: [5],
    });
    expect(segments[2]).toEqual({
      kind: "patch",
      lines: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    });
    expect(segments[3]).toEqual({
      kind: "prose",
      lines: [17, 18],
    });
  });

  it("ends inline diff blocks before trailing prose, quotes, and cover-letter signatures", () => {
    const inlineLines = [
      "Consider this snippet:",
      "--- a/foo.c",
      "+++ b/foo.c",
      "@@ -1,1 +1,1 @@",
      "-old();",
      "+new();",
      "",
      "After the diff.",
      "> Quoted follow-up",
    ];
    expect(segmentEmailLines(inlineLines).map((s) => s.kind)).toEqual([
      "prose",
      "patch",
      "prose",
      "quote",
    ]);

    const coverLines = [
      "Cover letter intro.",
      "---",
      " drivers/media/widget.c | 2 +-",
      " 1 file changed, 1 insertion(+), 1 deletion(-)",
      "-- ",
      "2.47.0",
    ];
    const coverSegs = segmentEmailLines(coverLines);
    expect(coverSegs.map((s) => s.kind)).toEqual(["prose", "patch", "prose"]);
    expect(coverSegs[2]).toEqual({ kind: "prose", lines: [4, 5] });
  });

  it("does not treat short headings like 'On x86:' as quote attributions", () => {
    const lines = ["On x86:", "> quoted line"];
    expect(segmentEmailLines(lines)).toEqual([
      { kind: "prose", lines: [0] },
      { kind: "quote", lines: [1] },
    ]);
  });

  it("handles standalone quoted replies without attribution", () => {
    const lines = ["> Quoted question", "", "Direct answer."];
    const segments = segmentEmailLines(lines);
    expect(segments).toEqual([
      { kind: "quote", lines: [0] },
      { kind: "prose", lines: [2] },
    ]);
  });
});

describe("detectPatchLang", () => {
  it("detects languages from kernel file paths and falls back to plain", () => {
    expect(detectPatchLang("drivers/media/widget.c")).toBe("c");
    expect(detectPatchLang("rust/kernel/foo.rs")).toBe("rust");
    expect(detectPatchLang("scripts/check.py")).toBe("python");
    expect(detectPatchLang("tools/test.sh")).toBe("shell");
    expect(detectPatchLang("drivers/media/Kconfig")).toBe("kconfig");
    expect(detectPatchLang("Documentation/media/widget.rst")).toBe("plain");
    expect(detectPatchLang(null)).toBe("plain");
  });
});

describe("tokenizeCodeLine", () => {
  it("highlights C keywords, types, strings, numbers, comments, and preprocessor directives", () => {
    expect(tokenizeCodeLine("#include <linux/module.h>", "c")).toEqual([
      { kind: "preproc", text: "#include <linux/module.h>" },
    ]);
    const tokens = tokenizeCodeLine('static u32 count = 42; /* ok */ "hi"', "c");
    expect(tokens).toContainEqual({ kind: "keyword", text: "static" });
    expect(tokens).toContainEqual({ kind: "type", text: "u32" });
    expect(tokens).toContainEqual({ kind: "number", text: "42" });
    expect(tokens).toContainEqual({ kind: "comment", text: "/* ok */" });
    expect(tokens).toContainEqual({ kind: "string", text: '"hi"' });
  });

  it("highlights Rust keywords and types", () => {
    const tokens = tokenizeCodeLine("pub fn open(&mut self) -> Result<u32, Error> { // ok", "rust");
    expect(tokens).toContainEqual({ kind: "keyword", text: "pub" });
    expect(tokens).toContainEqual({ kind: "keyword", text: "fn" });
    expect(tokens).toContainEqual({ kind: "type", text: "Result" });
    expect(tokens).toContainEqual({ kind: "type", text: "u32" });
    expect(tokens).toContainEqual({ kind: "comment", text: "// ok" });
  });

  it("leaves plain text unhighlighted so apostrophes do not open strings", () => {
    expect(tokenizeCodeLine("don't fail here", "plain")).toEqual([
      { kind: "plain", text: "don't fail here" },
    ]);
  });
});

describe("formatLkmlFragment", () => {
  it("keeps --- and +++ lines inside a hunk styled as removed/added lines", () => {
    const frag = createFragment(
      `<pre>--- a/foo.sql
+++ b/foo.sql
@@ -1,2 +1,2 @@
--- old comment
+++ new line
</pre>`,
    );
    expect(formatLkmlFragment(frag, { isLore: false })).toBe(true);
    const patch = frag.querySelector('[data-testid="lkml-patch"]');
    expect(patch).not.toBeNull();
    const rows = Array.from(patch?.children ?? []);
    expect(rows[3]?.className).toContain("bg-rose-950/50");
    expect(rows[3]?.textContent).toBe("--- old comment");
    expect(rows[4]?.className).toContain("bg-emerald-950/50");
    expect(rows[4]?.textContent).toBe("+++ new line");
  });

  it("detects Rust syntax on plain unified diffs with timestamps", () => {
    const frag = createFragment(
      `<pre>--- foo.rs\t2026-12-20
+++ foo.rs\t2026-12-20
@@ -1,1 +1,1 @@
+pub fn bar() {}
</pre>`,
    );
    expect(formatLkmlFragment(frag, { isLore: false })).toBe(true);
    const kw = frag.querySelector(".text-purple-300");
    expect(kw?.textContent).toBe("pub");
  });

  it("styles Link trailers while keeping http(s) links and stripping non-http(s) hrefs", () => {
    const frag = createFragment(
      `<pre>Link: <a href="https://lore.kernel.org/linux-media/msg/">https://lore.kernel.org/linux-media/msg/</a>
Cc: <a href="mailto:dev@example.org">dev@example.org</a>
</pre>`,
    );
    expect(formatLkmlFragment(frag, { isLore: true })).toBe(true);
    const labels = Array.from(frag.querySelectorAll(".text-sky-300")).map((el) => el.textContent);
    expect(labels).toEqual(["Link:", "Cc:"]);
    const anchors = Array.from(frag.querySelectorAll("a"));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute("href")).toBe("https://lore.kernel.org/linux-media/msg/");
    expect(frag.firstElementChild?.textContent).toContain("dev@example.org");
  });

  it("leaves non-lore HTML without a unified diff untouched", () => {
    const frag = createFragment("<pre>just some text</pre>");
    expect(formatLkmlFragment(frag, { isLore: false })).toBe(false);
    expect(frag.querySelector('[data-testid="lkml-patch"]')).toBeNull();
  });
});

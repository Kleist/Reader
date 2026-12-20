import { webUrl } from "./url.ts";

export type PatchLang = "c" | "rust" | "python" | "shell" | "kconfig" | "plain";

export type CodeTokenKind =
  "plain" | "keyword" | "type" | "string" | "comment" | "number" | "preproc";

export type CodeToken = { kind: CodeTokenKind; text: string };

export type EmailSegment =
  | { kind: "prose"; lines: number[] }
  | { kind: "quote"; attributionLine?: number; lines: number[] }
  | { kind: "patch"; lines: number[] };

const TRAILER_RE =
  /^((?:Signed-off|Reviewed|Acked|Tested|Reported|Suggested|Co-developed)-by|Fixes|Link|Cc|Closes|BugLink|Message-Id):\s*(.*)$/i;
const ATTRIBUTION_RE = /(?:\bwrote|\bwrites):\s*$/i;
const DIFF_GIT_RE = /^diff --git /;
const GIT_HEADER_RE =
  /^(?:index [0-9a-f]+\.\.[0-9a-f]+|old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files )/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const DIFFSTAT_LINE_RE = /^\s+\S+\s+\|\s+(?:\d+\s*[+-]*|Bin\b)/;
const DIFFSTAT_SUMMARY_RE =
  /^\s*\d+\s+files?\s+changed(?:,\s+\d+\s+(?:insertion|deletion)s?\([+-]\))*/;

const C_KEYWORDS = new Set([
  "auto",
  "break",
  "case",
  "const",
  "continue",
  "default",
  "do",
  "else",
  "enum",
  "extern",
  "for",
  "goto",
  "if",
  "inline",
  "register",
  "restrict",
  "return",
  "sizeof",
  "static",
  "struct",
  "switch",
  "typedef",
  "typeof",
  "union",
  "volatile",
  "while",
  "NULL",
  "true",
  "false",
]);

const C_TYPES = new Set([
  "void",
  "char",
  "short",
  "int",
  "long",
  "float",
  "double",
  "signed",
  "unsigned",
  "bool",
  "_Bool",
  "size_t",
  "ssize_t",
  "ptrdiff_t",
  "uintptr_t",
  "intptr_t",
  "int8_t",
  "int16_t",
  "int32_t",
  "int64_t",
  "uint8_t",
  "uint16_t",
  "uint32_t",
  "uint64_t",
  "u8",
  "u16",
  "u32",
  "u64",
  "s8",
  "s16",
  "s32",
  "s64",
  "__u8",
  "__u16",
  "__u32",
  "__u64",
  "__s8",
  "__s16",
  "__s32",
  "__s64",
  "__le16",
  "__le32",
  "__le64",
  "__be16",
  "__be32",
  "__be64",
  "atomic_t",
  "spinlock_t",
  "gfp_t",
  "loff_t",
  "ktime_t",
  "dma_addr_t",
  "phys_addr_t",
]);

const RUST_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
]);

const RUST_TYPES = new Set([
  "bool",
  "char",
  "str",
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "usize",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "isize",
  "f32",
  "f64",
  "Result",
  "Option",
  "Ok",
  "Err",
  "Some",
  "None",
  "Vec",
  "String",
  "Box",
  "Arc",
  "Pin",
]);

const PYTHON_KEYWORDS = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "False",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "None",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "True",
  "try",
  "while",
  "with",
  "yield",
]);

const SHELL_KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "in",
  "function",
  "return",
  "exit",
  "export",
  "local",
  "readonly",
]);

const KCONFIG_KEYWORDS = new Set([
  "config",
  "menuconfig",
  "menu",
  "endmenu",
  "choice",
  "endchoice",
  "if",
  "endif",
  "depends",
  "on",
  "select",
  "imply",
  "default",
  "help",
  "bool",
  "tristate",
  "string",
  "int",
  "hex",
  "source",
  "ifeq",
  "ifneq",
  "ifdef",
  "ifndef",
  "else",
  "export",
]);

const TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  plain: "",
  keyword: "text-purple-300",
  type: "text-cyan-300",
  string: "text-emerald-300",
  comment: "text-gray-500 italic",
  number: "text-amber-300",
  preproc: "text-pink-300",
};

/** Returns true when `url` points at lore.kernel.org. */
export function isLoreUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname === "lore.kernel.org"
    );
  } catch {
    return false;
  }
}

/** Detects whether plain text contains a unified diff. */
export function hasUnifiedDiff(text: string): boolean {
  const lines = text.split(/\r?\n/);
  let sawMinus = false;
  let sawPlus = false;
  for (const line of lines) {
    if (DIFF_GIT_RE.test(line)) return true;
    if (/^--- \S+/.test(line)) {
      sawMinus = true;
      sawPlus = false;
    } else if (sawMinus && /^\+\+\+ \S+/.test(line)) {
      sawPlus = true;
    } else if (sawPlus && /^@@ /.test(line)) {
      return true;
    } else {
      sawMinus = false;
      sawPlus = false;
    }
  }
  return false;
}

function parseHunkCounts(line: string): { oldCount: number; newCount: number } | null {
  const match = line.match(HUNK_HEADER_RE);
  if (!match) return null;
  return {
    oldCount: match[1] !== undefined ? Number(match[1]) : 1,
    newCount: match[2] !== undefined ? Number(match[2]) : 1,
  };
}

function isPatchStart(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (DIFF_GIT_RE.test(line)) return true;
  if (
    /^--- \S+/.test(line) &&
    /^\+\+\+ \S+/.test(lines[index + 1] ?? "") &&
    /^@@ /.test(lines[index + 2] ?? "")
  ) {
    return true;
  }
  if (line.trim() === "---") {
    for (let j = index + 1; j < Math.min(lines.length, index + 6); j++) {
      const next = lines[j] ?? "";
      if (DIFF_GIT_RE.test(next) || DIFFSTAT_LINE_RE.test(next) || DIFFSTAT_SUMMARY_RE.test(next)) {
        return true;
      }
    }
  }
  return false;
}

function isOutsideHunkPatchLine(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (line === "-- ") return false;
  if (DIFF_GIT_RE.test(line) || GIT_HEADER_RE.test(line) || HUNK_HEADER_RE.test(line)) return true;
  if (DIFFSTAT_LINE_RE.test(line) || DIFFSTAT_SUMMARY_RE.test(line)) return true;
  if (/^--- \S+/.test(line) && /^\+\+\+ \S+/.test(lines[index + 1] ?? "")) return true;
  if (/^\+\+\+ \S+/.test(line)) return true;
  return false;
}

function isQuoteLine(line: string): boolean {
  return /^\s*>/.test(line);
}

/** Splits email lines into prose, collapsed quote blocks, and unified patch blocks. */
export function segmentEmailLines(lines: readonly string[]): EmailSegment[] {
  const segments: EmailSegment[] = [];
  let proseLines: number[] = [];

  const flushProse = () => {
    while (proseLines.length > 0 && (lines[proseLines[0] ?? 0] ?? "").trim() === "") {
      proseLines.shift();
    }
    while (
      proseLines.length > 0 &&
      (lines[proseLines[proseLines.length - 1] ?? 0] ?? "").trim() === ""
    ) {
      proseLines.pop();
    }
    if (proseLines.length > 0) {
      segments.push({ kind: "prose", lines: proseLines });
      proseLines = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    if (isPatchStart(lines, i)) {
      flushProse();
      const patchLines: number[] = [];
      let oldRem = 0;
      let newRem = 0;
      // Consume the opening "---" separator line of a git-format-patch diffstat block.
      if ((lines[i] ?? "").trim() === "---") {
        patchLines.push(i);
        i += 1;
      }
      while (i < lines.length) {
        const line = lines[i] ?? "";
        if (oldRem > 0 || newRem > 0) {
          patchLines.push(i);
          if (line.startsWith("+")) {
            newRem = Math.max(0, newRem - 1);
          } else if (line.startsWith("-")) {
            oldRem = Math.max(0, oldRem - 1);
          } else if (line.startsWith("\\")) {
            // "\ No newline at end of file" does not consume hunk counts.
          } else {
            oldRem = Math.max(0, oldRem - 1);
            newRem = Math.max(0, newRem - 1);
          }
          i += 1;
          continue;
        }
        const hunk = parseHunkCounts(line);
        if (hunk) {
          oldRem = hunk.oldCount;
          newRem = hunk.newCount;
          patchLines.push(i);
          i += 1;
          continue;
        }
        if (isOutsideHunkPatchLine(lines, i)) {
          patchLines.push(i);
          i += 1;
          continue;
        }
        if (line.trim() === "") {
          let nextNonEmpty = i + 1;
          while (nextNonEmpty < lines.length && (lines[nextNonEmpty] ?? "").trim() === "") {
            nextNonEmpty += 1;
          }
          if (nextNonEmpty < lines.length && isOutsideHunkPatchLine(lines, nextNonEmpty)) {
            while (i < nextNonEmpty) {
              patchLines.push(i);
              i += 1;
            }
            continue;
          }
        }
        break;
      }
      segments.push({ kind: "patch", lines: patchLines });
      continue;
    }

    if (isQuoteLine(lines[i] ?? "")) {
      let attributionLine: number | undefined;
      // Pull in an immediately preceding non-empty attribution line (e.g. "On ..., Alice wrote:").
      let k = proseLines.length - 1;
      while (k >= 0 && (lines[proseLines[k] ?? 0] ?? "").trim() === "") k -= 1;
      if (k >= 0 && ATTRIBUTION_RE.test(lines[proseLines[k] ?? 0] ?? "")) {
        attributionLine = proseLines[k];
        proseLines = proseLines.slice(0, k);
      }
      flushProse();

      const quoteLines: number[] = [];
      while (i < lines.length) {
        const line = lines[i] ?? "";
        if (isQuoteLine(line)) {
          quoteLines.push(i);
          i += 1;
          continue;
        }
        if (line.trim() === "") {
          // Keep blank lines inside a quote only when another quoted line follows.
          let nextNonEmpty = i + 1;
          while (nextNonEmpty < lines.length && (lines[nextNonEmpty] ?? "").trim() === "") {
            nextNonEmpty += 1;
          }
          if (nextNonEmpty < lines.length && isQuoteLine(lines[nextNonEmpty] ?? "")) {
            while (i < nextNonEmpty) {
              quoteLines.push(i);
              i += 1;
            }
            continue;
          }
        }
        break;
      }
      segments.push(
        attributionLine !== undefined
          ? { kind: "quote", attributionLine, lines: quoteLines }
          : { kind: "quote", lines: quoteLines },
      );
      continue;
    }

    proseLines.push(i);
    i += 1;
  }

  flushProse();
  return segments;
}

/** Detects a syntax-highlighting language from a diff file path. */
export function detectPatchLang(filename: string | null): PatchLang {
  if (!filename) return "plain";
  const base = filename.split("/").pop() ?? filename;
  if (/\.rs$/i.test(base)) return "rust";
  if (/\.py$/i.test(base)) return "python";
  if (/\.sh$/i.test(base)) return "shell";
  if (/^(?:Kconfig|Makefile|Kbuild)/i.test(base)) return "kconfig";
  if (/\.(?:c|h|cc|cpp|hpp)$/i.test(base)) return "c";
  return "plain";
}

function keywordsFor(lang: PatchLang): { keywords: Set<string>; types: Set<string> } {
  switch (lang) {
    case "rust":
      return { keywords: RUST_KEYWORDS, types: RUST_TYPES };
    case "python":
      return { keywords: PYTHON_KEYWORDS, types: new Set() };
    case "shell":
      return { keywords: SHELL_KEYWORDS, types: new Set() };
    case "kconfig":
      return { keywords: KCONFIG_KEYWORDS, types: new Set() };
    case "c":
      return { keywords: C_KEYWORDS, types: C_TYPES };
    case "plain":
      return { keywords: new Set(), types: new Set() };
  }
}

/** Tokenizes a single code line from a diff hunk for lightweight syntax highlighting. */
export function tokenizeCodeLine(code: string, lang: PatchLang): CodeToken[] {
  if (lang === "plain" || code.length === 0) return [{ kind: "plain", text: code }];
  const tokens: CodeToken[] = [];
  const { keywords, types } = keywordsFor(lang);
  const hashComment = lang === "python" || lang === "shell" || lang === "kconfig";
  const slashComment = lang === "c" || lang === "rust";

  if (
    lang === "c" &&
    /^\s*#\s*(?:include|define|if|ifdef|ifndef|elif|else|endif|undef|pragma)\b/.test(code)
  ) {
    return [{ kind: "preproc", text: code }];
  }

  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) tokens.push({ kind: "plain", text: code.slice(plainStart, end) });
  };

  while (i < code.length) {
    const ch = code[i] ?? "";
    const next = code[i + 1] ?? "";

    if ((slashComment && ch === "/" && next === "/") || (hashComment && ch === "#")) {
      flushPlain(i);
      tokens.push({ kind: "comment", text: code.slice(i) });
      plainStart = code.length;
      break;
    }

    if (slashComment && ch === "/" && next === "*") {
      flushPlain(i);
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      tokens.push({ kind: "comment", text: code.slice(i, stop) });
      i = stop;
      plainStart = stop;
      continue;
    }

    if (ch === '"' || (ch === "'" && lang !== "rust")) {
      flushPlain(i);
      let j = i + 1;
      while (j < code.length) {
        const cur = code[j];
        if (cur === "\\") {
          j += 2;
          continue;
        }
        j += 1;
        if (cur === ch) break;
      }
      tokens.push({ kind: "string", text: code.slice(i, j) });
      i = j;
      plainStart = j;
      continue;
    }

    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(code[i - 1] ?? ""))) {
      let j = i + 1;
      while (j < code.length && /[0-9a-fA-FxXuUlL._]/.test(code[j] ?? "")) j += 1;
      flushPlain(i);
      tokens.push({ kind: "number", text: code.slice(i, j) });
      i = j;
      plainStart = j;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_]/.test(code[j] ?? "")) j += 1;
      const word = code.slice(i, j);
      const kind: CodeTokenKind | null = keywords.has(word)
        ? "keyword"
        : types.has(word)
          ? "type"
          : null;
      if (kind) {
        flushPlain(i);
        tokens.push({ kind, text: word });
        plainStart = j;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  flushPlain(code.length);
  return tokens;
}

type LineChunk = { text: string; href: string | null };

function extractPreLines(pre: Element): { lines: string[]; chunks: LineChunk[][] } {
  const chunks: LineChunk[][] = [[]];
  const pushText = (text: string, href: string | null) => {
    const parts = text.split(/\r?\n/);
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) chunks.push([]);
      const part = parts[p] ?? "";
      if (part.length > 0) chunks[chunks.length - 1]?.push({ text: part, href });
    }
  };

  const walk = (node: Node, href: string | null) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.tagName.toUpperCase();
      if (tag === "BR") {
        chunks.push([]);
        return;
      }
      const nextHref = tag === "A" ? (el.getAttribute("href") ?? href) : href;
      for (const child of Array.from(el.childNodes)) walk(child, nextHref);
      return;
    }
    pushText(node.textContent ?? "", href);
  };

  for (const node of Array.from(pre.childNodes)) walk(node, null);

  const lines = chunks.map((lineChunks) => lineChunks.map((c) => c.text).join(""));
  return { lines, chunks };
}

function appendLinkSafe(parent: Node, chunks: readonly LineChunk[]) {
  for (const chunk of chunks) {
    const safeHref = webUrl(chunk.href);
    if (safeHref) {
      const a = document.createElement("a");
      a.href = safeHref;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = chunk.text;
      parent.appendChild(a);
    } else {
      parent.appendChild(document.createTextNode(chunk.text));
    }
  }
}

function sliceChunksAfter(chunks: readonly LineChunk[], offset: number): LineChunk[] {
  const out: LineChunk[] = [];
  let seen = 0;
  for (const chunk of chunks) {
    const end = seen + chunk.text.length;
    if (end > offset) {
      const start = Math.max(0, offset - seen);
      out.push({ text: chunk.text.slice(start), href: chunk.href });
    }
    seen = end;
  }
  return out;
}

function renderProseBlock(
  lineIndices: readonly number[],
  lines: readonly string[],
  chunks: readonly LineChunk[][],
): HTMLDivElement {
  const div = document.createElement("div");
  div.className =
    "mt-3 whitespace-pre-wrap break-words font-mono text-sm leading-relaxed text-gray-200";
  lineIndices.forEach((idx, pos) => {
    if (pos > 0) div.appendChild(document.createTextNode("\n"));
    const line = lines[idx] ?? "";
    const lineChunks = chunks[idx] ?? [];
    const trailer = line.match(TRAILER_RE);
    if (trailer?.[1]) {
      const colonIdx = line.indexOf(":");
      const label = document.createElement("span");
      label.className = "text-sky-300";
      label.textContent = line.slice(0, colonIdx + 1);
      div.appendChild(label);
      appendLinkSafe(div, sliceChunksAfter(lineChunks, colonIdx + 1));
    } else {
      appendLinkSafe(div, lineChunks);
    }
  });
  return div;
}

function renderQuoteBlock(
  segment: Extract<EmailSegment, { kind: "quote" }>,
  lines: readonly string[],
  chunks: readonly LineChunk[][],
): HTMLDetailsElement {
  const details = document.createElement("details");
  details.dataset.testid = "lkml-quote";
  details.className =
    "mt-3 rounded border border-gray-800 bg-gray-950/60 px-3 py-2 text-sm text-gray-400";

  const summary = document.createElement("summary");
  summary.className =
    "cursor-pointer select-none text-xs font-medium text-gray-400 hover:text-gray-200";
  const count = segment.lines.filter((idx) => (lines[idx] ?? "").trim().length > 0).length;
  const countLabel = `${count} quoted ${count === 1 ? "line" : "lines"}`;
  if (segment.attributionLine !== undefined) {
    const rawAttr = (lines[segment.attributionLine] ?? "").trim();
    const shortAttr = rawAttr.length > 72 ? `${rawAttr.slice(0, 71)}…` : rawAttr;
    summary.textContent = `${shortAttr} (${countLabel})`;
  } else {
    summary.textContent = `Quoted text (${countLabel})`;
  }
  details.appendChild(summary);

  const body = document.createElement("div");
  body.className =
    "mt-2 whitespace-pre-wrap break-words border-l-2 border-gray-700 pl-3 font-mono text-xs leading-relaxed text-gray-400";
  segment.lines.forEach((idx, pos) => {
    if (pos > 0) body.appendChild(document.createTextNode("\n"));
    appendLinkSafe(body, chunks[idx] ?? []);
  });
  details.appendChild(body);
  return details;
}

function appendTokens(parent: HTMLElement, code: string, lang: PatchLang) {
  for (const token of tokenizeCodeLine(code, lang)) {
    const cls = TOKEN_CLASSES[token.kind];
    if (!cls) {
      parent.appendChild(document.createTextNode(token.text));
    } else {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = token.text;
      parent.appendChild(span);
    }
  }
}

function renderDiffstatLine(row: HTMLSpanElement, line: string) {
  const match = line.match(/^(\s*\S+\s+\|\s+\d+\s*)([+-]*)(.*)$/);
  if (!match) {
    row.textContent = line;
    return;
  }
  row.appendChild(document.createTextNode(match[1] ?? ""));
  const bar = match[2] ?? "";
  for (const run of bar.match(/(\++|-+)/g) ?? []) {
    const span = document.createElement("span");
    span.className = run[0] === "+" ? "text-emerald-400" : "text-rose-400";
    span.textContent = run;
    row.appendChild(span);
  }
  if (match[3]) row.appendChild(document.createTextNode(match[3]));
}

function renderPatchBlock(
  lineIndices: readonly number[],
  lines: readonly string[],
): HTMLPreElement {
  const pre = document.createElement("pre");
  pre.dataset.testid = "lkml-patch";
  pre.className =
    "mt-4 overflow-x-auto rounded border border-gray-800 bg-gray-950 p-3 font-mono text-xs leading-5 whitespace-pre";

  let lang: PatchLang = "plain";
  let oldRem = 0;
  let newRem = 0;

  for (const idx of lineIndices) {
    const line = lines[idx] ?? "";
    const row = document.createElement("span");
    row.className = "block min-h-[1.25rem]";
    const inHunk = oldRem > 0 || newRem > 0;

    if (inHunk) {
      if (line.startsWith("+")) {
        newRem = Math.max(0, newRem - 1);
        row.classList.add("bg-emerald-950/50", "text-emerald-100");
        const sign = document.createElement("span");
        sign.className = "text-emerald-400";
        sign.textContent = "+";
        row.appendChild(sign);
        appendTokens(row, line.slice(1), lang);
      } else if (line.startsWith("-")) {
        oldRem = Math.max(0, oldRem - 1);
        row.classList.add("bg-rose-950/50", "text-rose-100");
        const sign = document.createElement("span");
        sign.className = "text-rose-400";
        sign.textContent = "-";
        row.appendChild(sign);
        appendTokens(row, line.slice(1), lang);
      } else if (line.startsWith("\\")) {
        row.classList.add("text-gray-500");
        row.textContent = line;
      } else {
        oldRem = Math.max(0, oldRem - 1);
        newRem = Math.max(0, newRem - 1);
        row.classList.add("text-gray-300");
        if (line.startsWith(" ")) {
          row.appendChild(document.createTextNode(" "));
          appendTokens(row, line.slice(1), lang);
        } else {
          appendTokens(row, line, lang);
        }
      }
      pre.appendChild(row);
      continue;
    }

    const hunk = parseHunkCounts(line);
    if (DIFF_GIT_RE.test(line)) {
      const fileMatch = line.match(/\sb\/(\S+)$/);
      if (fileMatch?.[1]) lang = detectPatchLang(fileMatch[1]);
      row.classList.add("mt-2", "font-semibold", "text-sky-300");
      row.textContent = line;
    } else if (/^(?:---|\+\+\+)\s/.test(line)) {
      const rawPath = line.slice(4).replace(/\t.*$/, "").trim();
      if (rawPath !== "/dev/null" && line.startsWith("+++ ")) {
        const cleanPath = rawPath.startsWith("b/") ? rawPath.slice(2) : rawPath;
        lang = detectPatchLang(cleanPath);
      }
      row.classList.add("font-semibold", "text-amber-300");
      row.textContent = line;
    } else if (GIT_HEADER_RE.test(line)) {
      row.classList.add("text-gray-400");
      row.textContent = line;
    } else if (hunk) {
      oldRem = hunk.oldCount;
      newRem = hunk.newCount;
      row.classList.add("bg-sky-950/60", "text-sky-300");
      row.textContent = line;
    } else if (DIFFSTAT_LINE_RE.test(line)) {
      row.classList.add("text-gray-400");
      renderDiffstatLine(row, line);
    } else {
      row.classList.add("text-gray-400");
      row.textContent = line;
    }

    pre.appendChild(row);
  }

  return pre;
}

function findSinglePre(fragment: DocumentFragment): Element | null {
  const children = Array.from(fragment.children);
  const only = children.length === 1 ? children[0] : undefined;
  if (!only) return null;
  const tag = only.tagName.toUpperCase();
  if (tag === "PRE") return only;
  if (tag === "DIV") {
    const inner = Array.from(only.children);
    const innerOnly = inner.length === 1 ? inner[0] : undefined;
    if (innerOnly && innerOnly.tagName.toUpperCase() === "PRE") return innerOnly;
  }
  return null;
}

/**
 * Formats a sanitized lore.kernel.org / unified-diff `<pre>` fragment in place:
 * syntax-highlights patches, collapses quoted replies into `<details>`, and keeps
 * links safe. Leaves non-LKML HTML untouched.
 */
export function formatLkmlFragment(
  fragment: DocumentFragment,
  options: { isLore: boolean },
): boolean {
  const pre = findSinglePre(fragment);
  if (!pre) return false;
  const { lines, chunks } = extractPreLines(pre);
  const fullText = lines.join("\n");
  if (!options.isLore && !hasUnifiedDiff(fullText)) return false;

  const segments = segmentEmailLines(lines);
  if (segments.length === 0) return false;

  const container = document.createElement("div");
  for (const segment of segments) {
    switch (segment.kind) {
      case "prose":
        container.appendChild(renderProseBlock(segment.lines, lines, chunks));
        break;
      case "quote":
        container.appendChild(renderQuoteBlock(segment, lines, chunks));
        break;
      case "patch":
        container.appendChild(renderPatchBlock(segment.lines, lines));
        break;
    }
  }
  fragment.replaceChildren(container);
  return true;
}

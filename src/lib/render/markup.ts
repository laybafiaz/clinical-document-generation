// Drafted markdown sometimes carries TeX math ($\text{AUC}_{24}$, $\mu\text{L}$) or inline HTML
// (<span style="color:blue">) copied from a source's layout. Neither is document text: printed as
// written it reads as code, and a math subscript's underscores are taken for emphasis. `tidyMarkup`
// runs before the markdown is lexed and turns both into plain text, marking subscripts and
// superscripts with private-use characters that each renderer turns into its own form.

export const SUB = "\uE000";
export const SUP = "\uE001";
export const END = "\uE002";
const MARKS = /[\uE000-\uE002]/g;

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η",
  theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ",
  sigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", sim: "~", simeq: "≃", equiv: "≡", propto: "∝", infty: "∞", circ: "°", degree: "°",
  to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒", uparrow: "↑", downarrow: "↓",
  ll: "≪", gg: "≫", partial: "∂", sum: "Σ", prod: "Π", int: "∫", sqrt: "√", ldots: "…", cdots: "…", dots: "…",
  percent: "%", prime: "′",
};
const SPACES: Record<string, string> = { ",": " ", ";": " ", ":": " ", " ": " ", quad: " ", qquad: " ", "!": "", left: "", right: "" };
// Commands whose single argument is kept as written.
const WRAPPERS = new Set(["text", "textrm", "textit", "textbf", "mathrm", "mathit", "mathbf", "mathsf", "mathtt", "operatorname", "mbox", "rm", "it", "bf"]);

/** A balanced `{…}` group starting at `start` (an opening brace), or null when it never closes. */
function group(tex: string, start: number): { inner: string; end: number } | null {
  let depth = 0;
  for (let i = start; i < tex.length; i += 1) {
    if (tex[i] === "\\") i += 1;
    else if (tex[i] === "{") depth += 1;
    else if (tex[i] === "}" && --depth === 0) return { inner: tex.slice(start + 1, i), end: i + 1 };
  }
  return null;
}

/** The next argument at `start`: a braced group, a command, or one character. */
function argument(tex: string, start: number): { text: string; end: number } {
  let i = start;
  while (tex[i] === " ") i += 1;
  if (tex[i] === "{") {
    const found = group(tex, i);
    if (found) return { text: texText(found.inner), end: found.end };
  }
  if (tex[i] === "\\") {
    const name = /^\\([A-Za-z]+|.)/.exec(tex.slice(i));
    if (name) return { text: texText(name[0]), end: i + name[0].length };
  }
  return { text: tex[i] ?? "", end: Math.min(i + 1, tex.length) };
}

function script(mark: string, raw: string): string {
  const text = raw.replace(MARKS, ""); // a script inside a script reads at one level
  if (!text) return "";
  if (mark === SUP && /^[°′]+$/.test(text)) return text;
  return `${mark}${text}${END}`;
}

/** TeX math as plain text, with subscripts and superscripts marked. */
export function texText(tex: string): string {
  let out = "";
  let i = 0;
  while (i < tex.length) {
    const ch = tex[i]!;
    if (ch === "\\") {
      const match = /^\\([A-Za-z]+|.)/.exec(tex.slice(i));
      const name = match ? match[1]! : "";
      i += match ? match[0].length : 1;
      if (WRAPPERS.has(name)) {
        const arg = argument(tex, i);
        out += arg.text;
        i = arg.end;
      } else if (name === "frac" || name === "dfrac" || name === "tfrac") {
        const top = argument(tex, i);
        const bottom = argument(tex, top.end);
        out += `${top.text}/${bottom.text}`;
        i = bottom.end;
      } else if (name === "sqrt") {
        const arg = argument(tex, i);
        out += `√${arg.text.length > 1 ? `(${arg.text})` : arg.text}`;
        i = arg.end;
      } else if (name in SPACES) out += SPACES[name];
      else if (name in SYMBOLS) out += SYMBOLS[name];
      else if (/^[A-Za-z]+$/.test(name)) out += name; // \log, \max, \min, \exp and the rest read as words
      else out += name; // \%, \{, \_, \$ and other escaped characters
    } else if (ch === "^" || ch === "_") {
      const arg = argument(tex, i + 1);
      out += script(ch === "^" ? SUP : SUB, arg.text);
      i = arg.end;
    } else if (ch === "{") {
      const found = group(tex, i);
      if (found) {
        out += texText(found.inner);
        i = found.end;
      } else i += 1;
    } else if (ch === "}") i += 1;
    else if (ch === "~") {
      out += " ";
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out.replace(/ {2,}/g, " ");
}

// Markdown would read these inside converted math; the text keeps them as characters.
const escapeMarkdown = (text: string) => text.replace(/[\\*_|`[\]]/g, (ch) => `\\${ch}`);

// A span is math only when it looks like TeX, so "$5 to $10" stays as written.
const looksLikeTex = (body: string) => /[\\^_{}]/.test(body);

const DISPLAY = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;
const INLINE = /\\\((.+?)\\\)|(?<![\\$\w])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\w$])/g;

function mathToText(markdown: string): string {
  const convert = (whole: string, ...bodies: (string | undefined)[]) => {
    const body = bodies.find((item) => typeof item === "string");
    return body !== undefined && (whole.startsWith("\\") || looksLikeTex(body) || whole.startsWith("$$"))
      ? escapeMarkdown(texText(body.trim()))
      : whole;
  };
  return markdown
    .replace(DISPLAY, (whole, a, b) => convert(whole, a, b))
    .replace(INLINE, (whole, a, b) => convert(whole, a, b));
}

const FORMAT_NAMES = "span|font|div|mark|small|big|u|ins|del|s|strike|center|a|abbr|cite|q|p";
const FORMAT_TAGS = new RegExp(`</?(?:${FORMAT_NAMES})\\b[^<>]*>`, "gi");
// The same tags written as entities (&lt;b&gt;), which a drafter sometimes emits; only these names are decoded.
const ENCODED_TAGS = new RegExp(`&lt;(/?(?:${FORMAT_NAMES}|b|strong|i|em|sub|sup)\\b(?:(?!&gt;)[^<>])*)&gt;`, "gi");

function htmlToText(markdown: string): string {
  return markdown
    .replace(ENCODED_TAGS, "<$1>")
    .replace(/<(sub|sup)\b[^<>]*>([^<>]*)<\/\1\s*>/gi, (_whole, tag: string, inner: string) =>
      script(tag.toLowerCase() === "sub" ? SUB : SUP, inner),
    )
    .replace(/<\/?(?:b|strong)\b[^<>]*>/gi, "**")
    .replace(/<\/?(?:i|em)\b[^<>]*>/gi, "*")
    .replace(FORMAT_TAGS, "");
}

/** Drafted markdown with its TeX math and inline formatting HTML made plain text. */
export function tidyMarkup(markdown: string): string {
  return htmlToText(mathToText(markdown.replace(MARKS, "")));
}

/** A `<br>` in any spelling, attributes included. */
export const LINE_BREAK = /<br\b[^<>]*>/i;

/** Whether an HTML token is only a line break. */
export const isLineBreak = (raw: string) => new RegExp(`^${LINE_BREAK.source}$`, "i").test(raw.trim());

/** What a drawn or embedded image the model wrote as HTML shows instead: neither renderer draws one. */
export const FIGURE_NOT_RENDERED = "[Figure not rendered]";
// The note's place while the other tags are dropped: a private-use mark no text keeps (htmlText removes any).
const NOTE = "";
const NOTES = //g;

// A drawing (<svg>, <canvas>) is a note whatever it holds, and so is an <img>; an unclosed drawing tag (marked
// splits inline HTML at each tag) is a note and its closing tag goes. A <figure> keeps what it holds, and is a
// note when it holds nothing else to show.
function figureNotes(raw: string): string {
  return raw
    .replace(/<(svg|canvas)\b[^<>]*>[\s\S]*?<\/\1\s*>/gi, NOTE)
    .replace(/<(?:img|svg|canvas)\b[^<>]*>/gi, NOTE)
    .replace(/<\/(?:svg|canvas)\s*>/gi, "")
    .replace(/<figure\b[^<>]*>([\s\S]*?)<\/figure\s*>/gi, (_whole, inner: string) =>
      inner.includes(NOTE) || inner.replace(/<[^<>]*>/g, "").trim() ? inner : NOTE,
    );
}

/**
 * What an HTML token the markdown kept still shows: a line break stays one (`<br>`, or a newline
 * when `escape` is not given), a drawn or embedded image is the FIGURE_NOT_RENDERED note (in <em>
 * when escaped), and every other tag is dropped for the text it holds.
 */
export function htmlText(raw: string, escape?: (text: string) => string): string {
  const parts = figureNotes(raw.replace(NOTES, ""))
    .split(LINE_BREAK)
    .map((part) => part.replace(/<[^<>]*>/g, ""));
  if (!escape) return parts.join("\n").replace(NOTES, FIGURE_NOT_RENDERED);
  return parts.map((part) => escape(part).replace(NOTES, `<em>${FIGURE_NOT_RENDERED}</em>`)).join("<br>");
}

/** An HTML token's text split at its figure notes, so a Word run can set the note in italics. */
export function htmlPieces(raw: string): { text: string; note?: true }[] {
  return htmlText(raw)
    .split(/(\[Figure not rendered\])/)
    .filter(Boolean)
    .map((text) => (text === FIGURE_NOT_RENDERED ? { text, note: true } : { text }));
}

/** A table's text size, in half-points: smaller as it gains columns, so a wide table still reads on the page. */
export function tableTextSize(columns: number, body: number): number {
  if (columns >= 7) return Math.min(body, 16);
  if (columns >= 5) return Math.min(body, 18);
  return body;
}

/** Text split at its subscript and superscript marks. */
export function scriptParts(text: string): { text: string; script?: "sub" | "sup" }[] {
  const parts: { text: string; script?: "sub" | "sup" }[] = [];
  const pattern = /([\uE000\uE001])([^\uE000-\uE002]*)\uE002/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    if (match[2]) parts.push({ text: match[2], script: match[1] === SUB ? "sub" : "sup" });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.map((part) => ({ ...part, text: part.text.replace(MARKS, "") })).filter((part) => part.text);
}

/** Rendered HTML with its marks as <sub> and <sup>. Marks only ever come from `tidyMarkup`. */
export function scriptHtml(html: string): string {
  return html
    .replace(/([\uE000\uE001])([^\uE000-\uE002]*)\uE002/g, (_whole, mark: string, inner: string) =>
      mark === SUB ? `<sub>${inner}</sub>` : `<sup>${inner}</sup>`,
    )
    .replace(MARKS, "");
}

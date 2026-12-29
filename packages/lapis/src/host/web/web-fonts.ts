// Theme fonts are @font-face on the Web. The collection module of lapis-compiler (virtual:lapisui/styles) calls registerWebFonts at startup:
// one entry per font file, src is Vite's hashed URL (`?url` import), weight / italic / width are metadata read at build time (ranges for variable fonts),
// font-display: swap. With a theme sans its font stack is also the page default.

/** One @font-face. */
export interface WebFontFace {
  /** @font-face family name (lith-font-<name in the theme>). */
  readonly family: string;
  /** URL of the font file. */
  readonly src: string;
  /** CSS format(): truetype / opentype / woff / woff2. */
  readonly format: string;
  /** CSS font-weight ("400", or "100 900" for a variable font). */
  readonly weight: string;
  readonly style: string;
  /** CSS font-stretch ("100%" or "75% 125%"). */
  readonly stretch: string;
}

const css = (s: string): string => JSON.stringify(s);

/** CSS text of the @font-face rules (and the :root default font stack; none when rootStack is empty). */
export function webFontFaceCss(faces: readonly WebFontFace[], rootStack: string): string {
  const rules: string[] = [];
  for (const f of faces) {
    rules.push(`@font-face { font-family: ${css(f.family)}; src: url(${css(f.src)}) format(${css(f.format)}); font-weight: ${f.weight}; font-style: ${f.style}; font-stretch: ${f.stretch}; font-display: swap; }`);
  }
  if (rootStack !== "") rules.push(`:root { font-family: ${rootStack}; }`);
  return rules.join("\n");
}

/** Writes the @font-face rules into a <style data-lapis-fonts> in document.head (replaced on the next call); no effect without a document. */
export function registerWebFonts(faces: readonly WebFontFace[], rootStack: string): void {
  const doc = (globalThis as { document?: { head?: unknown; querySelector?(s: string): unknown; createElement(tag: string): unknown } }).document;
  if (doc === undefined || doc.head === undefined) return;
  const head = doc.head as { appendChild(n: unknown): unknown };
  let style = (doc.querySelector?.("style[data-lapis-fonts]") ?? undefined) as { textContent: string; setAttribute(k: string, v: string): void } | undefined;
  if (style === undefined) {
    style = doc.createElement("style") as { textContent: string; setAttribute(k: string, v: string): void };
    style.setAttribute("data-lapis-fonts", "");
    head.appendChild(style);
  }
  style.textContent = webFontFaceCss(faces, rootStack);
}

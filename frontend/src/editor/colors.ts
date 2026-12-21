// Coloured parts of texts and formulas: \textcolor[HTML]{RRGGBB}{...}, or one of
// xcolor's base names. The server allows exactly these forms (latex.py, TEXTCOLOR_ARG);
// the render keeps them, and the browser preview maps them to what KaTeX understands.

/** xcolor's base colours, with xcolor's own values (CSS names differ: CSS green is darker). */
export const XCOLOR: Record<string, string> = {
  black: '#000000',
  blue: '#0000ff',
  brown: '#bf8040',
  cyan: '#00ffff',
  darkgray: '#404040',
  gray: '#808080',
  green: '#00ff00',
  lightgray: '#bfbfbf',
  lime: '#bfff00',
  magenta: '#ff00ff',
  olive: '#808000',
  orange: '#ff8000',
  pink: '#ffbfbf',
  purple: '#bf0040',
  red: '#ff0000',
  teal: '#008080',
  violet: '#800080',
  white: '#ffffff',
  yellow: '#ffff00',
};

/** The colour argument after \textcolor: "[HTML]{FC6255}" or "{red}". */
const ARG = /^\s*(?:\[\s*HTML\s*\]\s*\{\s*([0-9A-Fa-f]{6})\s*\}|\{\s*([a-z]+)\s*\})\s*/;

/** Read a \textcolor colour argument at the start of `s`: its CSS colour and length. */
export function readColorArg(s: string): { color: string; length: number } | null {
  const m = ARG.exec(s);
  if (!m) return null;
  const color = m[1] ? `#${m[1].toLowerCase()}` : XCOLOR[m[2]];
  return color ? { color, length: m[0].length } : null;
}

/** LaTeX for KaTeX: \textcolor[HTML]{FC6255} and xcolor names become \textcolor{#fc6255}. */
export function forKatex(latex: string): string {
  if (!latex.includes('textcolor')) return latex;
  const re = /\\textcolor(?![A-Za-z])/g;
  let out = '';
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latex))) {
    const after = m.index + m[0].length;
    const arg = readColorArg(latex.slice(after));
    out += latex.slice(i, m.index) + '\\textcolor';
    i = after;
    if (arg) {
      out += `{${arg.color}}`;
      i = after + arg.length;
      re.lastIndex = i;
    }
  }
  return out + latex.slice(i);
}

/** "#fc6255" -> "FC6255", as \textcolor[HTML] wants it. */
function hexArg(color: string): string {
  return color.replace('#', '').toUpperCase();
}

const WRAP_HEAD = /\\textcolor\s*(?:\[\s*HTML\s*\]\s*)?\{[^{}]*\}\s*\{$/;
const WRAP_WHOLE = /^\\textcolor\s*(?:\[\s*HTML\s*\]\s*)?\{[^{}]*\}\s*\{([\s\S]*)\}$/;

function balanced(s: string): boolean {
  let depth = 0;
  let dollars = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++; // an escaped character (\{, \$...) or the first letter of a command
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
    else if (c === '$') dollars++;
  }
  return depth === 0 && dollars % 2 === 0;
}

/**
 * Colour the selected part of a source: wrap it in \textcolor[HTML]{..}{..}, or change
 * the colour of the \textcolor it already is (or is the inside of). `color` null removes
 * the colour. Returns the new source and the new selection, or null when the selection
 * cuts a group or a $...$ in two (wrapping it would break the LaTeX).
 */
export function colorSelection(
  src: string,
  start: number,
  end: number,
  color: string | null,
): { value: string; start: number; end: number } | null {
  const sel = src.slice(start, end);
  if (!sel.trim()) return null;
  const head = color ? `\\textcolor[HTML]{${hexArg(color)}}{` : '';
  // The selection is a whole \textcolor{..}{..}: recolour or unwrap it.
  const whole = WRAP_WHOLE.exec(sel);
  if (whole && balanced(whole[1])) {
    const inner = whole[1];
    const value = src.slice(0, start) + (color ? `${head}${inner}}` : inner) + src.slice(end);
    return { value, start, end: start + (color ? head.length + inner.length + 1 : inner.length) };
  }
  if (!balanced(sel)) return null;
  // The selection is the inside of a \textcolor: change that one.
  const before = WRAP_HEAD.exec(src.slice(0, start));
  if (before && src[end] === '}') {
    const from = start - before[0].length;
    const value = src.slice(0, from) + (color ? head + sel + '}' : sel) + src.slice(end + 1);
    const s = from + head.length;
    return { value, start: s, end: s + sel.length };
  }
  if (!color) return null; // nothing coloured here
  const value = src.slice(0, start) + head + sel + '}' + src.slice(end);
  return { value, start: start + head.length, end: start + head.length + sel.length };
}

/** Remove \textcolor wrappers for a plain-text label: "\textcolor[HTML]{FC6255}{mot}" reads "{mot}". */
export function stripColors(s: string): string {
  return s.replace(/\\textcolor\s*(?:\[\s*HTML\s*\]\s*)?\{[^{}]*\}/g, '');
}

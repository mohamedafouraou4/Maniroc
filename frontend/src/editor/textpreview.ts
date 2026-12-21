// Instant preview of a LaTeX text object: paragraphs, \textbf-style commands,
// escaped symbols and inline $…$ math (KaTeX). It approximates what the
// render's minipage shows; the server checks the source with the same allowlist.
import katex from 'katex';
import { forKatex, readColorArg } from './colors';

const STYLE: Record<string, string> = {
  textbf: 'font-weight:bold',
  textit: 'font-style:italic',
  emph: 'font-style:italic',
  underline: 'text-decoration:underline',
  textrm: '',
  textsf: 'font-family:KaTeX_SansSerif',
  texttt: 'font-family:KaTeX_Typewriter',
  textsc: 'font-variant:small-caps',
};

const SYMBOL: Record<string, string> = {
  '%': '%',
  $: '$',
  '&': '&amp;',
  '#': '#',
  _: '_',
  '{': '{',
  '}': '}',
  ' ': ' ',
  ',': ' ',
};

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function math(src: string): string {
  return katex.renderToString(forKatex(src) || '\\;', {
    displayMode: false,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    maxSize: 20,
    maxExpand: 200,
    output: 'html',
  });
}

function paragraph(src: string): string {
  let i = 0;
  const seq = (inGroup: boolean): string => {
    let out = '';
    while (i < src.length) {
      const c = src[i];
      if (c === '}' && inGroup) {
        i++;
        return out;
      }
      if (c === '{') {
        i++;
        out += seq(true);
        continue;
      }
      if (c === '$') {
        const j = src.indexOf('$', i + 1);
        if (j < 0) {
          out += esc(src.slice(i));
          i = src.length;
          break;
        }
        out += math(src.slice(i + 1, j));
        i = j + 1;
        continue;
      }
      if (c === '\\') {
        const next = src[i + 1] ?? '';
        if (next === '\\') {
          out += '<br>';
          i += 2;
          continue;
        }
        if (next in SYMBOL) {
          out += SYMBOL[next];
          i += 2;
          continue;
        }
        const m = /^\\([A-Za-z]+)\s*/.exec(src.slice(i));
        if (m) {
          i += m[0].length;
          if (m[1] === 'textcolor') {
            // The colour is checked by readColorArg (a hex value or a known name) before use in style.
            const arg = readColorArg(src.slice(i));
            if (arg && src[i + arg.length] === '{') {
              i += arg.length + 1;
              out += `<span style="color:${arg.color}">${seq(true)}</span>`;
            }
            continue;
          }
          if (m[1] in STYLE && src[i] === '{') {
            i++;
            const inner = seq(true);
            out += STYLE[m[1]] ? `<span style="${STYLE[m[1]]}">${inner}</span>` : inner;
          }
          continue; // other commands have no visible text of their own
        }
        i++;
        continue;
      }
      if (c === '~') {
        out += '&nbsp;';
        i++;
        continue;
      }
      if (src.startsWith('---', i)) {
        out += '—';
        i += 3;
        continue;
      }
      if (src.startsWith('--', i)) {
        out += '–';
        i += 2;
        continue;
      }
      if (src.startsWith('``', i) || src.startsWith("''", i)) {
        out += src[i] === '`' ? '“' : '”';
        i += 2;
        continue;
      }
      if (c === "'" || c === '`') {
        out += c === "'" ? '’' : '‘';
        i++;
        continue;
      }
      out += c === '\n' || c === '\t' ? ' ' : esc(c);
      i++;
    }
    return out;
  };
  return seq(false);
}

const cache = new Map<string, string>();

/** HTML for a text object's source (cached, as the stage re-renders on every frame). */
export function textToHtml(src: string): string {
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  const html = src
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${paragraph(p)}</p>`)
    .join('');
  if (cache.size > 300) cache.clear();
  cache.set(src, html);
  return html;
}

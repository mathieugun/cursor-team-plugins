'use strict';

// Shared frontmatter parsing: splitting, comment stripping, and reading a single field.
// Pure: never requires `vscode` or other `lib/` modules.

// Splits a file the way gray-matter does. { frontmatter: null | { lines, closed }, body }
function splitFrontmatter(text) {
  let t = String(text);
  if (t.charCodeAt(0) === 0xfeff) {
    t = t.slice(1);
  }
  t = t.replace(/\r\n?/g, '\n');
  if (!t.startsWith('---') || t[3] === '-') {
    return { frontmatter: null, body: t };
  }
  const lines = t.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].startsWith('---')) {
      return { frontmatter: { lines: lines.slice(1, i), closed: true }, body: lines.slice(i + 1).join('\n') };
    }
  }
  return { frontmatter: { lines: lines.slice(1), closed: false }, body: '' };
}

// Cuts a plain scalar's comment: from the first '#' that follows a space or a tab.
function stripComment(text) {
  const m = /[ \t]#/.exec(text);
  return (m ? text.slice(0, m.index) : text).trimEnd();
}

// Folds lines the YAML way: blank lines are '', leading blank lines are ignored, consecutive non-blank lines are joined
// by one space, and a run of n blank lines between two non-blank lines gives n newlines instead of the space.
function fold(lines) {
  let out = '';
  let blanks = 0;
  for (const l of lines) {
    if (l === '') {
      blanks++;
      continue;
    }
    out = out === '' ? l : out + (blanks > 0 ? '\n'.repeat(blanks) : ' ') + l;
    blanks = 0;
  }
  return out;
}

// A value of the frontmatter (key: a plain word such as `description` or `name`) from pre-split frontmatter lines: a
// plain, quoted (on one line), folded (>) or literal (|) value. A plain value may continue on indented lines. A quoted
// value over several lines is not handled (only its first line is read).
function frontmatterFieldFromLines(lines, key) {
  if (!Array.isArray(lines) || lines.length === 0) {
    return '';
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = new RegExp(`^${key}:\\s*(.*)$`).exec(line);
    if (!m) {
      continue;
    }
    const v = m[1].trim();
    const more = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '' || l[0] === ' ' || l[0] === '\t') {
        more.push(l);
      } else {
        break;
      }
    }
    const lead = (l) => /^[ \t]*/.exec(l)[0].length;
    const header = stripComment(v);
    if (/^[|>][1-9+-]{0,2}$/.test(header)) {
      while (more.length > 0 && more[more.length - 1].trim() === '') {
        more.pop();
      }
      if (more.length === 0) {
        return '';
      }
      const indent = lead(more.find((l) => l.trim() !== ''));
      const block = more.map((l) => (l.trim() === '' ? '' : l.slice(Math.min(indent, lead(l)))));
      return (header[0] === '|' ? block.join('\n') : fold(block)).trimEnd();
    }
    if (v[0] === '"' || v[0] === "'") {
      const q = v[0];
      for (let c = 1; c < v.length; c++) {
        if (q === '"' && v[c] === '\\') {
          c++;
          continue;
        }
        if (v[c] === q) {
          if (q === "'" && v[c + 1] === "'") {
            c++;
            continue;
          }
          if (/^[ \t]*(#.*)?$/.test(v.slice(c + 1))) {
            return v.slice(1, c);
          }
          break;
        }
      }
      return v;
    }
    const first = v[0] === '#' ? '' : stripComment(v);
    let started = first !== '';
    let ended = started && /[ \t]#/.test(v);
    const parts = [first];
    for (const l of more) {
      if (ended) {
        break;
      }
      if (/^[ \t]*#/.test(l)) {
        if (started) {
          break;
        }
        continue;
      }
      if (l.trim() === '') {
        parts.push('');
      } else {
        parts.push(stripComment(l.trim()));
        started = true;
        if (/[ \t]#/.test(l)) {
          ended = true;
        }
      }
    }
    return fold(parts).trimEnd();
  }
  return '';
}

function frontmatterField(text, key) {
  const { frontmatter } = splitFrontmatter(text);
  return frontmatter ? frontmatterFieldFromLines(frontmatter.lines, key) : '';
}

const frontmatterDescription = (text) => frontmatterField(text, 'description');

module.exports = {
  splitFrontmatter,
  stripComment,
  frontmatterFieldFromLines,
  frontmatterField,
  frontmatterDescription,
};

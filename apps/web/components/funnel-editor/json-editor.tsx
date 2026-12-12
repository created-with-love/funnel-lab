'use client';

import { useRef, useState } from 'react';
import styles from './funnel-editor.module.css';

/** Line (1-based) of a JSON.parse error: "… at position 123" (V8) or "… at line 5 column 3" (Firefox). */
export function syntaxErrorLine(text: string, message: string): number | null {
  // Anchored: V8 quotes a piece of the source in some messages, and that piece may contain "line 12" too.
  const line = /\(line (\d+) column \d+\)|at line (\d+) column \d+ of the JSON data$/.exec(message);
  if (line) return Number(line[1] ?? line[2]);
  const position = /at position (\d+)/.exec(message);
  if (position) return text.slice(0, Number(position[1])).split('\n').length;
  // V8 sometimes gives no position, only a quoted piece of the source around the bad token, with "..." where it
  // was cut: `Unexpected token 'x', ..."tions": [ x\n  "... is not valid JSON` (the whole text when it is short).
  const quoted = /^Unexpected token '([\s\S])', (\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not valid JSON$/.exec(message);
  if (!quoted) return null;
  const token = quoted[1]!;
  const cut = !!quoted[2]; // cut at the start: about 10 characters of context sit before the token
  const piece = quoted[3]!;
  const at = text.indexOf(piece); // the first occurrence: a repeated piece may point at the wrong copy
  if (at === -1) return null;
  const offset = Math.max(0, piece.indexOf(token, cut ? 9 : 0));
  return text.slice(0, at + offset).split('\n').length;
}

/**
 * Line where a path like ["steps", 2, "options", 0, "label"] sits in valid JSON text; if the path does not exist (a
 * missing field), the line of the deepest part that does. Lets schema errors light up the right line.
 */
export function lineOfPath(text: string, path: (string | number)[]): number | null {
  let i = 0;
  const space = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  const string = () => {
    const start = ++i;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    return JSON.parse(`"${text.slice(start, i++)}"`) as string;
  };
  const skip = (): void => {
    space();
    const c = text[i];
    if (c === '"') return void string();
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      i++;
      space();
      if (text[i] === close) return void i++;
      for (;;) {
        if (c === '{') {
          space();
          string();
          space();
          i++; // :
        }
        skip();
        space();
        if (text[i++] !== ',') return;
      }
    }
    while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
  };
  /** Position of the deepest found part of `rest`, starting at the value under the cursor. */
  const find = (rest: (string | number)[]): number => {
    space();
    const here = i;
    if (rest.length === 0) return here;
    const [head, ...tail] = rest;
    const c = text[i];
    if (c !== '{' && c !== '[') return here;
    i++;
    space();
    if (text[i] === (c === '{' ? '}' : ']')) return here;
    for (let index = 0; ; index++) {
      let key: string | number = index;
      let keyAt = i;
      if (c === '{') {
        space();
        keyAt = i;
        key = string();
        space();
        i++; // :
      }
      if (key === head) {
        if (tail.length === 0) {
          space();
          return c === '{' ? keyAt : i;
        }
        return find(tail);
      }
      skip();
      space();
      if (text[i++] !== ',') return here;
    }
  };
  try {
    return text.slice(0, find(path)).split('\n').length;
  } catch {
    return null;
  }
}

const LINE = 20; // px, the same in the textarea, the gutter and the highlight layer

/**
 * The funnel config as text: line numbers, lines with problems highlighted, and whole-config copy, paste and format.
 * Every keystroke is checked by the page (the same checks as the API).
 */
export function JsonEditor({
  text,
  onChange,
  readOnly,
  errorLines,
  status,
}: {
  text: string;
  onChange: (text: string) => void;
  readOnly: boolean;
  errorLines: Set<number>;
  status: { ok: boolean; text: string };
}) {
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const lines = text.split('\n').length;

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(null), 2000);
  };
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      flash('Copied the whole config');
    } catch {
      area.current?.select(); // clipboard blocked: select it so Ctrl/⌘+C works
      flash('Selected: press Ctrl/⌘+C');
    }
  }
  async function paste() {
    try {
      const pasted = await navigator.clipboard.readText();
      if (!pasted.trim()) return flash('The clipboard is empty');
      // A programmatic change has no undo in the textarea: ask before throwing the current text away.
      if (pasted === text || !confirm('Replace the whole config with what is in the clipboard?')) return;
      onChange(pasted);
      flash('Replaced with the clipboard');
    } catch {
      area.current?.select(); // reading the clipboard needs permission: select, so Ctrl/⌘+V replaces everything
      flash('Selected: press Ctrl/⌘+V to replace');
    }
  }
  function format() {
    try {
      onChange(JSON.stringify(JSON.parse(text), null, 2));
    } catch {
      flash('Fix the JSON first');
    }
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className={status.ok ? styles.ok : styles.bad} id="json-status" data-testid="json-status">
          {status.ok ? '✓' : '✕'} {status.text}
        </span>
        <div className="row" style={{ gap: 6 }}>
          {notice && <span className="muted small">{notice}</span>}
          <button type="button" className="btn btn-small" onClick={copy}>Copy all</button>
          {!readOnly && (
            <>
              <button type="button" className="btn btn-small" onClick={paste}>Paste</button>
              <button type="button" className="btn btn-small" onClick={format}>Format</button>
            </>
          )}
        </div>
      </div>
      <div className={styles.code} data-invalid={!status.ok || undefined}>
        <div className={styles.gutter} aria-hidden="true" style={{ transform: `translateY(${-scroll.top}px)` }}>
          {Array.from({ length: lines }, (_, n) => (
            <div key={n} className={errorLines.has(n + 1) ? styles.gutterBad : undefined} style={{ height: LINE }}>
              {n + 1}
            </div>
          ))}
        </div>
        <div className={styles.marks} aria-hidden="true" style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}>
          {[...errorLines].map((line) => (
            <div key={line} className={styles.mark} style={{ top: (line - 1) * LINE }} />
          ))}
        </div>
        <textarea
          ref={area}
          aria-label="Config (JSON)"
          className={styles.area}
          spellCheck={false}
          wrap="off"
          value={text}
          readOnly={readOnly}
          aria-invalid={!status.ok}
          aria-describedby="json-status"
          onChange={(e) => onChange(e.target.value)}
          onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft })}
        />
      </div>
    </div>
  );
}

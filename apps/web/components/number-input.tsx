'use client';

import { useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  value: number | undefined;
  /** Called with every text that parses; with undefined when the field is emptied, if `optional`. */
  onChange: (value: number | undefined) => void;
  /** Empty means "no value" (e.g. "max answers: any") rather than "not typed yet". */
  optional?: boolean;
};

/**
 * A number field that can be cleared and retyped. Controlled straight from a number, an emptied field snaps back to the
 * old value and the next keystrokes append to it (6.99 → clear → "7" shows "6.997"…). Here the raw text is kept while
 * the field is being edited, a number is committed whenever the text parses, and blur shows the committed value again.
 */
export function NumberInput({ value, onChange, optional, onBlur, ...rest }: Props) {
  const [text, setText] = useState<string | null>(null); // null: not being edited, show `value`
  return (
    <input
      {...rest}
      type="number"
      value={text ?? (value === undefined ? '' : String(value))}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        // Half-typed ("-", "1e"): the browser reports "" with badInput set. Not a cleared field: commit nothing yet.
        if (e.target.validity.badInput) return;
        if (raw.trim() === '') {
          if (optional) onChange(undefined);
        } else if (Number.isFinite(Number(raw))) onChange(Number(raw));
      }}
      onBlur={(e) => {
        setText(null);
        onBlur?.(e);
      }}
    />
  );
}

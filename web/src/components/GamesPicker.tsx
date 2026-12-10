import { useEffect, useRef, useState } from "react";

interface GamesPickerProps {
  value: number;                 // 0 = all games
  onChange: (n: number) => void;
  presets?: number[];
  min?: number;
}

export const gamesLabel = (n: number) => (n ? `Last ${n} games` : "All games");

/** A dropdown like a <select>, whose last row is "Other": type any number of games in it.
 *  Fewer than `min` shows a warning inside the menu and changes nothing. */
export function GamesPicker({ value, onChange, presets = [5, 10, 20, 30, 50], min = 5 }: GamesPickerProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const box = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setText(value && !presets.includes(value) ? String(value) : "");
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const n = Number(text);
  const valid = text.trim() !== "" && Number.isInteger(n) && n >= min;
  const bad = text.trim() !== "" && !valid;
  const pick = (v: number) => {
    onChange(v);
    setOpen(false);
  };

  return (
    <div className="gpick" ref={box}>
      <button
        type="button"
        className="gpick-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Count each player's last games"
        onClick={() => setOpen((o) => !o)}
      >
        {gamesLabel(value)} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="gpick-menu" role="listbox">
          {[0, ...presets].map((v) => (
            <button
              key={v}
              type="button"
              role="option"
              aria-selected={v === value}
              className="gpick-opt"
              onClick={() => pick(v)}
            >
              {gamesLabel(v)}
            </button>
          ))}
          <form
            className={`gpick-other${bad ? " bad" : ""}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (valid) pick(n);
            }}
            onClick={() => input.current?.focus()}
          >
            <span>Other: last</span>
            <input
              ref={input}
              type="number"
              min={min}
              step={1}
              inputMode="numeric"
              placeholder={`${min}+`}
              value={text}
              aria-label="Number of games"
              aria-invalid={bad}
              onChange={(e) => {
                setText(e.target.value);
                const v = Number(e.target.value);
                if (Number.isInteger(v) && v >= min) onChange(v);    // applies as you type
              }}
            />
            <span>games</span>
            {bad && (
              <small role="alert">
                ⚠️ Enter a whole number of {min} or more. The table still shows {gamesLabel(value).toLowerCase()}.
              </small>
            )}
          </form>
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type { TabId } from "../types";

interface PinLockProps {
  tab: TabId;
  onUnlock: (pin: string, remember: boolean) => Promise<void>;
  onCancel: () => void;
}

export function PinLock({ tab, onUnlock, onCancel }: PinLockProps) {
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(true);
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [tab]);

  const promptText =
    tab === "delete"
      ? "Enter the group PIN to delete matches."
      : tab === "standings"
        ? "Enter the group PIN to edit or delete a result."
        : "Enter the group PIN to add or remove players.";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const v = value.trim();
    if (!v || busy) return;
    setBusy(true);
    setMsg({ text: "Checking…" });
    try {
      await onUnlock(v, remember);
      setValue("");
      setMsg({ text: "" });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Wrong PIN.", tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="lock">
      <div className="card lock">
        <div className="pad" id="unlock">
          <p style={{ margin: "0 0 10px", color: "var(--muted)", fontSize: 13 }}>{promptText}</p>
          <form className="row" onSubmit={handleSubmit} autoComplete="off">
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              placeholder="Group PIN"
              aria-label="Group PIN"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
            />
            <button className="btn" disabled={busy}>
              Unlock
            </button>
            {tab !== "delete" && (
              <button className="btn ghost" type="button" onClick={onCancel}>
                Cancel
              </button>
            )}
          </form>
          <label className="check" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />{" "}
            Remember on this device
          </label>
          <div className={`msg ${msg.tone || ""}`}>{msg.text}</div>
        </div>
      </div>
    </section>
  );
}

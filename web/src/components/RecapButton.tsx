import { useRef, useState } from "react";
import type { DateRange, Match } from "../types";
import { periodLink, recapText } from "../lib/extras";

interface RecapButtonProps {
  matches: Match[];
  range: DateRange;
  title: string;
}

/** "Share recap": a group chat message for the period, which can be edited before copying. */
export function RecapButton({ matches, range, title }: RecapButtonProps) {
  const box = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const canShare = typeof navigator !== "undefined" && "share" in navigator;

  function open() {
    setText(recapText(matches, range, title, periodLink(range)));
    setMsg({ text: "" });
    box.current?.showModal();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMsg({ text: "Copied. Paste it in the group chat!", tone: "good" });
    } catch {
      area.current?.focus();
      area.current?.select();
      setMsg({ text: "Couldn't copy by itself: copy the selected text.", tone: "bad" });
    }
  }

  async function share() {
    try {
      await navigator.share({ text });
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        setMsg({ text: "Sharing isn't available here: use Copy.", tone: "bad" });
      }
    }
  }

  return (
    <>
      <button type="button" className="btn sm" onClick={open}>
        💬 Share recap
      </button>
      <dialog ref={box} className="sheet" aria-labelledby="recap-h">
        <h2 id="recap-h">Recap for the group chat</h2>
        <textarea
          ref={area}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Recap, edit it if you like"
        />
        <div className="row">
          {canShare && (
            <button type="button" className="btn" onClick={share}>
              Share
            </button>
          )}
          <button type="button" className="btn" onClick={copy}>
            Copy
          </button>
          <button type="button" className="btn ghost" onClick={() => box.current?.close()} autoFocus>
            Close
          </button>
        </div>
        <div className={`msg ${msg.tone || ""}`.trim()} role="status">
          {msg.text}
        </div>
      </dialog>
    </>
  );
}

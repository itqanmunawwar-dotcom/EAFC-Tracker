import { useEffect, useRef, useState } from "react";

interface PhotoCropModalProps {
  playerName: string;
  file?: File | null;
  imageUrl?: string | null;
  onChangePhoto: () => void;
  onCancel: () => void;
  onSave: (blob: Blob) => Promise<void>;
}

const VIEW_SIZE = 260;
const OUT_SIZE = 256;

export function PhotoCropModal({
  playerName,
  file,
  imageUrl,
  onChangePhoto,
  onCancel,
  onSave,
}: PhotoCropModalProps) {
  const [src, setSrc] = useState("");
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    setNat(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setErr("");
    if (file) {
      const url = URL.createObjectURL(file);
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    }
    setSrc(imageUrl || "");
  }, [file, imageUrl]);

  const baseScale = nat ? Math.max(VIEW_SIZE / nat.w, VIEW_SIZE / nat.h) : 1;
  const scale = baseScale * zoom;
  const dispW = nat ? nat.w * scale : VIEW_SIZE;
  const dispH = nat ? nat.h * scale : VIEW_SIZE;
  const imgLeft = (VIEW_SIZE - dispW) / 2 + offset.x;
  const imgTop = (VIEW_SIZE - dispH) / 2 + offset.y;

  function clampOffset(x: number, y: number, z = zoom) {
    if (!nat) return { x: 0, y: 0 };
    const s = Math.max(VIEW_SIZE / nat.w, VIEW_SIZE / nat.h) * z;
    const maxX = Math.max(0, (nat.w * s - VIEW_SIZE) / 2);
    const maxY = Math.max(0, (nat.h * s - VIEW_SIZE) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }

  function handleZoomChange(nextZoom: number) {
    const z = Math.max(1, Math.min(3, nextZoom));
    setZoom(z);
    setOffset((prev) => clampOffset(prev.x, prev.y, z));
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const nx = d.origX + (e.clientX - d.startX);
    const ny = d.origY + (e.clientY - d.startY);
    setOffset(clampOffset(nx, ny));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  }

  async function handleSave() {
    const img = imgRef.current;
    if (!img || !nat) return;
    setSaving(true);
    setErr("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = OUT_SIZE;
      canvas.height = OUT_SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not process image.");

      const ratio = OUT_SIZE / VIEW_SIZE;
      ctx.drawImage(img, imgLeft * ratio, imgTop * ratio, dispW * ratio, dispH * ratio);

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Could not encode image."))),
          "image/jpeg",
          0.85
        );
      });

      await onSave(blob);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed.");
      setSaving(false);
    }
  }

  return (
    <div
      className="crop-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Adjust photo for ${playerName}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onCancel();
      }}
    >
      <div className="crop-modal card">
        <div className="crop-head">
          <h3>Adjust photo · {playerName}</h3>
          <p className="sub">Drag to align inside the frame, and use the slider to zoom.</p>
        </div>

        <div
          className="crop-stage"
          style={{ width: VIEW_SIZE, height: VIEW_SIZE }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={(e) => {
            e.preventDefault();
            handleZoomChange(zoom + (e.deltaY < 0 ? 0.12 : -0.12));
          }}
        >
          {src && (
            <img
              ref={imgRef}
              src={src}
              alt=""
              crossOrigin="anonymous"
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                setNat({ w: el.naturalWidth, h: el.naturalHeight });
                setZoom(1);
                setOffset({ x: 0, y: 0 });
              }}
              style={{
                width: dispW,
                height: dispH,
                transform: `translate(${imgLeft}px, ${imgTop}px)`,
              }}
            />
          )}
          <div className="crop-mask" aria-hidden="true" />
        </div>

        <label className="crop-zoom">
          <span>Zoom</span>
          <input
            type="range"
            min={1}
            max={3}
            step={0.02}
            value={zoom}
            onChange={(e) => handleZoomChange(parseFloat(e.target.value))}
          />
          <small>{Math.round(zoom * 100)}%</small>
        </label>

        {err && <div className="msg bad">{err}</div>}

        <div className="crop-actions">
          <button
            type="button"
            className="btn ghost sm"
            style={{ marginRight: "auto" }}
            onClick={onChangePhoto}
            disabled={saving}
          >
            Change photo
          </button>
          <button type="button" className="btn ghost sm" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={handleSave}
            disabled={saving || !nat}
          >
            {saving ? "Uploading…" : "Save photo"}
          </button>
        </div>
      </div>
    </div>
  );
}

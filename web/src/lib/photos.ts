import { useEffect, useState } from "react";

const PHOTO_TYPES = ["jpg", "jpeg", "png", "webp"];
const STORAGE_KEY = "fifa-player-photos";
const cache: Record<string, string> = {};
const listeners = new Set<() => void>();

function loadStored(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveStored(map: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota / storage errors
  }
}

const stored = loadStored();
for (const [k, v] of Object.entries(stored)) {
  if (v) cache[k] = v;
}

function slugOf(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

function notify(): void {
  listeners.forEach((fn) => fn());
}

export function getPlayerPhoto(name: string): string {
  const slug = slugOf(name);
  return slug ? cache[slug] || "" : "";
}

export function setPlayerPhoto(name: string, dataUrl: string | null): void {
  const slug = slugOf(name);
  if (!slug) return;
  const map = loadStored();
  if (dataUrl) {
    cache[slug] = dataUrl;
    map[slug] = dataUrl;
  } else {
    cache[slug] = "";
    delete map[slug];
  }
  saveStored(map);
  notify();
}

export function syncPlayerPhotos(
  players: { name: string; photo_url?: string | null }[] | null
): void {
  if (!players) return;
  let changed = false;
  for (const p of players) {
    if (!p.photo_url) continue;
    const slug = slugOf(p.name);
    if (slug && cache[slug] !== p.photo_url) {
      cache[slug] = p.photo_url;
      changed = true;
    }
  }
  if (changed) notify();
}

export function resizePhotoBlob(file: File, maxSize = 256): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2;
      const sy = (img.height - side) / 2;
      const canvas = document.createElement("canvas");
      canvas.width = maxSize;
      canvas.height = maxSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Could not process image."));
        return;
      }
      ctx.drawImage(img, sx, sy, side, side, 0, 0, maxSize, maxSize);
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Could not encode image."));
        },
        "image/jpeg",
        0.82
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Could not read image file."));
    };
    img.src = objectUrl;
  });
}

function probePhoto(name: string): void {
  const slug = slugOf(name);
  if (!slug || slug in cache) return;
  cache[slug] = "";
  const attempt = (i: number) => {
    if (i >= PHOTO_TYPES.length) return;
    const img = new Image();
    const url = `photos/${encodeURIComponent(slug)}.${PHOTO_TYPES[i]}`;
    img.onload = () => {
      cache[slug] = url;
      notify();
    };
    img.onerror = () => attempt(i + 1);
    img.src = url;
  };
  attempt(0);
}

export function usePlayerPhoto(name: string): string {
  const slug = slugOf(name);
  const [url, setUrl] = useState(() => cache[slug] || "");

  useEffect(() => {
    if (!slug) return;
    probePhoto(name);
    const update = () => setUrl(cache[slug] || "");
    update();
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, [name, slug]);

  return url;
}

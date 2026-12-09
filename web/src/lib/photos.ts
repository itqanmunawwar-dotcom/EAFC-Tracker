import { useEffect, useState } from "react";

const PHOTO_TYPES = ["jpg", "jpeg", "png", "webp"];
const cache: Record<string, string> = {};
const listeners = new Set<() => void>();

function slugOf(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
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
      listeners.forEach((fn) => fn());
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

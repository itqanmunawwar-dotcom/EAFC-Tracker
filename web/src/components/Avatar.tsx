import { usePlayerPhoto } from "../lib/photos";

interface AvatarProps {
  name: string;
  size?: "" | "sm" | "lg";
  isBadut?: boolean;
}

export function Avatar({ name, size = "", isBadut = false }: AvatarProps) {
  const url = usePlayerPhoto(name);

  const av = (
    <span
      className={`av ${size} ${url ? "" : "placeholder"}`.trim()}
      aria-hidden="true"
    >
      {url ? (
        <img src={url} alt="" />
      ) : (
        <svg
          className="av-placeholder-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      )}
    </span>
  );

  if (isBadut) {
    return (
      <span className={`avw ${size}`.trim()}>
        {av}
        <span className="clown" role="img" aria-label="Badut" title="Badut: form paling teruk 5 game terakhir">
          🤡
        </span>
      </span>
    );
  }
  return av;
}

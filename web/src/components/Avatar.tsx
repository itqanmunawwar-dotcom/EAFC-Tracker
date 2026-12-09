import { usePlayerPhoto } from "../lib/photos";
import { hue } from "../lib/stats";

interface AvatarProps {
  name: string;
  size?: "" | "sm" | "lg";
  isBadut?: boolean;
}

export function Avatar({ name, size = "", isBadut = false }: AvatarProps) {
  const url = usePlayerPhoto(name);
  const initial = name.trim()[0]?.toUpperCase() || "?";

  const av = (
    <span
      className={`av ${size}`.trim()}
      style={{ background: `hsl(${hue(name)} 45% 42%)` }}
      aria-hidden="true"
    >
      {initial}
      {url ? <img src={url} alt="" /> : null}
    </span>
  );

  if (isBadut) {
    return (
      <span className={`avw ${size}`.trim()}>
        {av}
        <span className="clown" role="img" aria-label="Badut" title="Badut malam ni">
          🤡
        </span>
      </span>
    );
  }
  return av;
}

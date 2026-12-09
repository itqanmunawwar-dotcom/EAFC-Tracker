import { useMemo } from "react";

interface GoalCheerProps {
  cheer: { key: string; who: string } | null;
}

const COLOURS = ["#ffc93d", "#77d34a", "#4cb9f2", "#f2665a", "#fff"];

export function GoalCheer({ cheer }: GoalCheerProps) {
  const bits = useMemo(() => {
    if (!cheer) return [];
    const any = (a: number, b: number) => a + Math.random() * (b - a);
    return Array.from({ length: 70 }, (_, i) => ({
      id: i,
      left: `${any(0, 100)}%`,
      background: COLOURS[i % 5],
      dx: `${any(-80, 80)}px`,
      spin: `${any(360, 1400)}deg`,
      duration: `${any(1.8, 3.4)}s`,
      delay: `${any(0, 0.5)}s`,
    }));
  }, [cheer]);

  if (!cheer) return <div id="cheer" role="status" />;

  return (
    <div id="cheer" role="status">
      <div className="shout">
        ⚽ GOOOL!
        {cheer.who && (
          <>
            <br />
            {cheer.who}
          </>
        )}
      </div>
      {bits.map((b) => (
        <i
          key={b.id}
          className="bit"
          style={
            {
              left: b.left,
              background: b.background,
              "--dx": b.dx,
              "--spin": b.spin,
              animationDuration: b.duration,
              animationDelay: b.delay,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

import { useEffect, useReducer } from "react";
import { formatAge } from "./formatAge.ts";

/** How old an article is, such as "2 h". Shows nothing for a date it can't read. */
export function Age({ publishedAt }: { publishedAt: string }) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);

  // The installed app can stay open for days: count again when it is brought back.
  useEffect(() => {
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);

  const age = formatAge(publishedAt, Date.now());
  if (age === null) return null;
  return (
    <time
      data-testid="age"
      dateTime={publishedAt}
      title="Age in hours (h), days (d) or months (m)"
      className="text-xs text-gray-400"
    >
      {age}
    </time>
  );
}

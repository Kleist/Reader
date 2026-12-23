import type { SourceCounts } from "../shared/reader.ts";
import type { Source } from "../shared/sources.ts";

type Props = {
  /** The sources to choose from. */
  sources: readonly Source[];
  /** The chosen source, or undefined for all of them. */
  value: number | undefined;
  /** Articles per source in this list; undefined until loaded. */
  counts: SourceCounts | undefined;
  onChange: (sourceId: number | undefined) => void;
};

/** Narrows an article list to one source. Hidden when there is nothing to choose between. */
export function SourceFilter({ sources, value, counts, onChange }: Props) {
  if (sources.length < 2 && value === undefined) return null;
  const withCount = (title: string, count: number) => (counts ? `${title} (${count})` : title);
  const bySource = new Map(counts?.counts.map((row) => [row.sourceId, row.count]));
  return (
    <select
      aria-label="Filter by source"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      className={`max-w-[60%] min-w-0 truncate rounded-md border bg-gray-900 px-2 py-1.5 text-sm ${
        value === undefined ? "border-gray-700 text-gray-300" : "border-sky-500 text-sky-300"
      }`}
    >
      <option value="">{withCount("All sources", counts?.total ?? 0)}</option>
      {sources.map((source) => (
        <option key={source.id} value={source.id}>
          {withCount(source.title, bySource.get(source.id) ?? 0)}
        </option>
      ))}
    </select>
  );
}

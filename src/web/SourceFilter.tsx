import type { Source } from "../shared/sources.ts";

type Props = {
  /** The sources to choose from. */
  sources: readonly Source[];
  /** The chosen source, or undefined for all of them. */
  value: number | undefined;
  onChange: (sourceId: number | undefined) => void;
};

/** Narrows an article list to one source. Hidden when there is nothing to choose between. */
export function SourceFilter({ sources, value, onChange }: Props) {
  if (sources.length < 2 && value === undefined) return null;
  return (
    <select
      aria-label="Filter by source"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      className={`max-w-[60%] min-w-0 truncate rounded-md border bg-gray-900 px-2 py-1.5 text-sm ${
        value === undefined ? "border-gray-700 text-gray-300" : "border-sky-500 text-sky-300"
      }`}
    >
      <option value="">All sources</option>
      {sources.map((source) => (
        <option key={source.id} value={source.id}>
          {source.title}
        </option>
      ))}
    </select>
  );
}

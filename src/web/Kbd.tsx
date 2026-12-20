export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded border border-gray-700 px-1 font-sans text-gray-400">{children}</kbd>
  );
}

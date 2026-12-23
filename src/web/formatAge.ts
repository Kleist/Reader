const HOUR_MS = 3_600_000;
const DAY_HOURS = 24;

/**
 * How long ago something was published, in whole hours, days or months:
 * "0 h", "2 h", "5 d", "3 m". A date in the future counts as brand new, since
 * some feeds are ahead of the clock. Null when the date can't be read.
 */
export function formatAge(iso: string, now: number): string | null {
  const published = new Date(iso).getTime();
  if (Number.isNaN(published)) return null;
  const hours = Math.max(0, Math.floor((now - published) / HOUR_MS));
  if (hours < DAY_HOURS) return `${hours} h`;
  const days = Math.floor(hours / DAY_HOURS);
  // Months of equal length, so that 365 days is 12 of them.
  const months = Math.floor((days * 12) / 365);
  return months === 0 ? `${days} d` : `${months} m`;
}

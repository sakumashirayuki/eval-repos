const MAX_WINDOW_DAYS = 90;

export function parseSince(value: string): Date | undefined {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export function isWindowTooLarge(since: Date, now: Date): boolean {
  const days = (now.getTime() - since.getTime()) / 86_400_000;
  return days > MAX_WINDOW_DAYS;
}

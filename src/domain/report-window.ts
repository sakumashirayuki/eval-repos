const SUPPORTED_GRANULARITY: ReadonlySet<string> = new Set([
  "day",
  "week",
  "month",
]);

export function isSupportedGranularity(value: string): boolean {
  return SUPPORTED_GRANULARITY.has(value);
}

export function isValidRange(from: Date, to: Date): boolean {
  return from.getTime() <= to.getTime();
}

export function parseDate(value: string): Date | undefined {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

const ZONES: ReadonlySet<string> = new Set(["east", "west", "north", "south"]);
const CARRIERS: ReadonlySet<string> = new Set(["sf", "jd", "ems"]);

export function isKnownZone(zone: string): boolean {
  return ZONES.has(zone);
}

export function isKnownCarrier(carrier: string): boolean {
  return CARRIERS.has(carrier);
}

export function estimateDays(zone: string, carrier: string): number {
  const base = zone === "east" ? 1 : 3;
  return carrier === "ems" ? base + 2 : base;
}

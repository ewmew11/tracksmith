/**
 * Timezone helpers built on Intl only (no tz library). The hard case is a
 * carrier that sends local wall-clock time with no offset: we must pick an
 * IANA zone for the scan location and convert wall time -> instant, which is
 * ambiguous during DST fall-back and impossible during spring-forward gaps.
 */

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Wall-clock fields of an instant as seen in `timeZone`. */
export function wallTimeIn(epochMs: number, timeZone: string): WallTime {
  const parts = formatter(timeZone).formatToParts(new Date(epochMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? Number.NaN);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** Offset of `timeZone` from UTC at the given instant, in minutes (east positive). */
export function offsetMinutesAt(epochMs: number, timeZone: string): number {
  const w = wallTimeIn(epochMs, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const truncated = Math.floor(epochMs / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

/**
 * Convert a wall-clock time in `timeZone` to an instant.
 * - Ambiguous times (DST fall-back) resolve to the earlier instant.
 * - Non-existent times (DST spring-forward gap) shift forward by the gap,
 *   which is what most carriers' scanners effectively record.
 */
export function zonedWallTimeToEpoch(w: WallTime, timeZone: string): number {
  const naive = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // Candidate offsets: the offset a day before and a day after bracket any transition.
  const offsets = new Set([
    offsetMinutesAt(naive - 86_400_000, timeZone),
    offsetMinutesAt(naive, timeZone),
    offsetMinutesAt(naive + 86_400_000, timeZone),
  ]);
  const matches: number[] = [];
  for (const off of offsets) {
    const candidate = naive - off * 60_000;
    if (offsetMinutesAt(candidate, timeZone) === off) matches.push(candidate);
  }
  if (matches.length > 0) return Math.min(...matches);
  // Gap: interpret with the pre-transition offset, which lands after the gap.
  const before = offsetMinutesAt(naive - 86_400_000, timeZone);
  return naive - before * 60_000;
}

/** Parse "YYYY-MM-DDTHH:mm[:ss]" (no offset) into wall-time fields. */
export function parseNaiveLocal(value: string): WallTime {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) throw new Error(`Invalid local timestamp: ${value}`);
  const [, y, mo, d, h, mi, s] = m;
  return {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s ?? 0),
  };
}

/** Calendar date (YYYY-MM-DD) of an instant in a zone. */
export function localDate(epochMs: number, timeZone: string): string {
  const w = wallTimeIn(epochMs, timeZone);
  return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const t = Date.UTC(y, m - 1, d) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * Zones for countries that have exactly one zone (or where carriers in our
 * lanes only operate in one). Multi-zone countries are resolved via CITY_ZONES.
 */
const COUNTRY_ZONES: Record<string, string> = {
  TH: "Asia/Bangkok",
  SG: "Asia/Singapore",
  MY: "Asia/Kuala_Lumpur",
  VN: "Asia/Ho_Chi_Minh",
  HK: "Asia/Hong_Kong",
  CN: "Asia/Shanghai",
  JP: "Asia/Tokyo",
  KR: "Asia/Seoul",
  TW: "Asia/Taipei",
  PH: "Asia/Manila",
  IN: "Asia/Kolkata",
  AE: "Asia/Dubai",
  GB: "Europe/London",
  DE: "Europe/Berlin",
  NL: "Europe/Amsterdam",
  FR: "Europe/Paris",
  BE: "Europe/Brussels",
  NZ: "Pacific/Auckland",
};

const CITY_ZONES: Record<string, string> = {
  "US:LOS ANGELES": "America/Los_Angeles",
  "US:SAN FRANCISCO": "America/Los_Angeles",
  "US:SEATTLE": "America/Los_Angeles",
  "US:CHICAGO": "America/Chicago",
  "US:DALLAS": "America/Chicago",
  "US:MEMPHIS": "America/Chicago",
  "US:LOUISVILLE": "America/New_York",
  "US:NEW YORK": "America/New_York",
  "US:JAMAICA": "America/New_York",
  "US:BROOKLYN": "America/New_York",
  "US:NEWARK": "America/New_York",
  "AU:SYDNEY": "Australia/Sydney",
  "AU:MELBOURNE": "Australia/Melbourne",
  "AU:BRISBANE": "Australia/Brisbane",
  "AU:PERTH": "Australia/Perth",
};

/** Fallback zone per multi-zone country when the city is not in our table. */
const COUNTRY_DEFAULT_GUESS: Record<string, string> = {
  US: "America/Chicago",
  AU: "Australia/Sydney",
};

export interface ZoneResolution {
  timeZone: string;
  guessed: boolean;
}

export function resolveZone(country: string | null, city: string | null): ZoneResolution {
  const cc = country?.toUpperCase() ?? "";
  const key = `${cc}:${(city ?? "").trim().toUpperCase()}`;
  const byCity = CITY_ZONES[key];
  if (byCity) return { timeZone: byCity, guessed: false };
  const byCountry = COUNTRY_ZONES[cc];
  if (byCountry) return { timeZone: byCountry, guessed: false };
  const guess = COUNTRY_DEFAULT_GUESS[cc];
  if (guess) return { timeZone: guess, guessed: true };
  return { timeZone: "UTC", guessed: true };
}

/** Destination zone used for ETA dates. */
export function zoneForCountry(country: string): string {
  return resolveZone(country, null).timeZone;
}

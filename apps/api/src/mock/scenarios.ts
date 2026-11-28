/**
 * MOCK CARRIERS. Scenario scripts that the simulated carriers play back in
 * real time. Each step fires `hours` after the parcel's start and is rendered
 * into the carrier's own vocabulary and timestamp format by `render.ts`.
 */
export type StepKind =
  | "info"
  | "pickup"
  | "depart_origin"
  | "arrive_dest"
  | "customs_hold"
  | "customs_release"
  | "sorted"
  | "out_for_delivery"
  | "delivered"
  | "attempt_failed"
  | "returned"
  | "weather_delay"
  | "damaged";

export type Place = "origin" | "gateway" | "dest";

export interface Step {
  kind: StepKind;
  hours: number;
  place: Place;
}

const s = (kind: StepKind, hours: number, place: Place): Step => ({ kind, hours, place });

const firstLeg = [
  s("info", 0, "origin"),
  s("pickup", 6, "origin"),
  s("depart_origin", 20, "origin"),
];

export const SCENARIOS = {
  standard: [
    ...firstLeg,
    s("arrive_dest", 40, "gateway"),
    s("sorted", 70, "dest"),
    s("out_for_delivery", 90, "dest"),
    s("delivered", 96, "dest"),
  ],
  customs_delay: [
    ...firstLeg,
    s("arrive_dest", 40, "gateway"),
    s("customs_hold", 44, "gateway"),
    s("customs_release", 92, "gateway"),
    s("sorted", 110, "dest"),
    s("out_for_delivery", 118, "dest"),
    s("delivered", 124, "dest"),
  ],
  customs_stuck: [...firstLeg, s("arrive_dest", 40, "gateway"), s("customs_hold", 46, "gateway")],
  failed_return: [
    ...firstLeg,
    s("arrive_dest", 40, "gateway"),
    s("sorted", 66, "dest"),
    s("out_for_delivery", 88, "dest"),
    s("attempt_failed", 95, "dest"),
    s("out_for_delivery", 136, "dest"),
    s("attempt_failed", 142, "dest"),
    s("returned", 190, "dest"),
  ],
  damaged: [...firstLeg, s("arrive_dest", 44, "gateway"), s("damaged", 60, "gateway")],
  weather: [
    ...firstLeg.slice(0, 2),
    s("weather_delay", 18, "origin"),
    s("depart_origin", 44, "origin"),
    s("arrive_dest", 64, "gateway"),
    s("sorted", 90, "dest"),
    s("out_for_delivery", 110, "dest"),
    s("delivered", 115, "dest"),
  ],
} satisfies Record<string, Step[]>;

export type ScenarioName = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];

export function isScenario(v: string): v is ScenarioName {
  return v in SCENARIOS;
}

interface Places {
  gateway: string;
  dest: string;
}

export const DEST_PLACES: Record<string, Places> = {
  JP: { gateway: "Narita", dest: "Osaka" },
  SG: { gateway: "Singapore", dest: "Singapore" },
  US: { gateway: "Los Angeles", dest: "Chicago" },
  DE: { gateway: "Frankfurt", dest: "Berlin" },
  GB: { gateway: "London", dest: "Manchester" },
  AU: { gateway: "Sydney", dest: "Melbourne" },
  HK: { gateway: "Hong Kong", dest: "Hong Kong" },
  MY: { gateway: "Kuala Lumpur", dest: "Penang" },
};

export const ORIGIN_CITIES = ["Bangkok", "Chiang Mai", "Nonthaburi"];

export function placeFor(place: Place, origin: { city: string; country: string }, dest: string) {
  if (place === "origin") return origin;
  const p = DEST_PLACES[dest] ?? { gateway: "Gateway", dest: "Destination" };
  return { city: place === "gateway" ? p.gateway : p.dest, country: dest };
}

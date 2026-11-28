import postgres, { type ISql, type Sql } from "postgres";

export type { ISql, Sql };

export function connect(url: string, opts: { max?: number } = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 10,
    onnotice: () => {},
    // bigint identity columns come back as JS numbers; ids stay far below 2^53.
    types: {
      int8: {
        to: 20,
        from: [20],
        serialize: (v: number) => String(v),
        parse: (v: string) => Number(v),
      },
    },
    transform: { undefined: null },
  });
}

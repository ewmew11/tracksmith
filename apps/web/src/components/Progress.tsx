import type { Status } from "@tracksmith/core";

const STEPS = [
  "Label created",
  "Picked up",
  "In transit",
  "Out for delivery",
  "Delivered",
] as const;

const STEP_INDEX: Record<Status, number> = {
  label_created: 0,
  picked_up: 1,
  in_transit: 2,
  customs_hold: 2,
  exception: 2,
  out_for_delivery: 3,
  delivered: 4,
  returned: 2,
};

export function Progress({ status }: { status: Status | null }) {
  const current = status ? STEP_INDEX[status] : -1;
  const trouble = status === "exception" || status === "customs_hold" || status === "returned";
  return (
    <div className="progress" data-trouble={trouble || undefined}>
      <ol className="progress-track" aria-label="Shipment progress">
        {STEPS.map((label, i) => (
          <li
            key={label}
            className="progress-step"
            data-done={i <= current || undefined}
            aria-current={i === current ? "step" : undefined}
          >
            <span className="visually-hidden">
              {label}
              {i <= current ? " (done)" : ""}
            </span>
          </li>
        ))}
      </ol>
      <div className="progress-labels" aria-hidden="true">
        <span>{STEPS[0]}</span>
        <span>{STEPS[4]}</span>
      </div>
    </div>
  );
}

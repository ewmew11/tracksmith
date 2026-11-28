import { STATUS_LABEL, type Status } from "@tracksmith/core";

export function StatusBadge({ status }: { status: Status | null }) {
  return (
    <span className="badge" data-status={status ?? "none"}>
      <span className="badge-dot" aria-hidden="true" />
      {status ? STATUS_LABEL[status] : "Awaiting data"}
    </span>
  );
}

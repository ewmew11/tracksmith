import { type FormEvent, type ReactNode, useState } from "react";
import { type ApiError, type Summary, setOpsToken, useApi } from "../api.ts";
import { Link, useLocation } from "../router.tsx";

const NAV = [
  { to: "/ops", label: "Shipments" },
  { to: "/ops/exceptions", label: "Exceptions" },
  { to: "/ops/webhooks", label: "Webhooks" },
];

export function OpsLayout({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const summary = useApi<Summary>("/api/ops/summary", 10_000);
  const counts: Record<string, number | undefined> = {
    "/ops/exceptions": summary.data
      ? (summary.data.shipments.exception ?? 0) + (summary.data.shipments.customs_hold ?? 0)
      : undefined,
    "/ops/webhooks": summary.data?.deliveries.dead,
  };

  return (
    <div className="ops">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className="ops-nav">
        <Link to="/ops" className="wordmark">
          Tracksmith <span className="wordmark-sub">ops</span>
        </Link>
        <nav aria-label="Ops sections">
          <ul>
            {NAV.map((n) => {
              const active =
                n.to === "/ops"
                  ? pathname === "/ops" || pathname.startsWith("/ops/shipments")
                  : pathname.startsWith(n.to);
              const count = counts[n.to];
              return (
                <li key={n.to}>
                  <Link to={n.to} aria-current={active ? "page" : undefined}>
                    {n.label}
                    {count ? <span className="nav-count">{count}</span> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <p className="ops-note">Carriers are simulated (mock adapters).</p>
      </aside>
      <main id="main" className="ops-main">
        <header className="ops-header">
          <h1>{title}</h1>
          {actions}
        </header>
        {summary.error?.status === 401 ? <TokenPrompt onSaved={summary.reload} /> : children}
      </main>
    </div>
  );
}

function TokenPrompt({ onSaved }: { onSaved: () => void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setOpsToken(value.trim());
    onSaved();
    window.location.reload();
  };
  return (
    <form className="panel token-form" onSubmit={submit}>
      <label htmlFor="token">This API requires an ops token.</label>
      <div className="row">
        <input
          id="token"
          className="input mono"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="button primary">
          Save
        </button>
      </div>
    </form>
  );
}

export function ErrorState({ error }: { error: ApiError | null }) {
  if (!error) return null;
  return (
    <p className="panel error" role="alert">
      Could not load data: {error.message}
    </p>
  );
}

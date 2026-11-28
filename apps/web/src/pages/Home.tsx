import { type FormEvent, useState } from "react";
import { Link, navigate } from "../router.tsx";

export function Home() {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const tn = value.trim().toUpperCase().replace(/\s+/g, "");
    if (tn) navigate(`/t/${encodeURIComponent(tn)}`);
  };
  return (
    <main className="public">
      <header className="public-header">
        <Link to="/" className="wordmark">
          Tracksmith
        </Link>
        <Link to="/ops" className="muted-link">
          Ops dashboard
        </Link>
      </header>
      <section className="home">
        <h1>Track a shipment</h1>
        <search>
          <form onSubmit={submit} className="search-form">
            <label htmlFor="tn" className="visually-hidden">
              Tracking number
            </label>
            <input
              id="tn"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="e.g. KF4410000001"
              autoComplete="off"
              spellCheck={false}
              className="input mono"
            />
            <button type="submit" className="button primary">
              Track
            </button>
          </form>
        </search>
        <p className="hint">
          All carriers in this demo are simulated. Seeded numbers are listed on the ops dashboard.
        </p>
      </section>
    </main>
  );
}

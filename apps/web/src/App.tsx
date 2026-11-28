import { Home } from "./pages/Home.tsx";
import { ShipmentDetailPage } from "./pages/ShipmentDetailPage.tsx";
import { ExceptionsPage, ShipmentsPage } from "./pages/ShipmentsPage.tsx";
import { TrackingPage } from "./pages/TrackingPage.tsx";
import { WebhooksPage } from "./pages/WebhooksPage.tsx";
import { match, useLocation } from "./router.tsx";

export function App() {
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, "") || "/";

  const tracking = match("/t/:tn", path);
  if (tracking?.tn) return <TrackingPage key={tracking.tn} trackingNumber={tracking.tn} />;
  const shipment = match("/ops/shipments/:id", path);
  if (shipment?.id) return <ShipmentDetailPage key={shipment.id} id={shipment.id} />;
  if (path === "/ops") return <ShipmentsPage />;
  if (path === "/ops/exceptions") return <ExceptionsPage />;
  if (path === "/ops/webhooks") return <WebhooksPage />;
  if (path === "/") return <Home />;
  return (
    <main className="public">
      <section className="state">
        <h1>Page not found</h1>
        <a href="/">Go to tracking search</a>
      </section>
    </main>
  );
}

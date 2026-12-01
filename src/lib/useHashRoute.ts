import { useEffect, useState } from "react";
import type { IconName } from "../components/Icon";

export type Route = "pipeline" | "events" | "rules" | "chaos" | "about";

export const ROUTES: Array<{ id: Route; label: string; icon: IconName }> = [
  { id: "pipeline", label: "Pipeline", icon: "grid" },
  { id: "events", label: "Event log", icon: "list" },
  { id: "rules", label: "Rules", icon: "rules" },
  { id: "chaos", label: "Chaos", icon: "bolt" },
  { id: "about", label: "How it works", icon: "info" },
];

export const hrefFor = (route: Route) => (route === "pipeline" ? "#/" : `#/${route}`);

/**
 * A five-line router: the page is whatever comes after "#/".
 *
 * Why hash routing and no router library: five pages, no URL parameters. Hash URLs work on any static
 * host without server rewrites, survive a refresh, and the back button works for free.
 */
export function useHashRoute(): Route {
  const read = (): Route => {
    const id = window.location.hash.replace(/^#\/?/, "");
    return ROUTES.some((r) => r.id === id) ? (id as Route) : "pipeline";
  };
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const onHashChange = () => setRoute(read());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  return route;
}

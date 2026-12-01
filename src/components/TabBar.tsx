import { hrefFor, ROUTES, type Route } from "../lib/useHashRoute";
import { Icon } from "./Icon";

/** Bottom navigation on phones, where a sidebar doesn't fit. Hidden on desktop. */
export function TabBar({ route }: { route: Route }) {
  return (
    <nav className="tabbar" aria-label="Pages">
      {ROUTES.map((r) => (
        <a key={r.id} href={hrefFor(r.id)} aria-current={route === r.id ? "page" : undefined}>
          <Icon name={r.icon} />
          <span>{r.label}</span>
        </a>
      ))}
    </nav>
  );
}

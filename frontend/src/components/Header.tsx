import { SkullGlyph } from "../ui/brand";
import { Link } from "../lib/router";

const NAV = [
  { to: "/chat", label: "Chat" },
  { to: "/lab", label: "Lab" },
  { to: "/security", label: "Security" },
] as const;

/** Fixed top bar. `light` flips it to dark ink while the paper scene is behind it. */
export function Header({ path, light = false }: { path: string; light?: boolean }) {
  return (
    <header
      className={`fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-3 px-[4vw] py-4 transition-colors duration-500 ${light ? "text-ink" : "text-paper"}`}
    >
      <Link to="/" className="flex items-center gap-2.5">
        <SkullGlyph className="h-6 w-6 shrink-0" />
        <span className="font-display font-extrabold tracking-wide font-stretch-expanded">OFFCON</span>
        <span className={`hidden sm:inline ${light ? "text-ink/60" : "text-fog"}`}>AI Assistant</span>
      </Link>
      <nav aria-label="Main" className="flex items-center gap-1.5 sm:gap-3">
        {NAV.map((n) => {
          const active = path === n.to;
          return (
            <Link
              key={n.to}
              to={n.to}
              className={`rounded-chip px-3 py-1.5 text-small transition-colors sm:px-4 sm:py-2 sm:text-body ${
                active
                  ? "bg-signal font-semibold text-ink"
                  : light
                    ? "border border-ink/30 text-ink hover:border-ink"
                    : "border border-rule bg-ink/70 text-paper hover:border-paper"
              }`}
            >
              {n.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}

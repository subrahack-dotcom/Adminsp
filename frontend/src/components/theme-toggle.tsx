import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { applyTheme, currentTheme, nextTheme, THEME_EVENT, type Theme } from "@/lib/theme";

function watch(change: () => void) {
  window.addEventListener(THEME_EVENT, change);
  return () => window.removeEventListener(THEME_EVENT, change);
}

/** The look in use; "light" while the server draws the page, the real one right after. */
export function useTheme(): Theme {
  return useSyncExternalStore(watch, currentTheme, () => "light");
}

/** Switches between the light and the dark look. `variant="menu"` is a row of the side menu, `"icon"` a small round button. */
export function ThemeToggle({ variant }: { variant: "menu" | "icon" }) {
  const theme = useTheme();
  const label = theme === "dark" ? "Light mode" : "Dark mode";
  const Icon = theme === "dark" ? Sun : Moon;
  const flip = () => applyTheme(nextTheme(theme));
  if (variant === "icon") return <button type="button" className="icon-btn theme-fab" aria-label={label} onClick={flip}><Icon aria-hidden="true" /></button>;
  return <button type="button" className="mi" onClick={flip}><i aria-hidden="true"><Icon /></i>{label}</button>;
}

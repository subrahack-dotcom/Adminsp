// Light or dark look, remembered on this device. The class is put on <html> before the first paint by THEME_SCRIPT (in the page head).
export type Theme = "light" | "dark";
export const THEME_KEY = "shop-theme";
export const THEME_EVENT = "shop-theme-change";
/** Browser bar colour per look; matches --background in src/styles.css. */
export const THEME_BAR: Record<Theme, string> = { light: "#f6f5fd", dark: "#252953" };

export const THEME_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(THEME_KEY)})==="dark"){document.documentElement.classList.add("dark");var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",${JSON.stringify(THEME_BAR.dark)})}}catch(e){}`;

export function nextTheme(theme: Theme): Theme {
  return theme === "dark" ? "light" : "dark";
}

export function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_BAR[theme]);
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* Private mode: the look still changes for this visit. */ }
  window.dispatchEvent(new Event(THEME_EVENT));
}

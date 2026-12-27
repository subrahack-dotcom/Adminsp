import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeToggle } from "@/components/theme-toggle";
import { THEME_KEY, nextTheme } from "@/lib/theme";

afterEach(() => { cleanup(); document.documentElement.classList.remove("dark"); localStorage.clear(); });

it("switches between the two looks", () => {
  expect(nextTheme("light")).toBe("dark");
  expect(nextTheme("dark")).toBe("light");
});

it("turns the dark look on and off and remembers it on this device", () => {
  render(<ThemeToggle variant="menu" />);
  fireEvent.click(screen.getByRole("button", { name: "Dark mode" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Light mode" }));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(localStorage.getItem(THEME_KEY)).toBe("light");
});

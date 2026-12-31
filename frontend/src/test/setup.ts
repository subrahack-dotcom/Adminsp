import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// The screens import the sample view's server functions; tests replace the framework that would build them.
vi.mock("@/lib/sample.functions", () => ({ sampleApi: vi.fn(), getSampleDashboard: vi.fn() }));

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});

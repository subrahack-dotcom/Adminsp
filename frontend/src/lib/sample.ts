// The sample view: made-up data shown while this website has no shop server (BACKEND_URL). It disappears once the server is connected.
export type SampleView = "admin" | "seller";
export const sampleView = (value: unknown): SampleView | null => (value === "admin" || value === "seller" ? value : null);
export const SAMPLE_READ_ONLY = "Sample view: nothing was saved or sent. Connect your shop server to use this.";

// Reading JSON whose shape is not guaranteed (server replies, browser storage): fields are checked, never assumed.
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The parsed text as a plain record; anything else (null, a list, a number) reads as an empty one. Throws on broken JSON like JSON.parse. */
export function jsonRecord(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  return isRecord(value) ? value : {};
}

/** A text field as typed in a form; a file or a missing field reads as empty. */
export const formText = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

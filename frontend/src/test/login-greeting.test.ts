import { describe, expect, it, vi } from "vitest";
import { createLoginGreeting } from "@/lib/login-greeting";

function setup() {
  const audio = { pause: vi.fn(), play: vi.fn().mockResolvedValue(undefined), currentTime: 1 };
  return { audio, greeting: createLoginGreeting(() => audio) };
}

describe("neutral login greeting", () => {
  it.each(["correct credentials", "incorrect credentials", "empty fields", "request failure"])(
    "plays only after processing %s, once per attempt",
    () => {
      const { audio, greeting } = setup();
      const finish = greeting.beginAttempt();
      expect(audio.play).not.toHaveBeenCalled();
      finish();
      finish();
      expect(audio.play).toHaveBeenCalledTimes(1);
    },
  );

  it("stops the previous greeting before a new attempt and reuses one player", () => {
    const { audio, greeting } = setup();
    greeting.beginAttempt()();
    audio.currentTime = 0.5;
    const finish = greeting.beginAttempt();
    expect(audio.pause).toHaveBeenCalledTimes(3);
    expect(audio.currentTime).toBe(0);
    expect(audio.play).toHaveBeenCalledTimes(1);
    finish();
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it("does not queue an older attempt that finishes after a newer one", () => {
    const { audio, greeting } = setup();
    const older = greeting.beginAttempt();
    const newer = greeting.beginAttempt();
    newer();
    older();
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("ignores unavailable audio and synchronous playback failures", () => {
    const unavailable = createLoginGreeting(() => { throw new Error("No audio support"); });
    expect(() => unavailable.beginAttempt()()).not.toThrow();
    const { audio, greeting } = setup();
    audio.play.mockImplementation(() => { throw new Error("Playback unavailable"); });
    expect(() => greeting.beginAttempt()()).not.toThrow();
  });

  it("handles rejected playback without leaking an error or interrupting a newer greeting", async () => {
    const { audio, greeting } = setup();
    audio.play.mockRejectedValueOnce(new Error("Autoplay blocked"));
    greeting.beginAttempt()();
    greeting.beginAttempt()();
    await Promise.resolve();
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(audio.pause).toHaveBeenCalledTimes(4);
  });
});
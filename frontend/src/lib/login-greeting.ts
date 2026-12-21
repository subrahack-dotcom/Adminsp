import welcomeAudio from "@/assets/welcome.mp3.asset.json";

// The welcome sound is a hosted asset, not a file in the repository.
const WELCOME_AUDIO_URL = welcomeAudio.url;

type GreetingAudio = Pick<HTMLAudioElement, "pause" | "play" | "currentTime">;

// No browser APIs run until a sign-in event calls beginAttempt.
export function createLoginGreeting(createAudio: () => GreetingAudio) {
  let audio: GreetingAudio | undefined;
  let latestAttempt = 0;

  return {
    beginAttempt() {
      const attempt = ++latestAttempt;
      let finished = false;
      try {
        audio ??= createAudio();
        audio.pause();
        audio.currentTime = 0;
      } catch {
        // Audio support is optional and must never affect authentication.
      }
      return () => {
        if (finished || attempt !== latestAttempt) return;
        finished = true;
        try {
          audio ??= createAudio();
          audio.pause();
          audio.currentTime = 0;
          void Promise.resolve(audio.play()).catch(() => {});
        } catch {
          // Includes unsupported media and browser autoplay restrictions.
        }
      };
    },
  };
}

// Keep playback alive across successful in-app navigation to the dashboard.
export const loginGreeting = createLoginGreeting(() => {
  const audio = new Audio(WELCOME_AUDIO_URL);
  audio.preload = "auto";
  return audio;
});
import { createHash, timingSafeEqual } from "node:crypto";

function valuesMatch(input: string, expected: string) {
  const inputDigest = createHash("sha256").update(input, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(inputDigest, expectedDigest);
}

export function credentialsMatch(username: string, password: string, expectedPassword: string) {
  const usernameMatches = valuesMatch(username.trim().toLowerCase(), "admin");
  const passwordMatches = valuesMatch(password, expectedPassword);
  return usernameMatches && passwordMatches;
}

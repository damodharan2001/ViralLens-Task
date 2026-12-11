import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, keyHint, setKeyForTests } from "../src/lib/userKeys.js";

const KEY = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";

describe("user API keys at rest", () => {
  beforeAll(() => setKeyForTests(randomBytes(32)));

  it("round-trips, and the stored form doesn't contain the key", () => {
    const stored = encryptSecret(KEY);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain("abcdefghij");
    expect(decryptSecret(stored)).toBe(KEY);
  });

  it("encrypts the same key differently each time (random IV)", () => {
    expect(encryptSecret(KEY)).not.toBe(encryptSecret(KEY));
  });

  it("refuses a tampered value instead of returning garbage", () => {
    const parts = encryptSecret(KEY).split(".");
    const ct = Buffer.from(parts[3], "base64url");
    ct[0] ^= 1;
    parts[3] = ct.toString("base64url");
    expect(() => decryptSecret(parts.join("."))).toThrow();
  });

  it("refuses a value encrypted with another server's key", () => {
    const stored = encryptSecret(KEY);
    setKeyForTests(randomBytes(32));
    expect(() => decryptSecret(stored)).toThrow();
  });

  it("hint shows only the start and last 4 characters", () => {
    expect(keyHint(KEY)).toBe("sk-…6789");
  });
});

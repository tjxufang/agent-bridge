import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const FILE = "public/google71d71d11b97b4de5.html";
const BODY = "google-site-verification: google71d71d11b97b4de5.html";

describe("Google Search Console verification file", () => {
  it("stores the exact verification body", () => {
    expect(readFileSync(FILE, "utf8")).toBe(BODY);
  });
});

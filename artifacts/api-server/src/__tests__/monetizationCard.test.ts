import { describe, expect, it } from "vitest";
import { generateMonetizationCardImage } from "../services/monetizationCard";

describe("monetization welcome card", () => {
  it("renders the supplied background as a PNG card", async () => {
    const image = await generateMonetizationCardImage();
    expect(image.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(675);
    expect(image.length).toBeGreaterThan(100_000);
  });
});

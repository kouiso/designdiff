import * as fs from "node:fs/promises";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { compareImages } from "./image-compare-service.js";

const FIXTURE_DIR = path.resolve(
  import.meta.dirname,
  "../../../../verification/fixture/pair-07-hm-gate1-9810-3312",
);
const COMPARE_TIMEOUT_MS = 60_000;

const loadBase64 = async (fileName: string): Promise<string> => {
  const buffer = await fs.readFile(path.join(FIXTURE_DIR, fileName));
  return buffer.toString("base64");
};

describe("compareImages — 一様な位置ずれと位置残差", () => {
  it.each([
    {
      image: "impl-drift-1px.png",
      expectedVerdict: "pass" as const,
      expectedShift: 1,
    },
    {
      image: "impl-drift-2px.png",
      expectedVerdict: "fail" as const,
      expectedShift: 2,
    },
  ])(
    "$image は verdict $expectedVerdict で残差 0 のまま判定される",
    async ({ image, expectedVerdict, expectedShift }) => {
      const [designBase64, screenshotBase64] = await Promise.all([
        loadBase64("impl-correct.png"),
        loadBase64(image),
      ]);

      const result = await compareImages({
        designBase64,
        screenshotBase64,
        rasterizationTolerance: true,
      });

      expect(result.diffReport?.aggregateVerdict).toBe(expectedVerdict);
      expect(result.diffReport?.alignment.translation).toEqual({ x: expectedShift, y: 0 });
      expect(result.diffReport?.alignment.regionResiduals).toEqual([
        { regionId: "whole-frame", residual: 0 },
      ]);
    },
    COMPARE_TIMEOUT_MS,
  );
});

import { describe, expect, it } from "vitest";

import { computeVerdict, effectiveRegionStructure } from "./type.js";

import type { Alignment, DiffIssue, RegionScore } from "./type.js";

const alignment: Alignment = {
  translation: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  rotation: 0,
  confidence: 1,
  residual: 0,
};

const createRegionScore = (overrides: Partial<RegionScore> = {}): RegionScore => ({
  regionId: "region-1",
  bbox: { x: 0, y: 0, w: 100, h: 100 },
  structure: 0.98,
  color: 1.2,
  shape: 0.1,
  layout: 0.1,
  textureScore: 0,
  ...overrides,
});

const createIssue = (overrides: Partial<DiffIssue> = {}): DiffIssue => ({
  regionId: "region-1",
  bbox: { x: 0, y: 0, w: 100, h: 100 },
  kind: "color",
  severity: "major",
  evidence: {
    signal: "delta-e",
    value: 4.2,
    threshold: 3,
    expected: "#ffffff",
    actual: "#f0f0f0",
  },
  ...overrides,
});

describe("effectiveRegionStructure", () => {
  it("raster proof coverage だけの領域も opt-in では証明済みとして構造一致へ採点する", () => {
    // strict/thin 証明窓に入った隣接クラスタは、色だけでなく形状も同じ
    // 窓の検分で証明されている。色だけ 0 へ倒して構造を raw のままにすると、
    // 同じ証明済み画素が verdict の構造側では未証明へ戻る (designdiff#376)。
    expect(
      effectiveRegionStructure(
        createRegionScore({
          structure: 0.4,
          rasterProofCoverage: { sourceRegionId: "source", proofHalo: 4 },
        }),
        true,
      ),
    ).toBe(1);
  });
});

describe("computeVerdict", () => {
  it("1 region で閾値を満たす場合は pass を返す", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [createRegionScore({ structure: 0.97, color: 2.1 })],
      issues: [createIssue()],
    });

    expect(result.verdict).toBe("pass");
    expect(result.weightedAggregate.weightedStructure).toBeCloseTo(0.97, 6);
    expect(result.rationale).toContain("weighted structure score");
  });

  it("clamps weighted structure to one when perfect regions accumulate rounding noise", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({ regionId: "r1", bbox: { x: 0, y: 0, w: 10, h: 10 }, structure: 1 }),
        createRegionScore({ regionId: "r2", bbox: { x: 10, y: 0, w: 20, h: 10 }, structure: 1 }),
        createRegionScore({ regionId: "r3", bbox: { x: 30, y: 0, w: 30, h: 10 }, structure: 1 }),
      ],
      issues: [],
    });

    expect(result.weightedAggregate.weightedStructure).toBeLessThanOrEqual(1);
    expect(result.weightedAggregate.weightedStructure).toBe(1);
  });

  it("critical issue がある場合は fail を返す", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [createRegionScore()],
      issues: [createIssue({ severity: "critical", kind: "missing" })],
    });

    expect(result.verdict).toBe("fail");
    expect(result.rationale).toContain("critical severity issue");
    expect(result.rationale).toContain("weakest region region-1");
  });

  it("Figma node 行の位置残差が閾値を超える場合は pass 条件でも fail を返す", () => {
    const result = computeVerdict({
      alignment: {
        ...alignment,
        regionResiduals: [{ regionId: "hero", residual: 0.151 }],
      },
      regionScores: [
        createRegionScore({
          regionId: "hero",
          figmaNodeId: "hero",
          structure: 0.99,
          color: 1,
        }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("fail");
    expect(result.rationale).toContain("positional residual");
    expect(result.rationale).toContain("hero");
    expect(result.rationale).toContain("0.151");
    expect(result.rationale).toContain("0.150");
  });

  it("位置残差が閾値ちょうどなら fail にしない", () => {
    const result = computeVerdict({
      alignment: {
        ...alignment,
        regionResiduals: [{ regionId: "hero", residual: 0.15 }],
      },
      regionScores: [
        createRegionScore({
          regionId: "hero",
          figmaNodeId: "hero",
          structure: 0.99,
          color: 1,
        }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("pass");
  });

  it("rasterization tolerance で証明済みの残差は合否へ入れず、strict では残す", () => {
    const regionScores = [
      createRegionScore({
        regionId: "hero",
        figmaNodeId: "hero",
        structure: 0.99,
        color: 1,
        sameTokenRasterization: {
          classification: "same-token-rasterization",
          changedPixelCount: 20,
          backgroundHex: "#ffffff",
          foregroundHex: "#000000",
          inkCoverageDelta: 0,
          inkLimit: 0.1,
        },
      }),
    ];
    const report = {
      alignment: {
        ...alignment,
        regionResiduals: [{ regionId: "hero", residual: 0.9 }],
      },
      regionScores,
      issues: [],
    };

    expect(computeVerdict(report, true).verdict).toBe("pass");
    expect(computeVerdict(report, false).verdict).toBe("fail");
  });

  it("説明済みの node 行だけなら root の残差を復活させない", () => {
    const sameTokenRasterization = {
      classification: "same-token-rasterization" as const,
      changedPixelCount: 20,
      backgroundHex: "#ffffff",
      foregroundHex: "#000000",
      inkCoverageDelta: 0,
      inkLimit: 0.1,
    };
    const report = {
      alignment: {
        ...alignment,
        regionResiduals: [
          { regionId: "hero", residual: 0.9 },
          { regionId: "whole-frame", residual: 0.9 },
        ],
      },
      regionScores: [
        createRegionScore({
          regionId: "hero",
          figmaNodeId: "hero",
          structure: 0.99,
          color: 1,
          sameTokenRasterization,
        }),
        createRegionScore({
          regionId: "whole-frame",
          scope: "root",
          structure: 0.99,
          color: 1,
        }),
      ],
      issues: [],
    };

    expect(computeVerdict(report, true).verdict).toBe("pass");
    expect(computeVerdict(report, false).verdict).toBe("fail");
  });

  it("測れない node 行だけでは root の残差を復活させない", () => {
    const sameTokenRasterization = {
      classification: "same-token-rasterization" as const,
      changedPixelCount: 20,
      backgroundHex: "#ffffff",
      foregroundHex: "#000000",
      inkCoverageDelta: 0,
      inkLimit: 0.1,
    };
    const result = computeVerdict(
      {
        alignment: {
          ...alignment,
          regionResiduals: [
            { regionId: "hero", residual: 0 },
            { regionId: "whole-frame", residual: 0.9 },
          ],
        },
        regionScores: [
          createRegionScore({
            regionId: "hero",
            figmaNodeId: "hero",
            structure: 0.99,
            color: 1,
            sameTokenRasterization,
          }),
          createRegionScore({
            regionId: "masked-node",
            figmaNodeId: "masked-node",
            structure: 0.99,
            color: 1,
          }),
          createRegionScore({
            regionId: "whole-frame",
            scope: "root",
            structure: 0.99,
            color: 1,
          }),
        ],
        issues: [],
      },
      true,
    );

    expect(result.verdict).toBe("pass");
  });

  it("Figma node 行が無い比較では whole-frame の位置残差で fail を返す", () => {
    const result = computeVerdict({
      alignment: {
        ...alignment,
        regionResiduals: [{ regionId: "whole-frame", residual: 0.2 }],
      },
      regionScores: [
        createRegionScore({
          regionId: "whole-frame",
          scope: "root",
          structure: 0.99,
          color: 1,
        }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("fail");
    expect(result.rationale).toContain("whole-frame");
  });

  it("差分クラスタ行の高い位置残差だけでは fail にしない", () => {
    const result = computeVerdict({
      alignment: {
        ...alignment,
        regionResiduals: [
          { regionId: "diff-cluster-0-0-10-10", residual: 0.9 },
          { regionId: "whole-frame", residual: 0 },
        ],
      },
      regionScores: [
        createRegionScore({
          regionId: "diff-cluster-0-0-10-10",
          structure: 0.99,
          color: 1,
        }),
        createRegionScore({
          regionId: "whole-frame",
          scope: "root",
          structure: 0.99,
          color: 1,
        }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("pass");
  });

  it("5 region の weighted structure が fail 閾値を下回る場合は fail を返す", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({ regionId: "r1", bbox: { x: 0, y: 0, w: 100, h: 100 }, structure: 0.7 }),
        createRegionScore({
          regionId: "r2",
          bbox: { x: 100, y: 0, w: 100, h: 100 },
          structure: 0.75,
        }),
        createRegionScore({
          regionId: "r3",
          bbox: { x: 200, y: 0, w: 100, h: 100 },
          structure: 0.78,
        }),
        createRegionScore({
          regionId: "r4",
          bbox: { x: 300, y: 0, w: 100, h: 100 },
          structure: 0.79,
        }),
        createRegionScore({
          regionId: "r5",
          bbox: { x: 400, y: 0, w: 100, h: 100 },
          structure: 0.8,
        }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("fail");
    expect(result.weightedAggregate.weightedStructure).toBeLessThan(0.8);
    expect(result.rationale).toContain("below fail threshold");
  });

  it("1 つの bad region があっても 9 つの green region が支配的なら即 fail にはならない", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({
          regionId: "bad",
          bbox: { x: 0, y: 0, w: 100, h: 100 },
          structure: 0.2,
        }),
        ...Array.from({ length: 9 }, (_, index) =>
          createRegionScore({
            regionId: `good-${index + 1}`,
            bbox: { x: (index + 1) * 100, y: 0, w: 100, h: 100 },
            structure: 0.99,
            color: 1.1,
          }),
        ),
      ],
      issues: [createIssue()],
    });

    expect(result.weightedAggregate.weightedStructure).toBeGreaterThan(0.9);
    expect(result.verdict).toBe("inconclusive");
  });

  it("weighted color が高すぎる場合は inconclusive を返す", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({ regionId: "region-1", structure: 0.97, color: 3.4 }),
        createRegionScore({ regionId: "region-2", structure: 0.98, color: 3.2 }),
      ],
      issues: [createIssue()],
    });

    expect(result.verdict).toBe("inconclusive");
    expect(result.rationale).toContain("do not satisfy pass thresholds");
    expect(result.rationale).toContain("weakest region region-1");
  });

  it("pass 判定でも weakest region の証跡を rationale に含める", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({ regionId: "hero", structure: 0.96, color: 2.8 }),
        createRegionScore({ regionId: "headline", structure: 0.99, color: 1.3 }),
      ],
      issues: [],
    });

    expect(result.verdict).toBe("pass");
    expect(result.rationale).toContain("weakest region hero");
    expect(result.rationale).toContain("structure 0.960");
    expect(result.rationale).toContain("color ΔE 2.800");
  });

  it("photo-heavy region は texture-adjusted weight で寄与が約 21% まで落ちる", () => {
    const photoRegion = createRegionScore({
      regionId: "photo",
      bbox: { x: 0, y: 0, w: 700, h: 100 },
      structure: 0.4,
      color: 6,
      textureScore: 0.9,
    });
    const textRegion = createRegionScore({
      regionId: "text",
      bbox: { x: 700, y: 0, w: 300, h: 100 },
      structure: 1,
      color: 0.5,
      textureScore: 0.1,
    });

    const result = computeVerdict({
      alignment,
      regionScores: [photoRegion, textRegion],
      issues: [],
    });

    const photoAdjustedWeight = 0.7 * 0.3;
    const textAdjustedWeight = 0.3 * (1 - 0.7 * 0.1);
    const normalizedPhotoShare = photoAdjustedWeight / (photoAdjustedWeight + textAdjustedWeight);

    expect(photoAdjustedWeight).toBeCloseTo(0.21, 2);
    expect(result.weightedAggregate.weightedStructure).toBeCloseTo(
      normalizedPhotoShare * 0.4 + (1 - normalizedPhotoShare) * 1,
      6,
    );
    expect(result.rationale).toContain("texture-adjusted weights active");
  });

  it("bad photo region があっても text structure が十分なら pass を維持する", () => {
    const result = computeVerdict({
      alignment,
      regionScores: [
        createRegionScore({
          regionId: "hero-photo",
          bbox: { x: 0, y: 0, w: 250, h: 100 },
          structure: 0.7,
          color: 2.8,
          textureScore: 0.9,
        }),
        createRegionScore({
          regionId: "headline",
          bbox: { x: 0, y: 100, w: 375, h: 100 },
          structure: 0.99,
          color: 1.2,
          textureScore: 0.1,
        }),
        createRegionScore({
          regionId: "body-copy",
          bbox: { x: 375, y: 100, w: 375, h: 100 },
          structure: 0.97,
          color: 1.4,
          textureScore: 0.1,
        }),
      ],
      issues: [],
    });

    expect(result.weightedAggregate.weightedStructure).toBeGreaterThanOrEqual(0.95);
    expect(result.verdict).toBe("pass");
  });
});

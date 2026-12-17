import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";

import {
  FIXTURE_TEST_TIMEOUT_MS,
  gate1CasesForShard,
  gate1PairDirs,
  HM_GATE1_CASES,
  HM_GATE1_PAIR_IDS,
  HM_GATE1_SHARD_PAIR_IDS,
  loadRgbRaw,
  resetFixtureRunnerModules,
  runFixture,
} from "../../test-support/fixture-runner.js";

describe("golden fixture runner", () => {
  beforeEach(resetFixtureRunnerModules);

  it(
    "pair-01-simple-static-lp の期待 verdict を満たすこと",
    async () => {
      await runFixture("pair-01-simple-static-lp");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it(
    "pair-02-multi-section-lp の期待 verdict と weighted isolation を満たすこと",
    async () => {
      await runFixture("pair-02-multi-section-lp");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it(
    "pair-03-typography-layout の期待 verdict と worst region を満たすこと",
    async () => {
      await runFixture("pair-03-typography-layout");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it(
    "pair-04-color-system の期待 verdict と weighted color を満たすこと",
    async () => {
      await runFixture("pair-04-color-system");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it(
    "pair-05-localized-diff の期待 verdict を満たすこと (Issue #56 回帰防止)",
    async () => {
      await runFixture("pair-05-localized-diff");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it(
    "pair-06-system-ui-alignment の stitched mask と位置補正を満たすこと",
    async () => {
      await runFixture("pair-06-system-ui-alignment", 3);
    },
    // 1080x4800 のフル解像度画像を3回連続で比較する重い検体。coverage計装
    // (v8) が乗ると通常の4〜5倍かかり、共通の FIXTURE_TEST_TIMEOUT_MS(60s)
    // では coverage 付き CI job でだけ timeout していた。この検体だけ余裕を
    // 持たせる。
    FIXTURE_TEST_TIMEOUT_MS * 3,
  );

  it(
    "pair-25-font-weight-substitution で Regular から Bold への置換を fail にすること (designdiff#451)",
    async () => {
      await runFixture("pair-25-font-weight-substitution");
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );

  it("独立 oracle の画像読込は不透明でない画素を拒否すること", async () => {
    // alpha を落として RGB だけを並べる独立検査なので、半透明の入力を
    // 黙って不透明へ潰すと検体の正解そのものが変わる。
    const dir = await fs.mkdtemp(path.join(tmpdir(), "figdiff-fixture-alpha-"));
    try {
      const filePath = path.join(dir, "alpha.png");
      await sharp({
        create: {
          width: 1,
          height: 1,
          channels: 4,
          background: { r: 10, g: 20, b: 30, alpha: 0.5 },
        },
      })
        .png()
        .toFile(filePath);

      await expect(loadRgbRaw(filePath)).rejects.toThrow(/non-opaque pixel at index 0/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("Gate1 検体を expected.json から読み込めていること", () => {
    // 18 ペアの集合と variant 件数の両方をピンする。correct + drift 対照
    // (pass 基準の 9 ペア drift-2px + 3 drift-1px) + 3 linewidth + fail 基準
    // の 9 correct = 33 ケースが正規値。基準が fail のペアでは drift 対照が
    // 空転するため対象外。
    expect(gate1PairDirs).toEqual(HM_GATE1_PAIR_IDS);
    expect(HM_GATE1_CASES.length).toBe(33);
  });

  it("Gate1 shard 分割が全件を重複なく覆うこと", () => {
    // file 並列へ分けても検体の実行漏れや二重実行があると、coverage 時間の
    // 短縮と引き換えに oracle の網羅性を失う。件数ではなく case key で照合する。
    const key = (pairId: string, variantName: string): string => `${pairId}/${variantName}`;
    const expected = HM_GATE1_CASES.map(([pairId, variantName]) => key(pairId, variantName)).sort();
    const actual = HM_GATE1_SHARD_PAIR_IDS.flatMap((pairIds) => {
      const shardPairIds: readonly string[] = pairIds;
      return HM_GATE1_CASES.filter(([pairId]) => shardPairIds.includes(pairId)).map(
        ([pairId, variantName]) => key(pairId, variantName),
      );
    }).sort();
    expect(actual).toEqual(expected);
    for (let shardIndex = 0; shardIndex < HM_GATE1_SHARD_PAIR_IDS.length; shardIndex += 1) {
      expect(gate1CasesForShard(shardIndex).length).toBeGreaterThan(0);
    }
  });
});

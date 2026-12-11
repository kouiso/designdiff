import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(repository, "script/oracle-verdict-agreement.mjs");
// oracle-compare.mjs と同じ sharp を使って検体の画像を作る。
const sharp = createRequire(join(repository, "app/mcp-server/package.json"))("sharp");

const solid = (file, background) =>
  sharp({ create: { width: 16, height: 16, channels: 3, background } })
    .png()
    .toFile(file);

const writeRgbPng = (file, width, height, pixels) =>
  sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toFile(file);

const createPair = async (variants) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-"));
  const pair = join(root, "pair-test");
  await mkdir(pair);
  await solid(join(pair, "figma.png"), "white");
  await solid(join(pair, "same.png"), "white");
  await solid(join(pair, "other.png"), "black");
  await writeFile(
    join(pair, "expected.json"),
    JSON.stringify({ pairId: "pair-test", figmaFrame: "figma.png", variants }),
  );
  return root;
};

const run = (root) => {
  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, FIGDIFF_ORACLE_FIXTURE_ROOT: root },
  });
  const summary = JSON.parse(result.stdout);
  return { status: result.status, stderr: result.stderr, summary };
};

test("ラスタライズ差を許す pass 検体は一致と数えず、判定できなかった検体として失敗にする", async (context) => {
  const root = await createPair([
    { name: "same", image: "same.png", expectedVerdict: "pass" },
    { name: "other", image: "other.png", expectedVerdict: "fail" },
    { name: "rt-pass", image: "other.png", expectedVerdict: "pass", rasterizationTolerance: true },
    { name: "rt-fail", image: "other.png", expectedVerdict: "fail", rasterizationTolerance: true },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, stderr, summary } = run(root);

  // 食い違いは無くても、独立に裏付けられない pass が残る限り通さない。
  assert.equal(status, 1);
  assert.equal(summary.unjudged, 1);
  assert.equal(summary.disagreements, 0);
  const agrees = Object.fromEntries(summary.rows.map((row) => [row.variant, row.agrees]));
  // fail を期待する対照は、ラスタライズ差を許す検体でもこの物差しで照合する。
  assert.deepEqual(agrees, { same: true, other: true, "rt-pass": null, "rt-fail": true });
  assert.match(stderr, /pair-test\/rt-pass/);
});

test("判定対象の検体が期待合否と食い違えば失敗する", async (context) => {
  const root = await createPair([
    { name: "wrong-pass", image: "other.png", expectedVerdict: "pass" },
    {
      name: "rt-wrong-fail",
      image: "same.png",
      expectedVerdict: "fail",
      rasterizationTolerance: true,
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.disagreements, 2);
  assert.equal(summary.unjudged, 0);
});

test("判定対象の食い違いが 1 件でも失敗する", async (context) => {
  const root = await createPair([
    { name: "same", image: "same.png", expectedVerdict: "pass" },
    { name: "wrong-pass", image: "other.png", expectedVerdict: "pass" },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.disagreements, 1);
});

test("全件をこの物差しで判定でき、期待合否と一致すれば通る", async (context) => {
  const root = await createPair([
    { name: "same", image: "same.png", expectedVerdict: "pass" },
    { name: "other", image: "other.png", expectedVerdict: "fail" },
    { name: "rt-fail", image: "other.png", expectedVerdict: "fail", rasterizationTolerance: true },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.unjudged, 0);
  assert.equal(summary.disagreements, 0);
});

test("ラスタライズ差を許す pass 検体は、独立裏付けが無ければオラクルが pass でも一致と数えない", async (context) => {
  const root = await createPair([
    {
      name: "rt-pass-same",
      image: "same.png",
      expectedVerdict: "pass",
      rasterizationTolerance: true,
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.unjudged, 1);
  assert.equal(summary.rows[0].oracle, null);
  assert.equal(summary.rows[0].pixelOracle, "pass");
  assert.equal(summary.rows[0].agrees, null);
});

test("ラスタライズ差を許す pass 検体は、raw画素の独立裏付けが通れば判定できる", async (context) => {
  const root = await createPair([
    {
      name: "rt-pass-same",
      image: "same.png",
      expectedVerdict: "pass",
      rasterizationTolerance: true,
      independentPixelDiffRatio: { against: "figma", min: 0, max: 0 },
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.unjudged, 0);
  assert.equal(summary.rows[0].oracle, "pass");
  assert.equal(summary.rows[0].agrees, true);
  assert.equal(summary.rows[0].evidenceChecks[0].ok, true);
});

test("ラスタライズ差を許す pass 検体は、raw画素の独立裏付けに反すれば食い違いにする", async (context) => {
  const root = await createPair([
    {
      name: "rt-pass-other",
      image: "other.png",
      expectedVerdict: "pass",
      rasterizationTolerance: true,
      independentPixelDiffRatio: { against: "figma", min: 0, max: 0 },
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.disagreements, 1);
  assert.equal(summary.rows[0].oracle, "fail");
  assert.equal(summary.rows[0].agrees, false);
});

const writeTranslationFixture = async (
  context,
  { declaredDx, rasterizationTolerance, captureDevice },
) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-translation-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const pair = join(root, "pair-translation");
  await mkdir(pair);
  const width = 8;
  const height = 8;
  const base = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    base[i * 3] = (i * 17) % 251;
    base[i * 3 + 1] = (i * 29) % 251;
    base[i * 3 + 2] = (i * 43) % 251;
  }
  const shifted = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.max(x - 1, 0);
      const sourceOffset = (y * width + sourceX) * 3;
      const targetOffset = (y * width + x) * 3;
      base.copy(shifted, targetOffset, sourceOffset, sourceOffset + 3);
    }
  }
  await writeRgbPng(join(pair, "figma.png"), width, height, base);
  await writeRgbPng(join(pair, "impl-correct.png"), width, height, base);
  await writeRgbPng(join(pair, "shifted.png"), width, height, shifted);
  await writeFile(
    join(pair, "expected.json"),
    JSON.stringify({
      pairId: "pair-translation",
      figmaFrame: "figma.png",
      variants: [
        {
          name: "shifted",
          image: "shifted.png",
          expectedVerdict: "pass",
          ...(rasterizationTolerance ? { rasterizationTolerance: true } : {}),
          ...(captureDevice ? { captureDevice: "android" } : {}),
          ignoreRegions: [{ x: 0, y: 0, width: 1, height, label: "parallel-edge" }],
          independentTranslation: { dx: declaredDx, dy: 0 },
        },
      ],
    }),
  );
  return root;
};

test("independentTranslation は派生画像のraw画素が一致すれば pass を裏付ける", async (context) => {
  const root = await writeTranslationFixture(context, {
    declaredDx: 1,
    rasterizationTolerance: true,
    captureDevice: false,
  });

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.rows[0].oracle, "pass");
  assert.equal(summary.rows[0].evidenceChecks[0].kind, "translation");
  assert.equal(summary.rows[0].evidenceChecks[0].ok, true);
});

test("independentTranslation は rasterizationTolerance が無くても矛盾すれば fail にする", async (context) => {
  const root = await writeTranslationFixture(context, {
    declaredDx: 2,
    rasterizationTolerance: false,
    captureDevice: true,
  });

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.disagreements, 1);
  assert.equal(summary.rows[0].oracle, "fail");
  assert.equal(summary.rows[0].pixelOracle, "pass");
  assert.equal(summary.rows[0].evidenceChecks[0].kind, "translation");
  assert.equal(summary.rows[0].evidenceChecks[0].ok, false);
});

test("independentSystemUiAlignment は rasterizationTolerance が無くても再計測する", async (context) => {
  const root = await createPair([
    {
      name: "system-ui-aligned",
      image: "same.png",
      expectedVerdict: "pass",
      independentSystemUiAlignment: {
        matchRate: 100,
        diffPixelCount: 0,
        translation: { x: 0, y: 0 },
      },
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.rows[0].oracle, "pass");
  assert.equal(summary.rows[0].evidenceChecks[0].kind, "systemUiAlignment");
  assert.equal(summary.rows[0].evidenceChecks[0].ok, true);
});

test("independentSystemUiAlignment の期待値と違えば、通常の残差が pass でも照合を失敗させる", async (context) => {
  const root = await createPair([
    {
      name: "system-ui-wrong-expectation",
      image: "same.png",
      expectedVerdict: "pass",
      independentSystemUiAlignment: {
        matchRate: 100,
        diffPixelCount: 1,
        translation: { x: 0, y: 0 },
      },
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.rows[0].pixelOracle, "pass");
  assert.equal(summary.rows[0].oracle, "fail");
  assert.equal(summary.rows[0].evidenceChecks[0].ok, false);
  assert.equal(summary.rows[0].agrees, false);
});

test("検体が 1 件も無いときは、場所の取り違えとして失敗する", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-empty-"));
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, FIGDIFF_ORACLE_FIXTURE_ROOT: root },
  });

  assert.equal(result.status, 2);
});

test("検体を 1 件も持たない組があれば、ほかが一致していても失敗する", async (context) => {
  const root = await createPair([{ name: "same", image: "same.png", expectedVerdict: "pass" }]);
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "pair-empty"));
  await writeFile(
    join(root, "pair-empty", "expected.json"),
    JSON.stringify({ pairId: "pair-empty", figmaFrame: "figma.png", variants: [] }),
  );

  const { status, stderr } = run(root);

  assert.equal(status, 1);
  assert.match(stderr, /pair-empty/);
});

test("ignoreRegions が全面を覆う検体は、比べた画素が無いので判定できなかったものとして失敗する", async (context) => {
  const root = await createPair([
    {
      name: "full-mask",
      image: "other.png",
      expectedVerdict: "pass",
      ignoreRegions: [{ x: 0, y: 0, width: 16, height: 16 }],
    },
  ]);
  context.after(() => rm(root, { recursive: true, force: true }));

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.unjudged, 1);
  assert.equal(summary.rows[0].agrees, null);
});

test("ignoreRegions で差分だけを外した検体は、残りの画素で照合する", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-mask-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const pair = join(root, "pair-mask");
  await mkdir(pair);
  await solid(join(pair, "figma.png"), "white");
  // 左上 4x4 だけ黒い。そこを外せば残りは一致、外さなければ食い違う。
  await sharp({ create: { width: 16, height: 16, channels: 3, background: "white" } })
    .composite([
      {
        input: { create: { width: 4, height: 4, channels: 3, background: "black" } },
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toFile(join(pair, "spot.png"));
  await writeFile(
    join(pair, "expected.json"),
    JSON.stringify({
      pairId: "pair-mask",
      figmaFrame: "figma.png",
      variants: [
        {
          name: "masked",
          image: "spot.png",
          expectedVerdict: "pass",
          ignoreRegions: [{ x: 0, y: 0, width: 4, height: 4 }],
        },
        { name: "unmasked", image: "spot.png", expectedVerdict: "fail" },
      ],
    }),
  );

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.disagreements, 0);
});

test("寸法が違う検体は fail として照合する", async (context) => {
  const root = await createPair([{ name: "same", image: "same.png", expectedVerdict: "pass" }]);
  context.after(() => rm(root, { recursive: true, force: true }));
  await sharp({ create: { width: 16, height: 20, channels: 3, background: "white" } })
    .png()
    .toFile(join(root, "pair-test", "taller.png"));
  const expectedPath = join(root, "pair-test", "expected.json");
  await writeFile(
    expectedPath,
    JSON.stringify({
      pairId: "pair-test",
      figmaFrame: "figma.png",
      variants: [{ name: "taller", image: "taller.png", expectedVerdict: "pass" }],
    }),
  );

  const { status, summary } = run(root);

  assert.equal(status, 1);
  assert.equal(summary.rows[0].oracle, "fail");
  assert.equal(summary.disagreements, 1);
});

test("重なった ignoreRegions は同じ画素を二度数えず、残差を大きく見積もらない", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-overlap-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const pair = join(root, "pair-overlap");
  await mkdir(pair);
  const white = { width: 100, height: 100, channels: 3, background: "white" };
  await sharp({ create: white }).png().toFile(join(pair, "figma.png"));
  // 下端に黒い 20 画素。上 40 行を外した残り 6000 画素に対して残差 20 / 6000 ≒ 0.0033 で pass。
  // 同じ領域を二度数えると分母が 2000 になり、残差 0.01 で fail と誤る。
  await sharp({ create: white })
    .composite([
      {
        input: { create: { width: 10, height: 2, channels: 3, background: "black" } },
        left: 0,
        top: 98,
      },
    ])
    .png()
    .toFile(join(pair, "spot.png"));
  const region = { x: 0, y: 0, width: 100, height: 40 };
  await writeFile(
    join(pair, "expected.json"),
    JSON.stringify({
      pairId: "pair-overlap",
      figmaFrame: "figma.png",
      variants: [
        {
          name: "twice",
          image: "spot.png",
          expectedVerdict: "pass",
          // 実機由来の検体として、合成検体向けの強差分 0 要求からは外す。
          // ここで見たいのは強差分ではなく、重なったマスクを二度引いた時の残差分母。
          captureDevice: "android",
          ignoreRegions: [region, region],
        },
      ],
    }),
  );

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.rows[0].oracle, "pass");
});

test("合成検体の小さい強差分は pixelmatch 残差がしきい値未満でも fail にする", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "figdiff-oracle-agreement-strong-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const pair = join(root, "pair-strong");
  await mkdir(pair);
  const white = { width: 100, height: 100, channels: 3, background: "white" };
  await sharp({ create: white }).png().toFile(join(pair, "figma.png"));
  await sharp({ create: white })
    .composite([
      {
        input: { create: { width: 1, height: 1, channels: 3, background: "black" } },
        left: 50,
        top: 50,
      },
    ])
    .png()
    .toFile(join(pair, "one-pixel.png"));
  await writeFile(
    join(pair, "expected.json"),
    JSON.stringify({
      pairId: "pair-strong",
      figmaFrame: "figma.png",
      variants: [{ name: "one-pixel", image: "one-pixel.png", expectedVerdict: "fail" }],
    }),
  );

  const { status, stderr, summary } = run(root);

  assert.equal(status, 0, stderr);
  assert.equal(summary.rows[0].oracle, "fail");
  assert.equal(summary.rows[0].strongDiffRatio > 0, true);
});

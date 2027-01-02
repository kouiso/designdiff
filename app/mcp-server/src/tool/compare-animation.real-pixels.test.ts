import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createMcpServer } from "../server.js";

// 灰色の地に、時刻ごとに濃さが変わる箱を置く。設計は 100ms ごとに 100 → 140 → 180 になる。
const width = 120;
const height = 90;
let directory = "";

async function frame(gray: number) {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 20; y < 70; y += 1) {
    for (let x = 30; x < 90; x += 1) {
      data.fill(gray, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  const file = path.join(directory, `gray${gray}.png`);
  await sharp(data, { raw: { width, height, channels: 4 } })
    .png()
    .toFile(file);
  return file;
}

beforeAll(async () => {
  directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "figdiff-animation-")));
  vi.stubEnv("FIGDIFF_ALLOWED_DIRS", directory);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(directory, { recursive: true, force: true });
});

const delays = [
  {
    delayMs: 100,
    status: "PASS",
    impl: [
      [100, 0],
      [100, 100],
      [140, 200],
      [180, 300],
    ],
  },
  {
    delayMs: 200,
    status: "FAIL",
    impl: [
      [100, 0],
      [100, 200],
      [140, 300],
      [180, 400],
    ],
  },
];

describe("compare_animation の時刻の対応づけ (実画素)", () => {
  it.each(delays.flatMap((delay) => [0.1, 0.5].map((threshold) => ({ ...delay, threshold }))))(
    "$delayMs ms の遅れはしきい値 $threshold でも $status",
    async ({ delayMs, status, impl, threshold }) => {
      const frames = (list: number[][]) =>
        Promise.all(list.map(async ([gray, atMs]) => ({ path: await frame(gray), at_ms: atMs })));
      const designFrames = await frames([
        [100, 0],
        [140, 100],
        [180, 200],
      ]);
      const server = createMcpServer();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "compare-animation-real-pixels", version: "1.0.0" });
      await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
      try {
        const response = await client.callTool({
          name: "compare_animation",
          arguments: {
            design_source: designFrames[0]?.path,
            design_frames: designFrames,
            screenshot_frames: await frames(impl),
            threshold,
          },
        });

        expect(response.structuredContent).toMatchObject({
          temporal: { status, maxAbsDriftMs: delayMs },
        });
      } finally {
        await client.close();
      }
    },
  );
});

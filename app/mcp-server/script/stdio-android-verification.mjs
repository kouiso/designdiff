// Android 実機/エミュレータ撮影の検証 (adb 前提)。
// X05: 複数端末が繋がっている状態で対象端末の指定が効き、誤端末へ
//      黙って切り替わらないこと。不存在 serial は明示拒否。
// X07: capture_scroll で実 swipe → 分割撮影 → 結合し、system UI マスクの
//      根拠が追跡できること。
// 判定は adb 直接撮影・実 PNG 寸法・scrollCapture 報告で行う
// (FigDiff の status/matchRate はオラクルにしない)。
//
// 前提: `adb devices` に ready な端末が1台以上あること。
// X05 の複数台拒否は2台以上見える時のみ検証する (単端末環境では実機1台の
// 撮影・scroll のみを証跡化し、複数台ケースは複数台環境の証跡で担保する)。
// 環境変数:
//   ANDROID_EXPECT_SERIALS  見えているべき serial のカンマ区切り一覧
//   ANDROID_SCROLL_DEVICE   scroll 試験に使う serial (既定: emulator優先、
//                           無ければ先頭端末)
//   ANDROID_PAGE_URL        scroll 対象ページの URL。既定は driver が立てる
//                           ローカルサーバ (emulator は 10.0.2.2、実機は
//                           adb reverse + 127.0.0.1)。実機と driver ホストが
//                           別ネットワークの時は同一LAN上のURLを渡す —
//                           adb reverse は複数 adb ホスト接続下で不安定なため。
// 証跡dirを第1引数に取る。

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import sharp from "sharp";

import { STRIPE_COLORS, verifyStripeStitch } from "./lib/stripe-stitch-oracle.mjs";
import {
  waitForFixtureHidden,
  waitForPageRender,
  x07ScrollGate,
} from "./lib/page-render-oracle.mjs";
import { waitForPackageFocus, waitForProcessExit } from "./lib/chrome-relaunch.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const entry = join(root, "app/mcp-server/dist/index.js");
const evidenceDir = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (!evidenceDir) throw new Error("evidence dir argument is required");

const sandbox = await mkdtemp(join(tmpdir(), "figdiff-android-"));
const home = join(sandbox, "home");
const store = join(evidenceDir, "figdiff-home");
const work = join(sandbox, "work");
for (const d of [home, store, work]) await mkdir(d, { recursive: true });
await mkdir(evidenceDir, { recursive: true });

const evidence = { schemaVersion: 1, protocolErrors: [], results: {} };

// 途中の assert で落ちても、そこまでに集めた診断は artifacts に残す。
// oracle の失敗が「何を見て落ちたか」を調べるための材料を失わない。
const persistEvidence = () => {
  try {
    writeFileSync(join(evidenceDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  } catch (error) {
    // 証跡の書き出し失敗で本来のエラーを上書きしない。ただし無言で握り潰すと
    // 「書き出した」前提でアーティファクトが空になるので警告は残す。
    console.warn(`[warn] evidence.json write failed: ${error}`);
  }
};
process.on("uncaughtException", (error) => {
  persistEvidence();
  throw error;
});
const protocolErrors = evidence.protocolErrors;

const adb = async (args, opts = {}) =>
  await execFileAsync("adb", args, { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...opts });

// 独立オラクル: adb devices -l を製品を通さず読む。
const { stdout: devicesOut } = await adb(["devices", "-l"]);
const devices = devicesOut
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.trim())
  .filter((line) => line !== "")
  .map((line) => {
    const [serial, state, ...rest] = line.split(/\s+/);
    const model = rest.find((f) => f.startsWith("model:"))?.slice(6) ?? null;
    return { serial, state, model };
  });
evidence.results.connectedDevices = devices;
const ready = devices.filter((d) => d.state === "device");
assert.ok(ready.length >= 1, `X05 needs >=1 ready android device, got ${ready.length}`);
const expectedSerials = process.env.ANDROID_EXPECT_SERIALS?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (expectedSerials) {
  assert.deepEqual(
    ready.map((d) => d.serial).sort(),
    [...expectedSerials].sort(),
    `ready devices ${ready.map((d) => d.serial)} must match ANDROID_EXPECT_SERIALS ${expectedSerials}`,
  );
}
evidence.results.deviceSelectionMode = ready.length >= 2 ? "multi-device" : "single-device";
const emulator = ready.find((d) => d.serial.startsWith("emulator-")) ?? null;
const physical = ready.find((d) => !d.serial.startsWith("emulator-")) ?? null;
const captureTargets = [emulator, physical].filter((d) => d !== null);

// adb 直接撮影 (製品を通さない基準画像)。
const directShots = {};
for (const dev of captureTargets) {
  const p = join(evidenceDir, `adb-direct-${dev.serial}.png`);
  const { stdout } = await execFileAsync("adb", ["-s", dev.serial, "exec-out", "screencap", "-p"], {
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
  await writeFile(p, stdout);
  const meta = await sharp(p).metadata();
  directShots[dev.serial] = { width: meta.width, height: meta.height, model: dev.model };
}
evidence.results.directCaptures = directShots;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [entry],
  cwd: work,
  env: {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH,
    FIGDIFF_HOME: store,
    FIGDIFF_ALLOWED_DIRS: evidenceDir,
  },
  stderr: "pipe",
});
transport.stderr?.resume();
const client = new Client({ name: "android-verify", version: "1.0.0" });
client.onerror = (error) => protocolErrors.push(error.message);
await client.connect(transport);
const call = (name, args, timeout = 300_000) =>
  client.callTool({ name, arguments: args }, undefined, { timeout });
const text = (result) =>
  result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");

// 検体: 端末画面と無関係な単色デザイン。
const designPath = join(evidenceDir, "input-design.png");
await sharp({
  create: { width: 360, height: 800, channels: 3, background: { r: 240, g: 244, b: 250 } },
})
  .png()
  .toFile(designPath);

// X05a: serial 未指定 + 2台接続 → どちらかへ黙って切り替わらず明示拒否。
// 単端末環境では対象外 — serial 省略の自動選択が動くことだけ記録する。
if (ready.length >= 2) {
  const ambiguous = await call("compare_design", {
    design_source: designPath,
    capture_device: "android",
  });
  evidence.results.X05_ambiguous_rejected = {
    isError: ambiguous.isError === true,
    text: text(ambiguous).slice(0, 500),
  };
  assert.ok(
    ambiguous.isError === true,
    "two devices without serial must be rejected, not silently picked",
  );
  assert.match(text(ambiguous), /serial|device|ANDROID_SERIAL/i);
} else {
  const sole = await call("compare_design", {
    design_source: designPath,
    capture_device: "android",
  });
  evidence.results.X05_single_device_auto = {
    isError: sole.isError === true,
    note: "single-device environment: serial-less call must pick the only device",
    text: text(sole).slice(0, 500),
  };
  assert.ok(!sole.isError, `single-device serial-less capture failed: ${text(sole)}`);
}

const captureDir = join(home, ".figdiff", "cache", "capture");
evidence.results.X05_device_captures = {};
for (const dev of captureTargets) {
  // X05b/c: serial 指定 → 撮れる画像がその端末の寸法と一致。
  const res = await call("compare_design", {
    design_source: designPath,
    capture_device: "android",
    capture_device_serial: dev.serial,
  });
  assert.ok(!res.isError, `capture via ${dev.serial} failed: ${text(res)}`);
  const shots = (await readdir(captureDir)).sort();
  const latest = shots.at(-1);
  const meta = await sharp(join(captureDir, latest)).metadata();
  evidence.results.X05_device_captures[dev.serial] = {
    kind: dev === emulator ? "emulator" : "physical",
    captured: latest,
    width: meta.width,
    height: meta.height,
  };
  assert.equal(
    meta.width,
    directShots[dev.serial].width,
    `capture width must match adb direct for ${dev.serial}`,
  );
  assert.equal(
    meta.height,
    directShots[dev.serial].height,
    `capture height must match adb direct for ${dev.serial}`,
  );
}

// X05d: 不存在 serial → 明示拒否。
const bogus = await call("compare_design", {
  design_source: designPath,
  capture_device: "android",
  capture_device_serial: "no-such-serial-000",
});
evidence.results.X05_bogus_serial = {
  isError: bogus.isError === true,
  text: text(bogus).slice(0, 400),
};
assert.ok(bogus.isError === true, "nonexistent serial must be an explicit error");
assert.match(text(bogus), /not connected|not found|no-such-serial/i);

// X05e: 切断済み端末。ANDROID_TCP_SERIAL に adb disconnect 可能な
// tcp serial を渡した時だけ検証する (USB serial は disconnect 不可、
// emulator は emu kill 以外の切断手段がない)。
const tcpSerial = process.env.ANDROID_TCP_SERIAL;
if (tcpSerial) {
  const waitState = async (want, timeout = 30_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const { stdout } = await adb(["devices"]);
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith(tcpSerial));
      const state = line?.split(/\s+/)[1] ?? "absent";
      if (want === "device" ? state === "device" : state !== "device") return state;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return "timeout";
  };
  await adb(["connect", tcpSerial]).catch(() => {});
  assert.equal(await waitState("device"), "device", `${tcpSerial} must be connected first`);
  await adb(["disconnect", tcpSerial]);
  const after = await waitState("gone");
  const gone = await call("compare_design", {
    design_source: designPath,
    capture_device: "android",
    capture_device_serial: tcpSerial,
  });
  evidence.results.X05_disconnected = {
    stateAfterDisconnect: after,
    isError: gone.isError === true,
    text: text(gone).slice(0, 400),
  };
  assert.ok(gone.isError === true, "disconnected serial must be an explicit error");
  await adb(["connect", tcpSerial]);
  assert.equal(await waitState("device"), "device", `${tcpSerial} must reconnect`);
}

// X07: 対象端末に長いページを開かせて capture_scroll → 分割撮影→結合。
// emulator はホスト loopback が 10.0.2.2、実機は adb reverse で
// 端末側 127.0.0.1 をホストのこのプロセスのポートへ向ける。
const scrollDevice =
  ready.find((d) => d.serial === process.env.ANDROID_SCROLL_DEVICE) ?? emulator ?? ready[0];
// 実機は CSS ピクセル換算でビューポートが狭いので、分割が確実に起きる
// 長さ (6000px超) にしておく。テキストは入れない — Chrome の翻訳
// ポップアップが出て swipe を食うのを防ぐため。全面ベタ塗りだと
// フレーム間の重なり判定が付かず縫い目が曖昧になるので、行毎に一意な
// 縞模様を敷く。
const STRIPE_HEIGHT_CSS = 800;
const STRIPE_DARK_BAND_CSS = 40;
// 縞の色は oracle (stripe-stitch-oracle.mjs) と同じ定数を共有する。
// ここで別の値にすると「検体と判定が別の色」を前提にした試験になる。
const STRIPE_RGB = STRIPE_COLORS;
// 検体ページを CSS グラデーションではなく生成 PNG で描く理由:
// 実機・実エミュレータでは input swipe の指令量と実スクロール量が一致せず
// (fling・端折れ)、小数オフセットや transient 表示で行が完全一致しない
// ため、結合はほぼ必ず行の平均輝度による近似探索へ落ちる。周期縞のような
// 繰り返しコンテンツだと、近似スコアの最小が縞周期ぶんずれた位置にも並び、
// 実際より大きな重なりが選ばれて区画が圧縮・欠落する (#384 で oracle 検出)。
// 各区画の色と 40px の暗帯は oracle の区画・縮尺計測に必要なのでそのまま残し、
// 行ごとに乱数の輝度揺らぎを焼いて「どの 32 行窓もページ内で一意」な署名に
// する。揺らぎの振幅は oracle の色判定 (max-channel 差 60) に届かない ±32。
const fixtureRand = (() => {
  let seed = 0x384;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
const fixturePngHeight = STRIPE_HEIGHT_CSS * STRIPE_RGB.length;
const fixturePixels = new Uint8Array(fixturePngHeight * 3);
for (let y = 0; y < fixturePngHeight; y += 1) {
  const section = Math.floor(y / STRIPE_HEIGHT_CSS);
  const local = y % STRIPE_HEIGHT_CSS;
  const period = STRIPE_DARK_BAND_CSS * 2 + section * 8;
  const dark = local % period >= STRIPE_DARK_BAND_CSS + section * 8;
  const base = dark ? [0x11, 0x11, 0x11] : STRIPE_RGB[section];
  const wobble = Math.floor(fixtureRand() * 65) - 32;
  for (let c = 0; c < 3; c += 1) {
    fixturePixels[y * 3 + c] = Math.min(255, Math.max(0, base[c] + wobble));
  }
}
// 縦 1 css px = 1 png 行で、横幅は引き延ばして使う (行内は一様)。
const fixturePng = await sharp(fixturePixels, {
  raw: { width: 1, height: fixturePngHeight, channels: 3 },
})
  .png()
  .toBuffer();
// 撮影中に定期的に現れる transient 帯。トースト相当の fixture で、結合画像に
// 焼き付かないことを独立に確かめる。色は縞色と区別できる既知の値にする。
const TOAST_COLOR = [0xf5, 0xa6, 0x23];
const toastFixture = `<div style="position:fixed;left:8%;right:8%;bottom:24px;height:96px;background:#f5a623;border-radius:12px;animation:toastblink 3.2s linear infinite"></div><style>@keyframes toastblink{0%,55%{opacity:0}56%,84%{opacity:1}85%,100%{opacity:0}}</style>`;
// image-rendering:pixelated で非整数倍の拡大でも行端が滲まないようにし、
// 暗帯の高さ (oracle の縮尺推定の元) が正確に残るようにする。
const tallHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0"><img src="x07-stripes.png" alt="" style="display:block;width:100%;height:${fixturePngHeight}px;image-rendering:pixelated">${toastFixture}</body></html>`;
let pageServer;
let pageUrl;
if (process.env.ANDROID_PAGE_URL) {
  pageUrl = process.env.ANDROID_PAGE_URL;
} else {
  // 生成した縞画像を証跡に残す — oracle が落ちたとき、撮れた結合画像と
  // 「出すべきだったページ」を目で並べられると原因の切り分けが早い。
  await writeFile(join(evidenceDir, "x07-stripe-fixture.png"), fixturePng);
  pageServer = createServer((req, res) => {
    if (req.url === "/x07-stripes.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(fixturePng);
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(tallHtml);
  });
  await new Promise((r) => pageServer.listen(0, "127.0.0.1", r));
  const pagePort = pageServer.address().port;
  if (scrollDevice.serial.startsWith("emulator-")) {
    pageUrl = `http://10.0.2.2:${pagePort}/tall.html`;
  } else {
    await adb(["-s", scrollDevice.serial, "reverse", `tcp:${pagePort}`, `tcp:${pagePort}`]);
    pageUrl = `http://127.0.0.1:${pagePort}/tall.html`;
  }
}
evidence.results.scrollTarget = { serial: scrollDevice.serial, pageUrl };
// cold boot 直後などは Chrome が古いタブの静止画を出したまま renderer が
// 生きておらず swipe を受け付けない。force-stop してから開き直して
// 確実に生きた renderer へ描画させる。
const captureScreen = async () => {
  const { stdout } = await adb(["-s", scrollDevice.serial, "exec-out", "screencap", "-p"], {
    encoding: "buffer",
    maxBuffer: 50 * 1024 * 1024,
  });
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
};
const readChromePid = async () => {
  const result = await adb([
    "-s",
    scrollDevice.serial,
    "shell",
    "pidof",
    "com.android.chrome",
  ]).catch((error) => ({
    stdout: "",
    stderr: error instanceof Error ? error.message : String(error),
  }));
  return String(result.stdout ?? "");
};
// X07 の失敗が「結合」なのか「Chrome が前面から退いた環境要因」なのかを
// 分ける。swipe probe が launcher の app drawer を開いたまま残る個体では、
// 縞の描画後に Chrome だけが落ちると撮影対象が launcher へ戻る。
const readChromeFocus = async () => {
  const [{ stdout: windowDump }, pidResult] = await Promise.all([
    adb(["-s", scrollDevice.serial, "shell", "dumpsys", "window"]),
    adb(["-s", scrollDevice.serial, "shell", "pidof", "com.android.chrome"]).catch((error) => ({
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    })),
  ]);
  const focusLine = windowDump
    .split(/\r?\n/)
    .find((line) => line.includes("mCurrentFocus="))
    ?.trim();
  return {
    focus: focusLine ?? null,
    chromePid: String(pidResult.stdout ?? "").trim() || null,
  };
};
await adb(["-s", scrollDevice.serial, "shell", "am", "force-stop", "com.android.chrome"]).catch(
  () => {},
);
// force-stop は非同期で、停止中の package への start は端末に落とされることがある。
// 画面が launcher へ戻っただけでは停止完了を証明できないので、pid が消えるまで待つ。
const processStop = await waitForProcessExit({ readPid: readChromePid });
evidence.results.chromeProcessStop = processStop;
if (!processStop.stopped) {
  persistEvidence();
  assert.fail("Chrome process did not stop before relaunch");
}
// round 2 では round 1 の Chrome が fixture を表示したまま残る。force-stop 直後でも
// 端末はアプリの最終フレームを短時間映すことがあり、その残像を新しい描画と
// 取り違えると Chrome が foreground へ戻る前に scroll へ進んでホーム画面を撮る。
// 先に fixture が消えたことを見てから開き直す (#444 Android API34 の round 2 失敗)。
if (!process.env.ANDROID_PAGE_URL) {
  const hideWait = await waitForFixtureHidden({
    captureScreen,
    deadlineMs: 10_000,
    intervalMs: 500,
  });
  const { lastShot: staleShot, ...hideRecord } = hideWait;
  evidence.results.chromeRelaunchStop = hideRecord;
  if (!hideWait.hidden) {
    if (staleShot)
      await writeFile(join(evidenceDir, "chrome-relaunch-stale-fixture.png"), staleShot);
    persistEvidence();
    assert.fail(
      "Chrome kept showing the previous stripe fixture after force-stop; relaunch was not safe",
    );
  }
} else {
  evidence.results.chromeRelaunchStop = {
    note: "external ANDROID_PAGE_URL is not the stripe fixture; visual stale-frame wait skipped",
  };
}
const chromeLaunch = await adb([
  "-s",
  scrollDevice.serial,
  "shell",
  "am",
  "start",
  "-p",
  "com.android.chrome",
  "-a",
  "android.intent.action.VIEW",
  "-d",
  pageUrl,
]);
evidence.results.chromeLaunch = {
  stdout: String(chromeLaunch.stdout ?? "").trim(),
  stderr: String(chromeLaunch.stderr ?? "").trim(),
};
// am start は exit 0 でも端末側で落とされると launcher のまま残る。描画待ちへ進む前に、
// window focus が Chrome へ移ったことを別途確かめる。
const focusWait = await waitForPackageFocus({
  readFocus: async () => (await readChromeFocus()).focus,
  packageName: "com.android.chrome",
});
evidence.results.chromeFocusWait = focusWait;
if (!focusWait.focused) {
  persistEvidence();
  assert.fail("Chrome did not come to the foreground after relaunch");
}
// ブラウザ描画待ち。低速エミュレータでは固定時間待ちだとページ未描画のまま
// scroll が走って1枚しか撮れないので、縞模様の彩色画素が出るまで待つ。
// 判定は画面サイズ非依存の比率 + 既知 fixture 色で行う
// (lib/page-render-oracle.mjs — 小さい画面で標本数が閾値未満になる誤判定の修正)。
// 結合画像の行を走査し、トースト色に見える行を数える。行は中央付近の3列の
// 過半数がトースト色のときだけカウントする (縞の縁の混色を除外)。
const countToastRows = async (png) => {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let rows = 0;
  for (let y = 0; y < info.height; y += 1) {
    let hits = 0;
    for (const ratio of [0.4, 0.5, 0.6]) {
      const offset = (y * info.width + Math.floor(info.width * ratio)) * info.channels;
      const distance = Math.max(
        Math.abs(data[offset] - TOAST_COLOR[0]),
        Math.abs(data[offset + 1] - TOAST_COLOR[1]),
        Math.abs(data[offset + 2] - TOAST_COLOR[2]),
      );
      if (distance <= 60) hits += 1;
    }
    if (hits >= 2) rows += 1;
  }
  return rows;
};
const pageRenderWait = await waitForPageRender({
  captureScreen,
  // ANDROID_PAGE_URL 指定時は縞 fixture でないので彩色比率だけで判定する
  fixturePage: !process.env.ANDROID_PAGE_URL,
});
const { lastShot: unrenderedShot, ...waitRecord } = pageRenderWait;
evidence.results.pageRenderWait = waitRecord;

// 描画が確認できないまま X07 を走らせると、環境の不具合が製品の結合
// 不具合と見分けられなくなる。timeout 時は検体画像と判定内訳を残し、
// X07 は NOT_RUN として記録して止める。
const scrollGate = x07ScrollGate(pageRenderWait);
if (!scrollGate.proceed) {
  if (unrenderedShot) {
    await writeFile(join(evidenceDir, "page-render-timeout.png"), unrenderedShot);
  }
  evidence.results.X07_android_scroll = scrollGate.record;
  persistEvidence();
  assert.fail(
    `scroll page did not render within the wait deadline (${waitRecord.reason}) — X07 was not run`,
  );
}

// captureDir は X05 など他の撮影も共有する。辞書順の末尾を X07 の結合画像と
// 決め打ちしないよう、撮影前の一覧を控えて差分から新規ファイルを特定する。
const shotsBeforeScroll = new Set(await readdir(captureDir));
const chromeFocusBeforeScroll = await readChromeFocus();
const scrollResult = await call("compare_design", {
  design_source: designPath,
  capture_device: "android",
  capture_device_serial: scrollDevice.serial,
  capture_scroll: true,
});
const chromeFocusAfterScroll = await readChromeFocus();
const scrollPayload = scrollResult.structuredContent ?? {};
evidence.results.X07_android_scroll = {
  isError: scrollResult.isError === true,
  status: scrollResult.isError ? "FAIL" : "PASS",
  comparisonStatus: scrollPayload.status,
  scrollCapture: scrollPayload.scrollCapture,
  chromeFocusBeforeScroll,
  chromeFocusAfterScroll,
  ignoreRegionResolution: scrollPayload.ignoreRegionResolution
    ? {
        effectiveRegions: scrollPayload.ignoreRegionResolution.effectiveRegions,
        maskedPixelCount: scrollPayload.ignoreRegionResolution.maskedPixelCount,
        maskSha256: scrollPayload.ignoreRegionResolution.maskSha256,
      }
    : undefined,
  textHead: text(scrollResult).slice(0, 400),
};
if (!scrollResult.isError) {
  const sc = scrollPayload.scrollCapture;
  assert.ok(sc, "scroll capture must produce a scrollCapture report");
  assert.ok((sc.captureCount ?? 0) >= 2, `scroll must capture >=2 frames, got ${sc.captureCount}`);
  assert.ok(
    (sc.stitchedHeight ?? 0) > (sc.viewportHeight ?? 0),
    `stitched height ${sc.stitchedHeight} must exceed viewport ${sc.viewportHeight}`,
  );
  // 製品の自己申告 (scrollCapture) だけでは、整合した数字を返しつつ結合画像が
  // 壊れている実装を通してしまう。既知の縞模様ページなので、撮れた結合画像の
  // 画素を独立に読み、8色の順序・欠落・重複・区画の伸縮を確かめる。
  // 自分で用意したページ (ANDROID_PAGE_URL 指定時) は縞模様でないので対象外。
  if (!process.env.ANDROID_PAGE_URL) {
    const newShots = (await readdir(captureDir))
      .filter((name) => name.endsWith(".png") && !shotsBeforeScroll.has(name))
      .sort();
    assert.equal(
      newShots.length,
      1,
      `X07 must create exactly one new capture png, got ${newShots.length}: ${newShots.join(", ")}`,
    );
    const stitchedShot = newShots[0];
    // 実機で oracle が落ちたとき、閾値を実測で決め直せるよう結合画像そのものを証跡に残す
    // (サンドボックスの一時領域は実行後に消える)。判定の前に複製する。
    await copyFile(join(captureDir, stitchedShot), join(evidenceDir, "x07-stitched.png"));
    const stitchedBuffer = await readFile(join(captureDir, stitchedShot));
    const stitchCheck = await verifyStripeStitch(stitchedBuffer);
    const toastRows = await countToastRows(stitchedBuffer);
    evidence.results.X07_android_scroll.independentStitchCheck = {
      image: stitchedShot,
      ...stitchCheck,
      toastRows,
    };
    // assert で落ちると sequence / sectionRows / reasons が artifacts から
    // 消えるので、判定の前に必ず永続化する。
    persistEvidence();
    assert.ok(
      stitchCheck.ok,
      `stitched image failed the independent stripe oracle: ${stitchCheck.reasons.join("; ")}`,
    );
    // 撮影中に現れた transient 帯は結合画像に焼き付かないはず (焼き付く =
    // 製品がトースト等の一時表示を除外できていない)。
    // transient 帯が結合画像に残るのは撮影品質の問題だが、製品が一時表示を
    // 除外する責務かは仕様未定のため失敗にはせず証跡だけに残す
    // (evidence.toastRows)。0 でない時は調査対象として警告する。
    if (toastRows !== 0) {
      console.warn(`[warn] stitched image baked the transient toast band (rows: ${toastRows})`);
    }
    // X07 の契約には system-UI マスクも含まれる。メタデータを記録するだけでは
    // 幾何が壊れても通るので、除外領域が空でないことまで確かめる。
    const resolution = scrollPayload.ignoreRegionResolution;
    assert.ok(
      Array.isArray(resolution?.effectiveRegions) &&
        resolution.effectiveRegions.length > 0 &&
        (resolution.maskedPixelCount ?? 0) > 0,
      "scroll capture must report non-empty effective ignore regions masking system UI pixels",
    );
  }
} else {
  evidence.results.X07_android_scroll.note = "scroll capture returned error — see textHead";
}
pageServer?.close();

// X05f: 未認証端末。adbkey を未承認の別鍵へすり替えて adb server を
// 再起動すると、端末は unauthorized 状態になる — その状態での撮影が
// 明示エラーになることを検証する。adb server 再起動で全接続が切れる
// ため最後に実行する。ANDROID_UNAUTHORIZED_SERIAL に対象 serial を渡す。
const unauthSerial = process.env.ANDROID_UNAUTHORIZED_SERIAL;
if (unauthSerial?.includes(":")) {
  // tcpip の adbd はクライアント鍵の RSA 認証を強制しない — 実測で
  // rogue key にすり替えても `device` のままだった。クライアント側
  // では unauthorized 状態を作れない transport なので、この経路は
  // assert せず環境不適として記録する (USB/emulator serial で検証)。
  evidence.results.X05_unauthorized = {
    serial: unauthSerial,
    inapplicable: "tcpip adbd accepts rogue client key (measured: stays `device`)",
  };
} else if (unauthSerial) {
  const androidDir = join(homedir(), ".android");
  const keyBackup = join(sandbox, "adbkey-backup");
  const keyPubBackup = join(sandbox, "adbkey-pub-backup");
  const rogueKey = join(sandbox, "rogue-adbkey");
  await adb(["keygen", rogueKey]);
  const deviceState = async () => {
    const { stdout } = await adb(["devices"]);
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith(unauthSerial));
    return line?.split(/\s+/)[1] ?? "absent";
  };
  try {
    await copyFile(join(androidDir, "adbkey"), keyBackup);
    await copyFile(join(androidDir, "adbkey.pub"), keyPubBackup);
    await copyFile(rogueKey, join(androidDir, "adbkey"));
    await copyFile(`${rogueKey}.pub`, join(androidDir, "adbkey.pub"));
    await adb(["kill-server"]);
    if (unauthSerial.includes(":")) await adb(["connect", unauthSerial]).catch(() => {});
    // unauthorized が現れるまで待つ (USB は自動再接続で handshake する)
    const deadline = Date.now() + 30_000;
    let state = await deviceState();
    while (state !== "unauthorized" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      state = await deviceState();
    }
    const unauth = await call("compare_design", {
      design_source: designPath,
      capture_device: "android",
      capture_device_serial: unauthSerial,
    });
    evidence.results.X05_unauthorized = {
      deviceState: state,
      isError: unauth.isError === true,
      text: text(unauth).slice(0, 400),
    };
    assert.equal(state, "unauthorized", `${unauthSerial} must be unauthorized under rogue key`);
    assert.ok(unauth.isError === true, "unauthorized device must be an explicit error");
  } finally {
    // 必ず承認済み鍵へ戻す。戻せなければ後続の検証が全滅する。
    await copyFile(keyBackup, join(androidDir, "adbkey"));
    await copyFile(keyPubBackup, join(androidDir, "adbkey.pub"));
    await adb(["kill-server"]);
    if (unauthSerial.includes(":")) {
      await adb(["connect", unauthSerial]).catch(() => {});
    } else {
      await adb(["devices"]).catch(() => {});
    }
    const deadline = Date.now() + 30_000;
    let state = await deviceState();
    while (state !== "device" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      state = await deviceState();
    }
    evidence.results.X05_unauthorized_recovery = { state };
    assert.equal(state, "device", `${unauthSerial} must be authorized again after key restore`);
  }
}

assert.equal(protocolErrors.length, 0, `protocol errors: ${protocolErrors.join(" | ")}`);
await writeFile(join(evidenceDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
await client.close();
console.info(join(evidenceDir, "evidence.json"));

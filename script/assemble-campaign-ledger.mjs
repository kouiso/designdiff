// 台帳組立器: driver が吐いた evidence を campaign-ledger.json の run record へ変換する。
// 各 run は verify-campaign-evidence.mjs の requiredCampaignRuns キーに対応し、
// 期待・実測・oracle・証跡をケース単位で区別する。ここでは証跡の機械的整合だけを組み立て、
// 実測の意味判断は各 driver の独立 oracle が担った前提を変えない。

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { surfaceBuildDigest } from "./build-digest.mjs";
import { caseDescriptions, driverCoverage } from "./campaign-case-map.mjs";
import { requiredCampaignRuns } from "./verify-campaign-evidence.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// 凍結 SHA の blob に .patch を当てた結果のハッシュ候補を返す。取込側チェックアウトの
// 作業ツリーは見ない — 実行時パッチは誰にもコミットされず、後続ブランチで対象が
// 変わっても、Windows の autocrlf で CRLF になっても、ここは影響を受けん。
// 宣言側の sha256 は runner の作業ツリー(CRLF の可能性あり)で取るため、LF と
// CRLF 正規化の両方を候補にする。
const patchedDigests = async ({ repoRoot, sha, path, patchBytes }) => {
  const tmp = await mkdtemp(join(tmpdir(), "figdiff-harness-"));
  try {
    const target = join(tmp, path);
    let base = null;
    try {
      base = (
        await execFileAsync("git", ["show", `${sha}:${path}`], {
          cwd: repoRoot,
          encoding: "buffer",
          maxBuffer: 64 * 1024 * 1024,
        })
      ).stdout;
    } catch {
      base = null; // 凍結 SHA に無いパス = パッチが新規作成するファイル
    }
    await mkdir(dirname(target), { recursive: true });
    if (base) await writeFile(target, base);
    const patchFile = join(tmp, ".harness.patch");
    await writeFile(patchFile, patchBytes);
    await execFileAsync("git", ["apply", "--include", path, patchFile], { cwd: tmp });
    const result = await readFile(target);
    const lf = result.toString("latin1").replace(/\r\n/g, "\n");
    return [
      sha256(result),
      sha256(Buffer.from(lf, "latin1")),
      sha256(Buffer.from(lf.replace(/\n/g, "\r\n"), "latin1")),
    ];
  } catch {
    return [];
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
};

// round 証跡 dir に記録された実行時ドライバパッチの対象パス一覧。
// harness-patches.json は {patches:[{path,sha256,reason}]} で、差分自体も
// 同 dir の *.patch として残る。宣言の sha256 は「凍結 SHA の blob に *.patch を
// 当てた後のファイル」のハッシュで、取込側の作業ツリーでは検証しない。
// 当たらない/ハッシュ不一致の宣言はパス名だけの許可になりえるので拒否する。
// 記録・検証が無ければ空配列(=従来どおり全拒否)。
const readHarnessPatches = async (roundDir, sha, repoRoot = root) => {
  try {
    const record = JSON.parse(await readFile(join(roundDir, "harness-patches.json"), "utf8"));
    const allowed = [];
    const patchNames = (await readdir(roundDir)).filter((name) => name.endsWith(".patch"));
    for (const patch of record?.patches ?? []) {
      if (!patch?.path || !patch?.sha256) continue;
      let verified = false;
      for (const name of patchNames) {
        const patchBytes = await readFile(join(roundDir, name));
        if (!patchBytes.includes(patch.path)) continue;
        const digests = await patchedDigests({ repoRoot, sha, path: patch.path, patchBytes });
        if (digests.includes(patch.sha256)) {
          verified = true;
          break;
        }
      }
      if (verified) allowed.push(patch.path);
    }
    return allowed;
  } catch {
    return [];
  }
};

const usage = () => {
  process.stderr.write(
    [
      "usage: node script/assemble-campaign-ledger.mjs \\",
      "  --sha <frozen product sha> --round <1|2> --platform <linux-wsl|windows|macos|repository> \\",
      "  --runs <runs-manifest.json> --out <ledger-dir> [--known-defects <registry.json>]",
      "",
      "runs-manifest.json: [{ driver, evidenceDir, executedAt, environment, buildDigest }]",
      "evidenceDir: driver が evidence.json を置いた dir (repo相対または絶対パス)",
    ].join("\n") + "\n",
  );
};

const parseArgs = (argv) => {
  const args = {};
  for (let i = 2; i < argv.length; i += 2) args[argv[i].replace(/^--/, "")] = argv[i + 1];
  return args;
};

// driver エントリの route 表記を ledger の必須経路名へ正規化する。
const normalizeRoute = (route) =>
  route === "x09-mcp" ? "mcp" : route === "x09-desktop" ? "desktop" : route;

// case+route+platform に対応する driverCoverage エントリを全て返す。
// 同一ケースへ複数 driver が別角度の証拠を出す構成を許す (X09 相互方向・
// M04 の合成+実Figma 等)。先勝ち1件にすると片側の検証が台帳から抜ける。
const providersFor = (caseId, route, platform) =>
  driverCoverage.filter(
    (entry) =>
      normalizeRoute(entry.route) === route &&
      entry.provides.includes(caseId) &&
      (entry.platforms ?? ["linux-wsl", "windows", "macos"]).includes(platform),
  );

// results のキーは `C04` または `C04_xxx` 形式 — 接頭辞でケースへ帰属させる。
const entriesForCase = (results, caseId) =>
  Object.entries(results ?? {}).filter(([key]) => key === caseId || key.startsWith(`${caseId}_`));

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

const copyArtifact = async (source, targetDir, targetName) => {
  await mkdir(targetDir, { recursive: true });
  const target = join(targetDir, targetName);
  await copyFile(source, target);
  const bytes = await readFile(target);
  assert.ok(bytes.length > 0, `empty artifact ${target}`);
  return { path: target, sha256: sha256(bytes), bytes };
};

const assemble = async ({ sha, round, platform, runsPath, outDir, knownDefectsPath }) => {
  const runManifest = await readJson(resolve(runsPath));
  const knownDefectIds = new Set(
    knownDefectsPath
      ? (await readJson(resolve(knownDefectsPath))).map((d) => (typeof d === "string" ? d : d.id))
      : [],
  );
  const out = resolve(outDir);
  const roundRuns = requiredCampaignRuns.filter(
    (run) => run.round === round && run.platform === platform,
  );

  const evidenceByDriver = new Map();
  const disqualifiedByDriver = new Map();
  for (const entry of runManifest) {
    const dir = resolve(root, entry.evidenceDir);
    const evidencePath = join(dir, entry.evidenceFile ?? "evidence.json");
    const evidence = await readJson(evidencePath);
    // driver が記録した実リビジョンと凍結 SHA を照合する。evidence を
    // 別コミットで取ったまま --sha を指すと台帳は全部PASSに見えるが、
    // 記録の「同一凍結SHA」条件が実質崩れるため取込自体を拒否する。
    if (evidence.revision !== undefined && evidence.revision !== sha) {
      disqualifiedByDriver.set(
        entry.driver,
        `evidence revision ${evidence.revision} != frozen ${sha}`,
      );
      continue;
    }
    // 収集中のツリー差分は証跡dirの未追跡化で必ず出るため、docs/evidence
    // 配下だけを許容する。それ以外の dirty は「凍結品とは別物が動いた」
    // 印なので取込を拒否する。
    const dirtyState = evidence.dirtyState;
    if (Array.isArray(dirtyState)) {
      const outsideEvidence = dirtyState.filter(
        (line) => typeof line === "string" && !line.includes("docs/evidence/"),
      );
      // 実行中 driver へのパッチは round 証跡 dir の harness-patches.json
      // (差分 + sha256 記録) で明示されていれば許容する。未記録の dirty は
      // 「凍結品とは別物が動いた」印なので取込を拒否する。
      if (outsideEvidence.length > 0) {
        const declared = new Set(await readHarnessPatches(dirname(dir), sha));
        const undeclared = outsideEvidence.filter(
          (line) => ![...declared].some((path) => line.includes(path)),
        );
        if (undeclared.length > 0) {
          disqualifiedByDriver.set(
            entry.driver,
            `dirty tree outside docs/evidence: ${undeclared.join(", ")}`,
          );
          continue;
        }
      }
    }
    // exit-writer 型 driver は fatal で途中落ちしても部分証跡を書く。
    // completed:false の部分結果を「全項 PASS」に見せないため取込拒否。
    if (evidence.completed === false) {
      disqualifiedByDriver.set(entry.driver, "partial evidence (completed=false)");
      continue;
    }
    evidenceByDriver.set(entry.driver, {
      manifest: entry,
      dir,
      evidencePath,
      evidence,
    });
  }

  const ledgerDir = join(out, "ledger", platform, `round-${round}`);
  const records = [];
  const skipped = [];

  for (const required of roundRuns) {
    const providers = providersFor(required.case, required.route, platform);
    const requiredProviders = providers.filter((p) => !p.optional);
    const optionalProviders = providers.filter((p) => p.optional);
    if (requiredProviders.length === 0) {
      skipped.push({ ...required, reason: "no required driver coverage declared" });
      continue;
    }

    // 必須 provider は全て証跡必須。optional provider は証跡があれば併記する。
    const contributions = [];
    const missing = [];
    const failed = [];
    for (const provider of [...requiredProviders, ...optionalProviders]) {
      const bundle = evidenceByDriver.get(provider.driver);
      if (!bundle) {
        if (!provider.optional) {
          const disqualifiedReason = disqualifiedByDriver.get(provider.driver);
          missing.push(
            disqualifiedReason ? `${provider.driver} (${disqualifiedReason})` : provider.driver,
          );
        }
        continue;
      }
      const entries = entriesForCase(bundle.evidence.results, required.case);
      if (entries.length === 0) {
        if (!provider.optional) missing.push(`${provider.driver} (no ${required.case}* entries)`);
        continue;
      }
      for (const [key, result] of entries) {
        const status =
          result?.status ??
          ((bundle.evidence.verificationFailures ?? []).includes(key) ? "FAIL" : "PASS");
        if (status !== "PASS") failed.push(`${provider.driver}:${key}`);
        else contributions.push({ provider, bundle, key, result });
      }
    }
    if (missing.length > 0) {
      skipped.push({ ...required, reason: `driver evidence missing: ${missing.join("; ")}` });
      continue;
    }
    if (failed.length > 0) {
      skipped.push({ ...required, reason: `driver checks failed: ${failed.join("; ")}` });
      continue;
    }

    const caseDir = join(ledgerDir, required.case, required.route);
    const description = caseDescriptions[required.case];
    assert.ok(description, `case description missing: ${required.case}`);

    const evidenceRefs = [];
    const actualByDriver = {};
    const expectedParts = [];
    const driverNames = [];
    const observedDefects = new Set();
    let buildDigest = "";
    let environment = "";
    let executedAt = "";
    let roundExecutionId = "";

    const idOf = (d) => (typeof d === "string" ? d : (d.id ?? JSON.stringify(d)));
    const copied = new Set();
    for (const { provider, bundle, key, result } of contributions) {
      const driverSlug = basename(provider.driver).replace(/\.mjs$/, "");
      const full = await copyArtifact(bundle.evidencePath, caseDir, `${driverSlug}-evidence.json`);
      evidenceRefs.push(full);
      copied.add(bundle.evidencePath);
      // screenshot や manifest 等の副産物も case 証跡として収める。
      for (const extra of bundle.manifest.extraArtifacts ?? []) {
        const source = resolve(bundle.dir, extra);
        if (copied.has(source)) continue;
        const artifact = await copyArtifact(source, caseDir, `${driverSlug}-${basename(extra)}`);
        evidenceRefs.push(artifact);
        copied.add(source);
      }
      if (!driverNames.includes(provider.driver)) driverNames.push(provider.driver);
      actualByDriver[`${driverSlug}:${key}`] = result.actual ?? result;
      if (result.expected) expectedParts.push(`${key}: ${result.expected}`);
      for (const id of (Array.isArray(result.knownDefects) ? result.knownDefects : []).map(idOf))
        observedDefects.add(id);
      for (const d of Array.isArray(bundle.evidence.knownDefects)
        ? bundle.evidence.knownDefects
        : []) {
        if (
          typeof d === "object" &&
          typeof d.observedIn === "string" &&
          d.observedIn.split(".")[0] === required.case
        )
          observedDefects.add(idOf(d));
      }
      buildDigest ||=
        bundle.manifest.buildDigest ??
        bundle.evidence.build?.sha256 ??
        bundle.evidence.product?.buildDigest ??
        "";
      environment ||= bundle.manifest.environment ?? platform;
      executedAt ||= bundle.manifest.executedAt ?? "";
      roundExecutionId ||= bundle.manifest.roundExecutionId ?? "";
    }

    // driver が build digest を記録しない経路では surface の dist/identity から
    // 決定論的に再計算する。凍結 build と同一内容なら値は一意に定まる。
    if (!buildDigest) {
      buildDigest = await surfaceBuildDigest({
        root,
        driver: contributions[0].provider.driver,
        sha,
      });
    }

    const defectList = [...observedDefects];
    const newDefects = defectList.filter((id) => !knownDefectIds.has(id));
    if (newDefects.length > 0) {
      skipped.push({
        ...required,
        reason: `uncatalogued defects observed: ${newDefects.join(",")}`,
      });
      continue;
    }

    const slicePath = join(caseDir, `${required.case}-result.json`);
    await writeFile(
      slicePath,
      `${JSON.stringify({ case: required.case, route: required.route, platform, drivers: driverNames, checks: contributions.map((c) => c.key), actual: actualByDriver }, null, 2)}\n`,
    );
    const sliceBytes = await readFile(slicePath);
    evidenceRefs.push({ path: slicePath, sha256: sha256(sliceBytes) });

    records.push({
      case: required.case,
      round,
      platform,
      route: required.route,
      roundExecutionId: roundExecutionId || runManifest[0]?.roundExecutionId || "",
      executedAt,
      productSha: sha,
      dirty: false,
      status: "PASS",
      newBugs: 0,
      observedKnownDefects: defectList,
      buildDigest,
      environment,
      input: description.input,
      steps: `${description.steps} [drivers: ${driverNames.join(", ")}]`,
      expected:
        expectedParts.length > 0 ? expectedParts.join(" | ") : description.oracle.description,
      actual: JSON.stringify(actualByDriver),
      oracle: description.oracle,
      evidence: evidenceRefs.map((a) => ({
        path: relative(out, a.path).split(sep).join("/"),
        sha256: a.sha256,
      })),
    });
  }

  await mkdir(ledgerDir, { recursive: true });
  const partial = {
    version: 1,
    platform,
    round,
    productSha: sha,
    generatedAt: new Date().toISOString(),
    recordCount: records.length,
    records,
    skipped,
  };
  const outFile = join(ledgerDir, "records.json");
  await writeFile(outFile, `${JSON.stringify(partial, null, 2)}\n`);
  return { records, skipped, outFile, ledgerDir };
};

// 各 platform の partial records を統合し、rounds metadata と併せて最終台帳を出す。
// merge は records の並び替えだけを行い、内容の再評価は validator へ委ねる。
const mergePartials = async ({ ledgerRoot, sha, roundsPath, outFile }) => {
  const rootDir = resolve(ledgerRoot);
  const rounds = await readJson(resolve(roundsPath));
  const partialFiles = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name === "records.json") partialFiles.push(full);
    }
  };
  await walk(join(rootDir, "ledger"));
  const runs = [];
  for (const file of partialFiles.sort()) {
    const partial = await readJson(file);
    for (const record of partial.records ?? []) runs.push(record);
  }
  const ledger = {
    version: 1,
    productSha: sha,
    scope:
      "Final 49-case campaign, two rounds and mandatory platform routes. Pre-final recovery evidence is not a completed run.",
    rounds,
    runs,
  };
  const target = join(rootDir, outFile ?? "campaign-ledger.json");
  await writeFile(target, `${JSON.stringify(ledger, null, 2)}\n`);
  return { target, runCount: runs.length, partials: partialFiles.length };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv);
  if (args.merge) {
    try {
      const result = await mergePartials({
        ledgerRoot: args.merge,
        sha: args.sha,
        roundsPath: args.rounds,
        outFile: args.out,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    }
  } else if (!args.sha || !args.round || !args.platform || !args.runs || !args.out) {
    usage();
    process.exitCode = 2;
  } else {
    try {
      const { records, skipped, outFile } = await assemble({
        sha: args.sha,
        round: Number(args.round),
        platform: args.platform,
        runsPath: args.runs,
        outDir: args.out,
        knownDefectsPath: args["known-defects"],
      });
      process.stdout.write(
        `${JSON.stringify({ outFile, records: records.length, skipped: skipped.length, skippedDetail: skipped }, null, 2)}\n`,
      );
      if (skipped.length > 0) process.exitCode = 1;
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}

export { assemble, readHarnessPatches };

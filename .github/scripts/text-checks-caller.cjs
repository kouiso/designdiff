// issue・PR・コメントの本文チェックの呼び出し側（#428）。コメントは公開内容だけを見る。
// 判定は brain #110 の本体の写し（.github/scripts/text-check/ の Python）に任せ、
// ここでは「対象外の判定」「本体の CLI を --json で呼ぶ」「知らせる文を作る」だけをする。
// 当たった文字そのものや追加の禁止語は、知らせる文にもログにも出さない（本体も規則名だけを返す）。
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const CHECKS_DIR = path.join(__dirname, "text-check");
// このリポのフォームとテンプレートの見出しを、本体の見出しの別名として渡す設定（brain #135・#139）。
const HEADINGS_CONFIG = path.join(__dirname, "..", "text-checks.headings.json");
const CHILD_OUTPUT_MAX_BUFFER = 8 * 1024 * 1024;

function isBotActor(login, config) {
  if (!login) return false;
  return login.endsWith("[bot]") || (config.skipActors || []).includes(login);
}

function shouldSkipFormat({ kind, author, labels = [], draft = false }, config) {
  if (isBotActor(author, config)) return true;
  if (kind === "pull_request" && draft) return true;
  if (kind === "issue" && labels.some((l) => (config.skipIssueLabels || []).includes(l)))
    return true;
  return false;
}

// edited では件名だけの変更でもイベントが来る。changes.body がある時だけ本文を検査する。
function hasBodyChange(action, changes) {
  return action !== "edited" || Boolean(changes && changes.body);
}

// 目印を真似た利用者のコメントを公式の結果と取り違えないよう、更新できるのは Actions のコメントだけにする。
function isOwnComment(comment) {
  return comment && comment.user && comment.user.login === "github-actions[bot]";
}

function findMarkedComment(comments, marker) {
  return comments.find((c) => isOwnComment(c) && (c.body || "").startsWith(`${marker}\n`));
}

// 追加の禁止語はリポにもログにも置かないので、secret の中身だけを runner の一時ファイルに書いて
// 本体へはパスで渡す（1行1語、# で始まる行は注釈）。未設定なら null。
function writeExtraFile(raw, dir) {
  if (!raw?.trim()) return null;
  const file = path.join(dir, `public-text-extra-${process.pid}.txt`);
  fs.writeFileSync(file, raw.endsWith("\n") ? raw : `${raw}\n`, { mode: 0o600 });
  return file;
}

// 追加の禁止語の生の値（PUBLIC_TEXT_EXTRA）を子プロセスの環境変数に置かない。渡すのはファイルのパスだけ。
function buildChildEnv(baseEnv, extraFile) {
  const env = { ...baseEnv };
  delete env.PUBLIC_TEXT_EXTRA;
  delete env.PUBLIC_TEXT_EXTRA_FILE;
  delete env.TEXT_CHECKS_CONFIG;
  if (extraFile) env.PUBLIC_TEXT_EXTRA_FILE = extraFile;
  return env;
}

// 結果のコメントを新しく作るか。指摘だけでなく「注意だけで通す形」も初回から知らせる。ジョブの赤は ok だけで決める。
function needsNewComment(result) {
  return !result.ok || (result.notices || []).length > 0;
}

function runCli(script, args, text, extraFile) {
  const env = buildChildEnv(process.env, extraFile);
  return spawnSync("python3", [path.join(CHECKS_DIR, script), ...args, "--json"], {
    input: text,
    encoding: "utf8",
    env,
    // GitHub の本文上限いっぱい（65,536文字）でも、行ごとの注意を JSON で受け切れるだけの容量にする。
    maxBuffer: CHILD_OUTPUT_MAX_BUFFER,
  });
}

// 公開内容チェック。本文が空（終了コード 2）は書いてはいけないものが無いので OK とする。
function runPublicCheck(text, { extraFile = null } = {}) {
  const r = runCli("public_text_check.py", [], text || "", extraFile);
  if (r.status === 2) return { ok: true, hits: [], notices: [] };
  if (r.status !== 0 && r.status !== 1)
    throw new Error(`public_text_check.py が終了コード ${r.status} で止まりました`);
  const data = JSON.parse(r.stdout);
  return { ok: data.ok, hits: data.hits, notices: data.notices };
}

// 書き方チェック。kind は issue か pr。既定ではこのリポの見出しの設定を渡す。configFile: null で本体の既定だけで判定する。
function runFormatCheck(text, kind, { configFile = HEADINGS_CONFIG } = {}) {
  const args = ["--kind", kind, ...(configFile ? ["--config", configFile] : [])];
  const r = runCli("format_check.py", args, text || "", null);
  if (r.status !== 0 && r.status !== 1)
    throw new Error(`format_check.py が終了コード ${r.status} で止まりました`);
  const data = JSON.parse(r.stdout);
  return { ok: data.ok, problems: data.problems };
}

// 規則ごとにまとめる（同じ規則が何行にも当たったら1行にする）。
function groupHits(hits) {
  const byRule = new Map();
  for (const h of hits) {
    const g = byRule.get(h.rule) || { rule: h.rule, count: 0, lines: [] };
    g.count += h.count;
    g.lines.push(h.line);
    byRule.set(h.rule, g);
  }
  return [...byRule.values()];
}

const MAX_REPORT_LINES = 20;

function formatLines(lines) {
  const shown = lines.slice(0, MAX_REPORT_LINES).join("・");
  const rest = lines.length - MAX_REPORT_LINES;
  return `${shown}行目${rest > 0 ? `（ほか${rest}行）` : ""}`;
}

function formatReport(kind, result, config, key = kind) {
  const marker = `${config.marker}:${key}`;
  if (kind === "public") {
    const notices = groupHits(result.notices || []).map(
      (n) => `- ${n.rule}: ${n.count}件、${formatLines(n.lines)}（止めない。書いてよいか確かめる）`,
    );
    if (result.ok) {
      return [
        `${marker}\n公開内容チェック: OK（当たった規則はありません）`,
        ...(notices.length ? ["注意だけで通す形が見つかりました。", ...notices] : []),
      ].join("\n");
    }
    const rows = groupHits(result.hits).map(
      (g) => `- ${g.rule}: ${g.count}件、${formatLines(g.lines)}`,
    );
    return [
      marker,
      "公開内容チェック: 要確認",
      "公開リポに書いてはいけない形の文字が見つかりました。当たった文字はここには書きません。本文を直してください。",
      ...rows,
      ...(notices.length ? ["注意だけで通す形も見つかりました。", ...notices] : []),
    ].join("\n");
  }
  if (result.ok) return `${marker}\n書き方チェック: OK`;
  return [
    marker,
    "書き方チェック: 足りない項目があります",
    ...result.problems.map((p) => `- ${p}`),
  ].join("\n");
}

module.exports = {
  CHECKS_DIR,
  HEADINGS_CONFIG,
  CHILD_OUTPUT_MAX_BUFFER,
  isBotActor,
  shouldSkipFormat,
  hasBodyChange,
  buildChildEnv,
  needsNewComment,
  isOwnComment,
  findMarkedComment,
  writeExtraFile,
  runPublicCheck,
  runFormatCheck,
  groupHits,
  formatLines,
  formatReport,
};

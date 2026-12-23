// issue・PR・コメントの本文チェックの呼び出し側（#428）。コメントは公開内容だけを見る。
// 判定は brain #110 の本体の写し（.github/scripts/text-check/ の Python）に任せ、
// ここでは「対象外の判定」「本体の CLI を --json で呼ぶ」「知らせる文を作る」だけをする。
// 当たった文字そのものや追加の禁止語は、知らせる文にもログにも出さない（本体も規則名だけを返す）。
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const CHECKS_DIR = path.join(__dirname, "text-check");
// このリポのフォームとテンプレートの見出しを、本体の見出しの別名として渡す設定（brain #135・#139）。
const HEADINGS_CONFIG = path.join(__dirname, "..", "text-checks.headings.json");
const CHILD_OUTPUT_MAX_BUFFER = 8 * 1024 * 1024;
// PR の画面に出る commit status の名前と、GitHub が受け付ける説明の文字数の上限。
const STATUS_CONTEXT = "text-checks / PR 本文";
const STATUS_DESCRIPTION_MAX = 140;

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
  return action !== "edited" || Boolean(changes?.body);
}

// 目印を真似た利用者のコメントを公式の結果と取り違えないよう、更新できるのは Actions のコメントだけにする。
function isOwnComment(comment) {
  return comment?.user?.login === "github-actions[bot]";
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

// 結果のコメントを新しく作るか。違反がある時は必ず作る。
// 注意だけの時は、ボットの長いコメントごとに通知が増えないよう、人のコメントだけに作る。
function isOwnReportComment(body, config, author = null) {
  if (!config || !(body || "").startsWith(`${config.marker}:`)) return false;
  // 投稿者が分からない時は自分の結果と断定せず再検査する。逆にすると、人が目印を真似た
  // コメントへ違反を書いた時に検査を素通りするため。
  return author === "github-actions[bot]";
}

function needsNewComment(result, { author = null, config = null } = {}) {
  if (!result.ok) return true;
  if (!(result.notices || []).length) return false;
  if (author && config && isBotActor(author, config)) return false;
  return true;
}

function runCli(script, args, text, extraFile) {
  const env = buildChildEnv(process.env, extraFile);
  return childProcess.spawnSync("python3", [path.join(CHECKS_DIR, script), ...args, "--json"], {
    input: text,
    encoding: "utf8",
    env,
    // GitHub の本文上限いっぱい（65,536文字）でも、行ごとの注意を JSON で受け切れるだけの容量にする。
    maxBuffer: CHILD_OUTPUT_MAX_BUFFER,
  });
}

function parseJsonOutput(result, script) {
  if (result.error) throw new Error(`${script} の起動に失敗しました: ${result.error.message}`);
  if (!result.stdout || !result.stdout.trim()) {
    throw new Error(`${script} が JSON を返しませんでした`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`${script} の出力が JSON ではありません: ${error.message}`);
  }
}

function assertNormalExit(result, script) {
  if (result.status !== 0 && result.status !== 1) {
    const status = result.status === null ? "不明" : String(result.status);
    throw new Error(`${script} が終了コード ${status} で止まりました`);
  }
}

// 公開内容チェック。空かどうかは JS 側で決める。終了コード 2 は設定や起動の失敗でも返るため、
// 成功扱いにせず fail-closed で止める。
function runPublicCheck(text, { extraFile = null } = {}) {
  if (!(text || "").trim()) return { ok: true, hits: [], notices: [] };
  const r = runCli("public_text_check.py", [], text, extraFile);
  assertNormalExit(r, "public_text_check.py");
  const data = parseJsonOutput(r, "public_text_check.py");
  return { ok: data.ok, hits: data.hits, notices: data.notices };
}

// 書き方チェック。kind は issue か pr。既定ではこのリポの見出しの設定を渡す。configFile: null で本体の既定だけで判定する。
function runFormatCheck(text, kind, { configFile = HEADINGS_CONFIG } = {}) {
  const args = ["--kind", kind, ...(configFile ? ["--config", configFile] : [])];
  const r = runCli("format_check.py", args, text || "", null);
  assertNormalExit(r, "format_check.py");
  const data = parseJsonOutput(r, "format_check.py");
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

function formatReport(kind, result, config, key = kind, { sourceUrl = null } = {}) {
  const marker = `${config.marker}:${key}`;
  const sourceLine = sourceUrl ? [`対象コメント: ${sourceUrl}`] : [];
  if (kind === "public") {
    const notices = groupHits(result.notices || []).map(
      (n) => `- ${n.rule}: ${n.count}件、${formatLines(n.lines)}（止めない。書いてよいか確かめる）`,
    );
    if (result.ok) {
      return [
        `${marker}\n公開内容チェック: OK（当たった規則はありません）`,
        ...sourceLine,
        ...(notices.length ? ["注意だけで通す形が見つかりました。", ...notices] : []),
      ].join("\n");
    }
    const rows = groupHits(result.hits).map(
      (g) => `- ${g.rule}: ${g.count}件、${formatLines(g.lines)}`,
    );
    return [
      marker,
      "公開内容チェック: 要確認",
      ...sourceLine,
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

// GitHub のイベント payload から、検査する本文と通知先を1か所で決める。
// pull_request_review_comment には comment と pull_request の両方が入り、issue_comment には comment と issue が入る。
function eventTarget(payload) {
  if (payload.comment) {
    const isReviewComment = Boolean(payload.pull_request);
    return {
      kind: "comment",
      commentKind: isReviewComment ? "pull_request_review" : "issue",
      number: isReviewComment ? payload.pull_request.number : payload.issue.number,
      body: payload.comment.body,
      author: payload.comment.user.login,
      commentId: payload.comment.id,
      commentUrl: payload.comment.html_url,
      labels: [],
      draft: false,
    };
  }
  if (payload.pull_request) {
    return {
      kind: "pull_request",
      number: payload.pull_request.number,
      body: payload.pull_request.body,
      author: payload.pull_request.user.login,
      labels: [],
      draft: payload.pull_request.draft,
      commentId: null,
      commentUrl: null,
    };
  }
  return {
    kind: "issue",
    number: payload.issue.number,
    body: payload.issue.body,
    author: payload.issue.user.login,
    labels: (payload.issue.labels || []).map((l) => l.name),
    draft: false,
    commentId: null,
    commentUrl: null,
  };
}

// 通知を書けない時（fork のレビュー系イベントでは GITHUB_TOKEN が読み取り専用）でも、
// 規則名と行番号だけを警告に残して job を赤にする。検査結果を黙って落とさないため。
async function executePlan({ execute, plan, core, report }) {
  try {
    await execute(plan);
    return true;
  } catch (error) {
    const lines = (report || "").split("\n").slice(1).join(" ");
    core.warning(`通知コメントを書けませんでした（${error?.status ?? "error"}）。${lines}`);
    return false;
  }
}

// GitHub への書き込みを決めるだけの関数。実行は workflow 側に残し、分岐をテストできるようにする。
function planUpsert(comments, marker, text, needsNew) {
  const found = findMarkedComment(comments, marker);
  if (found) {
    if (found.body === text) return { action: "none", reason: "same-body", comment: found };
    return { action: "update", commentId: found.id, body: text };
  }
  if (needsNew) return { action: "create", body: text };
  return { action: "none", reason: "not-needed" };
}

// workflow の github-script へ分岐を埋めず、通知失敗と検査失敗の両方で job を赤くする
// 条件を実行できるようにする。GitHub API だけは execute へ閉じ込め、ここは注入して試験する。
async function checkCommentTarget({
  target,
  existing,
  config,
  extraFile,
  execute,
  core,
  runPublicCheckImpl = runPublicCheck,
}) {
  if (isOwnReportComment(target.body, config, target.author)) {
    core.info("検査結果のコメントなので、再検査しません。");
    return { skipped: true, failures: [] };
  }
  const pub = runPublicCheckImpl(target.body, { extraFile });
  const pubKey = `public-comment-${target.commentId}`;
  const report = formatReport("public", pub, config, pubKey, { sourceUrl: target.commentUrl });
  const needsNew = needsNewComment(pub, { author: target.author, config });
  const written = await executePlan({
    execute,
    plan: planUpsert(existing, `${config.marker}:${pubKey}`, report, needsNew),
    core,
    report,
  });
  const failures = [];
  if (!written) failures.push("通知コメントを書けません");
  if (!pub.ok) {
    failures.push(
      `公開内容チェック: ${groupHits(pub.hits)
        .map((g) => g.rule)
        .join(", ")}`,
    );
  }
  return { skipped: false, failures, report, written, result: pub };
}

async function checkBodyTarget({
  target,
  existing,
  config,
  extraFile,
  execute,
  core,
  runPublicCheckImpl = runPublicCheck,
  runFormatCheckImpl = runFormatCheck,
}) {
  const failures = [];
  const pub = runPublicCheckImpl(target.body, { extraFile });
  const pubKey = "public-body";
  const pubReport = formatReport("public", pub, config, pubKey);
  const publicWritten = await executePlan({
    execute,
    plan: planUpsert(existing, `${config.marker}:${pubKey}`, pubReport, needsNewComment(pub)),
    core,
    report: pubReport,
  });
  if (!publicWritten) failures.push("公開内容の通知コメントを書けません");
  if (!pub.ok)
    failures.push(
      `公開内容チェック: ${groupHits(pub.hits)
        .map((g) => g.rule)
        .join(", ")}`,
    );

  let formatReportText = null;
  let formatWritten = true;
  if (!shouldSkipFormat(target, config)) {
    const fmt = runFormatCheckImpl(target.body, target.kind === "issue" ? "issue" : "pr");
    formatReportText = formatReport("format", fmt, config);
    formatWritten = await executePlan({
      execute,
      plan: planUpsert(existing, `${config.marker}:format`, formatReportText, needsNewComment(fmt)),
      core,
      report: formatReportText,
    });
    if (!formatWritten) failures.push("書き方の通知コメントを書けません");
    if (!fmt.ok) failures.push(`書き方チェック: ${fmt.problems.length}件不足`);
  } else {
    // 対象外でも upsert は通す。対象になる前の指摘コメントが残り続けるのを防ぐため
    formatReportText = `${config.marker}:format\n書き方チェック: 対象外（ボット・下書き・対象外ラベルのため検査していません）`;
    formatWritten = await executePlan({
      execute,
      plan: planUpsert(existing, `${config.marker}:format`, formatReportText, false),
      core,
      report: formatReportText,
    });
    if (!formatWritten) failures.push("対象外通知のコメントを書けません");
  }

  return {
    failures,
    publicReport: pubReport,
    formatReport: formatReportText,
    publicWritten,
    formatWritten,
    publicResult: pub,
  };
}

// 通知先のコメント一覧と書き込み口。イベントからの直接の検査と中継の検査で同じ upsert にする。
async function openCommentIo({ github, context, number }) {
  const existing = await github.paginate(github.rest.issues.listComments, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: number,
    per_page: 100,
  });
  async function execute(plan) {
    if (plan.action === "update") {
      await github.rest.issues.updateComment({
        owner: context.repo.owner,
        repo: context.repo.repo,
        comment_id: plan.commentId,
        body: plan.body,
      });
    } else if (plan.action === "create") {
      await github.rest.issues.createComment({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: number,
        body: plan.body,
      });
    }
  }
  return { existing, execute };
}

// workflow のイベント処理全体。YAML の中へ分岐を書くと文字列を見るだけの試験に留まるので、
// github/context/core だけを注入して、件名だけの編集・コメント・本文の分岐を実行で確かめる。
async function runEventChecks({
  github,
  context,
  core,
  config,
  processEnv = process.env,
  runPublicCheckImpl = runPublicCheck,
  runFormatCheckImpl = runFormatCheck,
}) {
  const extraFile = writeExtraFile(processEnv.PUBLIC_TEXT_EXTRA, processEnv.RUNNER_TEMP);
  const p = context.payload;
  const target = eventTarget(p);

  if (!hasBodyChange(p.action, p.changes)) {
    core.info("件名だけの編集なので、本文の検査はしません。");
    return { skipped: true, reason: "title-only", failures: [] };
  }

  const { existing, execute } = await openCommentIo({ github, context, number: target.number });

  if (target.kind === "comment") {
    const result = await checkCommentTarget({
      target,
      existing,
      config,
      extraFile,
      execute,
      core,
      runPublicCheckImpl,
    });
    if (!result.skipped) {
      if (result.failures.length > 0) core.setFailed(result.failures.join(" / "));
      else core.info("Comment public text check passed.");
    }
    return result;
  }

  const result = await checkBodyTarget({
    target,
    existing,
    config,
    extraFile,
    execute,
    core,
    runPublicCheckImpl,
    runFormatCheckImpl,
  });
  if (result.failures.length > 0) core.setFailed(result.failures.join(" / "));
  else core.info("All text checks passed.");
  return result;
}

const isNonEmptyString = (value) => typeof value === "string" && value.length > 0;

// workflow_run の中身は PR を出した人が影響できるので、形を確かめてから検索条件にだけ使う。
// pull_requests は fork からの PR で空になるので読まない。
function readSignal(payload) {
  const run = payload?.workflow_run;
  const head = run?.head_repository;
  const baseRepoId = payload?.repository?.id;
  const valid =
    run?.event === "pull_request" &&
    typeof run.head_sha === "string" &&
    /^[0-9a-f]{40}$/.test(run.head_sha) &&
    Number.isInteger(head?.id) &&
    Number.isInteger(baseRepoId) &&
    isNonEmptyString(head.owner?.login) &&
    isNonEmptyString(run.head_branch);
  if (!valid) return null;
  return { owner: head.owner.login, branch: run.head_branch, headRepoId: head.id, baseRepoId };
}

// 同じ commit に複数の PR がある時は、悪い方の結果を残す。後から書いた success で違反を隠さないため。
function summarizeStatus(results) {
  const state = ["error", "failure"].find((s) => results.some((r) => r.state === s)) || "success";
  const text = results
    .filter((r) => r.failures.length > 0)
    .map((r) => `${results.length > 1 ? `#${r.number} ` : ""}${r.failures.join("、")}`)
    .join(" / ");
  return { state, description: text || "本文チェックを通りました" };
}

// workflow_run の job は PR の画面に出ないので、結果は PR の head の commit status で返す。
// 本文・番号・head は payload を信用せず、すべて API の応答から取る。
async function relayWorkflowRun({
  github,
  context,
  core,
  config,
  processEnv = process.env,
  runPublicCheckImpl = runPublicCheck,
  runFormatCheckImpl = runFormatCheck,
}) {
  const failures = [];
  const fail = () => {
    if (failures.length > 0) core.setFailed(failures.join(" / "));
    return { failures };
  };
  const signal = readSignal(context.payload);
  if (!signal) {
    failures.push("workflow_run の中身が想定と違うので、検査を止めます");
    return fail();
  }

  const { owner, repo } = context.repo;
  const listOpen = (filter) =>
    github.paginate(github.rest.pulls.list, {
      owner,
      repo,
      state: "open",
      ...filter,
      per_page: 100,
    });
  // head の絞り込みは名前だけなので、リポの id とブランチ名も応答の側で突き合わせる。
  const found = (await listOpen({ head: `${signal.owner}:${signal.branch}` })).filter(
    (pull) =>
      pull.head.repo?.id === signal.headRepoId &&
      pull.head.ref === signal.branch &&
      pull.base.repo.id === signal.baseRepoId,
  );
  if (found.length === 0) {
    core.info("対象の開いている PR が無いので、何もしません（閉じたかブランチが消えています）。");
    return { failures };
  }

  const shas = [...new Set(found.map((pull) => pull.head.sha))];
  async function setStatus(sha, state, description) {
    try {
      await github.rest.repos.createCommitStatus({
        owner,
        repo,
        sha,
        state,
        context: STATUS_CONTEXT,
        description: Array.from(description).slice(0, STATUS_DESCRIPTION_MAX).join(""),
        target_url: `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`,
      });
    } catch (error) {
      failures.push(`commit status を書けません（${error?.status ?? "error"}）`);
    }
  }
  // 途中で時間切れや取り消しになっても、前の実行の success が残らないように先に上書きする。
  for (const sha of shas) await setStatus(sha, "pending", "本文を確認しています");

  let targets;
  try {
    // status は commit に付くので、別のブランチから同じ commit を head にする PR も一緒に判定する。
    const numbers = new Set(found.map((pull) => pull.number));
    const sharing = (await listOpen({})).filter(
      (pull) =>
        !numbers.has(pull.number) &&
        pull.base.repo.id === signal.baseRepoId &&
        shas.includes(pull.head.sha),
    );
    targets = [...found, ...sharing];
  } catch (error) {
    failures.push(`PR の一覧を取得できません（${error?.status ?? "error"}）`);
    for (const sha of shas) await setStatus(sha, "error", "本文チェックを実行できませんでした");
    return fail();
  }

  const results = [];
  for (const pull of targets) {
    const base = { number: pull.number, sha: pull.head.sha };
    try {
      const extraFile = writeExtraFile(processEnv.PUBLIC_TEXT_EXTRA, processEnv.RUNNER_TEMP);
      const { existing, execute } = await openCommentIo({ github, context, number: pull.number });
      const checked = await checkBodyTarget({
        target: eventTarget({ pull_request: pull }),
        existing,
        config,
        extraFile,
        execute,
        core,
        runPublicCheckImpl,
        runFormatCheckImpl,
      });
      const state = checked.failures.length > 0 ? "failure" : "success";
      results.push({ ...base, state, failures: checked.failures });
    } catch (error) {
      // 例外の文は入力の一部を含みうるので、ログには種類だけを残す。
      core.warning(
        `#${pull.number} の検査を完了できませんでした（${error?.status ?? error?.name ?? "error"}）`,
      );
      results.push({ ...base, state: "error", failures: ["本文チェックを実行できませんでした"] });
    }
  }

  for (const sha of shas) {
    const { state, description } = summarizeStatus(results.filter((r) => r.sha === sha));
    await setStatus(sha, state, description);
  }
  for (const r of results) {
    if (r.failures.length > 0) failures.push(`#${r.number} ${r.failures.join("、")}`);
  }
  if (failures.length === 0) core.info("All text checks passed.");
  return fail();
}

module.exports = {
  STATUS_CONTEXT,
  relayWorkflowRun,
  isOwnReportComment,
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
  runCli,
  runPublicCheck,
  runFormatCheck,
  groupHits,
  formatLines,
  formatReport,
  eventTarget,
  planUpsert,
  executePlan,
  checkCommentTarget,
  checkBodyTarget,
  runEventChecks,
};

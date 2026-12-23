// text-checks のテスト（#428）。判定の本体は brain #110 の写し（Python）で、ここでは
// ①写しが元のコミットから一字もずれていないこと、②写しが本体と同じ結果を返すこと（本体の examples）、
// ③呼び出し側（text-checks-caller.cjs）が規則名だけを返し、当たった文字や追加の語を出さないことを確かめる。
// 秘密の形の例は、検査ツールに本物と間違われないよう文字をつないで作る（どれも作り物）。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

const require = createRequire(import.meta.url);
const childProcess = require("node:child_process");
const caller = require("./text-checks-caller.cjs");
const config = require("../text-checks.config.json");
const source = require("../text-checks.source.json");

const ROOT = path.resolve(import.meta.dirname, "../..");
const EXAMPLES = path.join(caller.CHECKS_DIR, "example");
const example = (name) => readFileSync(path.join(EXAMPLES, name), "utf8");
const join = (...parts) => parts.join("");

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

test("写しのずれ検査: 元のリポと固定したコミットが書いてある", () => {
  assert.equal(source.status, "vendored");
  assert.equal(source.repo, "kouiso/brain");
  assert.equal(source.issue, 110);
  assert.match(source.commit, /^[0-9a-f]{40}$/);
});

for (const f of source.files) {
  test(`写しのずれ検査: ${f.path} が写したときの中身と一致する`, () => {
    const actual = createHash("sha256")
      .update(readFileSync(path.join(ROOT, f.path)))
      .digest("hex");
    assert.equal(actual, f.sha256);
  });
}

test("写しのずれ検査: 写しの置き場所には、記録にないファイルが無い", () => {
  const listed = source.files.map((f) => f.path).sort();
  const present = listFiles(caller.CHECKS_DIR)
    .map((p) => path.relative(ROOT, p).split(path.sep).join("/"))
    .filter((p) => !p.includes("__pycache__"))
    .sort();
  assert.deepEqual(present, listed);
});

const CORE = { configFile: null };

test("本体の examples: issue_ok は緑、issue_ng は本体と同じ3件で赤", () => {
  assert.deepEqual(caller.runFormatCheck(example("issue_ok.md"), "issue", CORE), {
    ok: true,
    problems: [],
  });
  assert.deepEqual(caller.runFormatCheck(example("issue_ng.md"), "issue", CORE), {
    ok: false,
    problems: [
      "「今どこまで」が未記入です",
      "「次にやること」が未記入です",
      "見出し「誰の判断待ち」がありません",
    ],
  });
});

test("本体の examples: pr_ok は緑、pr_ng は本体と同じ2件で赤", () => {
  assert.deepEqual(caller.runFormatCheck(example("pr_ok.md"), "pr", CORE), {
    ok: true,
    problems: [],
  });
  assert.deepEqual(caller.runFormatCheck(example("pr_ng.md"), "pr", CORE), {
    ok: false,
    problems: [
      "見出し「変更内容」がありません",
      "「関連Issue」に #番号 か issue の URL がありません",
    ],
  });
});

test("本体の examples: public_ok は緑（コミット番号は注意だけで止めない）", () => {
  const r = caller.runPublicCheck(example("public_ok.md"));
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits, []);
});

test("本体の examples: 直すと赤から緑に変わる", () => {
  const fixed = example("issue_ng.md")
    .replace("### 今どこまで\n-", "### 今どこまで\n- 作った")
    .replace("<!-- ここに書く -->", "- 呼ぶ側を作る\n\n## 誰の判断待ち\n- 副長");
  assert.equal(caller.runFormatCheck(fixed, "issue", CORE).ok, true);
});

test("designdiff の issue フォームの見出しは、5項目そろった時だけ緑", () => {
  // バグ修正・新規開発フォームの見出し: (Why?)… → 背景、(Complete!)… → 完了条件
  const twoOnly =
    "### (Why?)なぜ、このタスクをやるのか？\n分かりやすくする。\n\n### (Complete!) 完成の定義(箇条書き)\n- 画面が直る\n";
  const missing = caller.runFormatCheck(twoOnly, "issue");
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.includes("見出し「今どこまで」がありません"));
  const required =
    "### 今どこまで\n調査済み。\n\n### 次にやること\n直す。\n\n### 誰の判断待ち\n判断待ちはありません。\n";
  assert.deepEqual(caller.runFormatCheck(twoOnly + required, "issue"), { ok: true, problems: [] });
  // SBI フォームの見出し: タスク概要 → 背景、受け入れ基準 → 完了条件
  const sbi =
    "### 親PBI\n#1\n\n### タスク概要\n呼び出しを足す。\n\n### 受け入れ基準\n- テストが通る\n" +
    required;
  assert.deepEqual(caller.runFormatCheck(sbi, "issue"), { ok: true, problems: [] });
});

test("閉じていないコメント記号は本文として残し後続の見出しを欠落扱いしない", () => {
  const body = "## 概要\n例: <!--\n\n## 変更内容\nB\n\n## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(body, "pr"), { ok: true, problems: [] });
});

test("書き方チェック: details open と画像は見える本文として数える", () => {
  const details =
    "## 概要\n書いた\n## 変更内容\n<details open>読み込み失敗時の再試行を追加</details>\n\n## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(details, "pr"), { ok: true, problems: [] });
  const image =
    '## 概要\n書いた\n## 変更内容\n<img width="640" alt="修正後" src="https://github.com/user-attachments/assets/x" />\n## 関連Issue\nRefs #428\n';
  assert.deepEqual(caller.runFormatCheck(image, "pr"), { ok: true, problems: [] });
});

test("書き方チェック: 引用符なしの href を拾い、別属性の中の href= は拾わない", () => {
  const unquoted =
    "## 概要\n書いた\n## 変更内容\n直した\n## 関連Issue\n<a href=https://github.com/kouiso/designdiff/issues/428>関連チケット</a>\n";
  assert.deepEqual(caller.runFormatCheck(unquoted, "pr"), { ok: true, problems: [] });
  const fake =
    '## 概要\n書いた\n## 変更内容\n直した\n## 関連Issue\n<a title="href=https://github.com/kouiso/designdiff/issues/428">関連チケット</a>\n';
  assert.ok(
    caller
      .runFormatCheck(fake, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );
});

test("書き方チェック: 箇条書きの兄弟項目は前の必須欄を埋めない", () => {
  const body = "## 関連Issue\nRefs #428\n- ## 概要\n- ### 変更内容\n  読み込みを修正した。\n";
  assert.ok(caller.runFormatCheck(body, "pr").problems.includes("「概要」が未記入です"));
});

test("書き方チェック: リスト境界で終わる HTML ブロックの後の details コード例は実タグにしない", () => {
  const body =
    "## 概要\n書いた\n## 変更内容\n- 例\n  <div>\n- ```\n  <details>\n  ```\n## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(body, "pr"), { ok: true, problems: [] });
});

test("全角スペースだけの行はインラインコードの空行にしない", () => {
  const body = "## 概要\n`だけ\n　\n<!--\n## 変更内容\nB\n## 関連Issue\nRefs #428\n`\n";
  assert.deepEqual(caller.runFormatCheck(body, "pr"), { ok: true, problems: [] });
});

test("関連Issueの参照判定は HTMLコメントの中の番号を数えない", () => {
  const hidden = "## 関連Issue\n\nあとで書く\n<!-- Refs #110 -->\n\n## 概要\nx\n\n## 変更内容\ny";
  const hiddenResult = caller.runFormatCheck(hidden, "pr");
  assert.equal(hiddenResult.ok, false);
  assert.ok(hiddenResult.problems.includes("「関連Issue」に #番号 か issue の URL がありません"));
  assert.ok(!hiddenResult.problems.includes("「関連Issue」が未記入です"));
  const visible = "## 関連Issue\n\nRefs #110\n\n## 概要\nx\n\n## 変更内容\ny";
  assert.equal(caller.runFormatCheck(visible, "pr").ok, true);
});

test("文末の句点が付いたメールアドレスと全角円の金額を検出する", () => {
  const email = caller.runPublicCheck("連絡先は someone@example.com。");
  assert.equal(email.ok, false);
  assert.ok(email.hits.some((h) => h.rule === "メールアドレス"));
  const money = caller.runPublicCheck("見積もりは￥120,000です");
  assert.equal(money.ok, false);
  assert.ok(money.hits.some((h) => h.rule === "金額"));
});

test("Markdown のコード内のコメント開始記号は後続の見出しを消さない", () => {
  for (const exampleLine of ["開始記号 `<!--` の説明", "例: \\<!--", "```md\n<!-- 例 -->\n```"]) {
    const pr = `## 関連 Issue\n\nRefs #428\n\n## 概要・背景・妥協点\n\n${exampleLine}\n\n## やったこと\n\n- 直した\n`;
    assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
  }
});

test("偶数個のバックスラッシュの後のコメント記号は後続の見出しを消さない", () => {
  const pr =
    "## 関連 Issue\n\nRefs #428\n\n## 概要・背景・妥協点\n\n例: \\\\<!--\n\n## やったこと\n\n- 直した\n-->\n";
  assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
});

test("番号付きの「変更」見出しは完全一致の別名として通す", () => {
  for (const heading of ["## ② 変更", "## 1)変更", "## 1、変更", "## 1 変更"]) {
    const pr = `## 対象 issue\n\nCloses #428\n\n## 背景\n\n直した。\n\n${heading}\n\n- 直した\n`;
    assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
  }
});

test("数字入りの必須見出しは数字が違う物で埋まらない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2 系の動作確認", "3 系の動作確認"],
      },
    }),
  );
  const onlyTwo = "## 2 系の動作確認\n書いた\n";
  assert.ok(
    caller
      .runFormatCheck(onlyTwo, "issue", { configFile })
      .problems.includes("見出し「3 系の動作確認」がありません"),
  );
  const both = `${onlyTwo}## 3 系の動作確認\n書いた\n`;
  assert.deepEqual(caller.runFormatCheck(both, "issue", { configFile }), {
    ok: true,
    problems: [],
  });
});

test("順番の番号では数字入り完全一致の別名を埋めない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      pr: { aliases: { 変更内容: [{ text: "2 系の動作確認", match: "exact" }] } },
    }),
  );
  const body = "## 概要\n書いた\n\n## 1、2 系の動作確認\n直した\n\n## 関連Issue\nRefs #428\n";
  assert.ok(
    caller
      .runFormatCheck(body, "pr", { configFile })
      .problems.includes("見出し「変更内容」がありません"),
  );
});

test("数字入りの必須見出しは別の数字や順番の番号で埋まらない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2 系の動作確認"],
      },
    }),
  );
  for (const body of ["## 12 系の動作確認\n書いた\n", "## 1、2 系の動作確認\n書いた\n"]) {
    assert.ok(
      caller
        .runFormatCheck(body, "issue", { configFile })
        .problems.includes("見出し「2 系の動作確認」がありません"),
    );
  }
  assert.deepEqual(
    caller.runFormatCheck("## 2 系の動作確認（実機）\n書いた\n", "issue", { configFile }),
    { ok: true, problems: [] },
  );
});

test("数字入りの必須見出しは数字以外の飾りを許す", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2 系の動作確認"],
      },
    }),
  );
  for (const body of ["## 🔍 2 系の動作確認\n書いた\n", "## （2 系の動作確認）\n書いた\n"]) {
    assert.deepEqual(caller.runFormatCheck(body, "issue", { configFile }), {
      ok: true,
      problems: [],
    });
  }
});

test("数字入りの必須見出しは飾りの後の別数字や連番で埋まらない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2 系の動作確認"],
      },
    }),
  );
  for (const body of [
    "## 🔍 12 系の動作確認\n書いた\n",
    "## （12 系の動作確認）\n書いた\n",
    "## 🔍 1、2 系の動作確認\n書いた\n",
  ]) {
    assert.ok(
      caller
        .runFormatCheck(body, "issue", { configFile })
        .problems.includes("見出し「2 系の動作確認」がありません"),
    );
  }
});

test("数字入りの必須見出しは全角数字を半角と同じに見る", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2 系の動作確認"],
      },
    }),
  );
  assert.deepEqual(caller.runFormatCheck("## ２ 系の動作確認\n書いた\n", "issue", { configFile }), {
    ok: true,
    problems: [],
  });
  for (const body of ["## １２ 系の動作確認\n書いた\n", "## １、２ 系の動作確認\n書いた\n"]) {
    assert.ok(
      caller
        .runFormatCheck(body, "issue", { configFile })
        .problems.includes("見出し「2 系の動作確認」がありません"),
    );
  }
});

test("区切りの無い数字入り必須見出しは別の数字で埋まらない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      issue: {
        optional: ["背景", "今どこまで", "次にやること", "誰の判断待ち", "完了条件"],
        extra_sections: ["2系の動作確認"],
      },
    }),
  );
  assert.ok(
    caller
      .runFormatCheck("## １２系の動作確認\n書いた\n", "issue", { configFile })
      .problems.includes("見出し「2系の動作確認」がありません"),
  );
  assert.deepEqual(caller.runFormatCheck("## ２系の動作確認\n書いた\n", "issue", { configFile }), {
    ok: true,
    problems: [],
  });
});

test("数字始まりの完全一致は桁区切りを順番の番号にしない", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-headings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "headings.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      pr: { aliases: { 変更内容: [{ text: "234 件の確認", match: "exact" }] } },
    }),
  );
  for (const body of [
    "## 概要\n書いた\n\n## 1,234 件の確認\n直した\n\n## 関連Issue\nRefs #428\n",
    "## 概要\n書いた\n\n## 1、234 件の確認\n直した\n\n## 関連Issue\nRefs #428\n",
  ]) {
    assert.ok(
      caller
        .runFormatCheck(body, "pr", { configFile })
        .problems.includes("見出し「変更内容」がありません"),
    );
  }
  const body = "## 概要\n書いた\n\n## 234 件の確認\n直した\n\n## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(body, "pr", { configFile }), { ok: true, problems: [] });
});

test("字下げしたコード例の後の見出しを見失わない", () => {
  const pr = "## 対象 issue\n\nCloses #428\n\n## 背景\n\n    <!--\n\n## やったこと\n\n- 直した\n";
  assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
});

test("空白だけの行でもバッククォートの対を切る", () => {
  const pr =
    "## 関連 Issue\n\nRefs #428\n\n## 概要・背景・妥協点\n\n`だけ\n   \n<!--\n## やったこと\n- 直した\n-->\n`\n";
  const r = caller.runFormatCheck(pr, "pr");
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes("見出し「変更内容」がありません"));
});

test("別名の親見出しの下の関連Issue小見出しにある参照を読む", () => {
  const body =
    "## 概要\n書いた\n## 変更内容\n直した\n## 3, Issue リンク\n説明\n### 関連Issue（実装）\nRefs #428\n\n## スクリーンショット\nなし\n";
  assert.deepEqual(caller.runFormatCheck(body, "pr"), { ok: true, problems: [] });
  const unrelated =
    "## 概要\n書いた\n## 変更内容\n直した\n## 3, Issue リンク\n説明\n### メモ\nRefs #428\n";
  assert.ok(
    caller
      .runFormatCheck(unrelated, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );
});

test("正式な関連Issue見出しは補足の子見出しより先に使う", () => {
  const pr =
    "## 関連 Issue\n\nRefs #428\n\n### 関連 Issue の補足\n\n補足だけ\n\n## 概要・背景・妥協点\n\n書いた\n\n## やったこと\n\n- 直した\n";
  assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
});

test("空行をまたぐバッククォートで実コメントを隠せない", () => {
  const pr =
    "## 関連 Issue\n\nRefs #428\n\n## 概要・背景・妥協点\n\n`だけ\n\n<!--\n## やったこと\n- 直した\n-->\n`\n";
  const r = caller.runFormatCheck(pr, "pr");
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes("見出し「変更内容」がありません"));
});

test("組織の既定 PR テンプレート（関連 Issue / 概要・背景・妥協点 / やったこと）が通る", () => {
  const pr =
    "## 関連 Issue\n\n- Closes #428\n\n## 概要・背景・妥協点\n\ntext-checks を移植した。\n\n## やったこと\n\n- workflow と写しを足した\n\n## やっていないこと\n\n- なし\n";
  assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
});

test("関連 Issue が「Closes #」のまま（番号なし）なら赤", () => {
  const pr =
    "## 関連 Issue\n\n- Closes #\n- Refs:\n\n## 概要・背景・妥協点\n\nx\n\n## やったこと\n\n- y\n";
  const r = caller.runFormatCheck(pr, "pr");
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes("「関連Issue」に #番号 か issue の URL がありません"));
});

test("このリポの実際の PR の見出し（対象 issue / 背景 / 変更）が通る", () => {
  const pr = "## 対象 issue\n\nCloses #441\n\n## 背景\n\n直した。\n\n## 変更\n\n- 呼び出し側\n";
  assert.deepEqual(caller.runFormatCheck(pr, "pr"), { ok: true, problems: [] });
});

test("CodeRabbit の Summary は概要とはみなさない", () => {
  const pr =
    "## Summary by CodeRabbit\n\n自動生成の要約。\n\n## 変更\n\n- x\n\n## 関連 Issue\n\nCloses #1\n";
  const r = caller.runFormatCheck(pr, "pr");
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes("見出し「概要」がありません"));
});

test("mcp-feedback ラベルの issue は書き方チェックの対象外", () => {
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "someone", labels: ["mcp-feedback"] }, config),
    true,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "someone", labels: ["devin"] }, config),
    false,
  );
});

const FAKE = {
  "秘密の値(よくある鍵の形)": join("これを使う: ", "gh", "p_", "EXAMPLEONLY0000"),
  "DBの名前・接続先": join("接続先は ", "postgres", "://example/test"),
  メールアドレス: join("連絡先は someone", "@", "example.com"),
  金額: join("見積もりは 120,000", "円"),
};

for (const [rule, text] of Object.entries(FAKE)) {
  test(`公開内容チェック: 作り物の例で赤になる: ${rule}`, () => {
    const r = caller.runPublicCheck(`ふつうの1行目\n${text}`);
    assert.equal(r.ok, false);
    // 本体の規則は増えることがあるので、期待の規則が当たることだけ見る（brain #281 で鍵の頭の別規則が追加済み）
    assert.ok(r.hits.some((h) => h.rule === rule && h.line === 2 && h.count === 1));
  });
}

test("公開内容チェック: 知らせる文には規則の名前と行だけを書き、当たった文字は書かない", () => {
  const text = FAKE.メールアドレス;
  const report = caller.formatReport("public", caller.runPublicCheck(text), config);
  assert.ok(report.startsWith(`${config.marker}:public\n`));
  assert.match(report, /- メールアドレス: 1件、1行目/);
  assert.ok(!report.includes("example.com"));
});

test("公開内容チェック: 鍵の行と値の行に分かれた secret も規則名と行番号だけで止める", () => {
  const text = join("api_key:", "\n", "abcdef0123456789");
  const r = caller.runPublicCheck(text);
  assert.equal(r.ok, false);
  assert.deepEqual(r.hits, [
    { rule: "秘密の値(秘密の言葉のすぐ後ろの長い並び)", line: 1, count: 1 },
  ]);
  const report = caller.formatReport("public", r, config);
  assert.match(report, /秘密の値\(秘密の言葉のすぐ後ろの長い並び\)/);
  assert.doesNotMatch(report, /abcdef0123456789/);
});

test("公開内容チェック: コロンを含む複数行 secret は YAML の次項目と取り違えず止める", () => {
  const secret = caller.runPublicCheck(join("api_key:", "\n", "abcdef0123456789:abcdef"));
  assert.deepEqual(secret.hits, [
    { rule: "秘密の値(秘密の言葉のすぐ後ろの長い並び)", line: 1, count: 1 },
  ]);
  const yamlKey = caller.runPublicCheck(join("api_key:", "\n", "artifact_v2_digest: sample"));
  assert.deepEqual(yamlKey.hits, []);
});

test("公開内容チェック: 引用符付き YAML の項目名は秘密値と取り違えず、引用符付き秘密値は止める", () => {
  const yamlKey = caller.runPublicCheck(join("key:", "\n", '"python3.12:linux-x86_64": enabled'));
  assert.deepEqual(yamlKey.hits, []);
  const secret = caller.runPublicCheck(join("key:", "\n", '"abcdef0123456789:abcdef"'));
  assert.deepEqual(secret.hits, [
    { rule: "秘密の値(秘密の言葉のすぐ後ろの長い並び)", line: 1, count: 1 },
  ]);
});

test("公開内容チェック: 本文が空なら OK（本体の終了コード 2）", () => {
  assert.equal(caller.runPublicCheck("").ok, true);
  assert.equal(caller.runPublicCheck("  \n").ok, true);
});

test("追加の禁止語: 未設定なら一時ファイルを作らず、一般の規則だけで判定する", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(caller.writeExtraFile(undefined, dir), null);
  assert.equal(caller.writeExtraFile("  \n", dir), null);
  assert.equal(caller.runPublicCheck("サンプル商事さんの件", { extraFile: null }).ok, true);
});

test("追加の禁止語: 語が当たると赤、知らせる文に語は出ない（規則名は番号だけ）", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "text-checks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = caller.writeExtraFile("# 注釈\nサンプル商事", dir);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const r = caller.runPublicCheck("サンプル商事さんの件", { extraFile: file });
  assert.deepEqual(r.hits, [{ rule: "追加の禁止語 1 番目", line: 1, count: 1 }]);
  const report = caller.formatReport("public", r, config, "public-body");
  assert.ok(report.startsWith(`${config.marker}:public-body\n`));
  assert.ok(!report.includes("サンプル商事"));
});

test("edited で本文の変更が無ければ飛ばし、作成・再オープンと本文編集は検査する", () => {
  assert.equal(caller.hasBodyChange("opened", undefined), true);
  assert.equal(caller.hasBodyChange("reopened", undefined), true);
  assert.equal(caller.hasBodyChange("edited", { body: { from: "old" } }), true);
  assert.equal(caller.hasBodyChange("edited", { title: { from: "old" } }), false);
  assert.equal(caller.hasBodyChange("edited", undefined), false);
});

test("ラベルの付け外し・下書き化・下書き解除は本文の変更が無くても検査する", () => {
  for (const action of ["labeled", "unlabeled", "converted_to_draft", "ready_for_review"]) {
    assert.equal(caller.hasBodyChange(action, undefined), true, action);
  }
});

// workflow の YAML はテストから呼べないので、起動条件と concurrency の要点だけ文面で守る
const WORKFLOW = readFileSync(path.join(ROOT, ".github/workflows/text-checks.yml"), "utf8");

test("workflow の権限は issue コメントの upsert に必要な最小限にする", () => {
  const permissionKeys = [...WORKFLOW.matchAll(/^ *permissions:\s*$/gm)];
  assert.equal(
    permissionKeys.length,
    1,
    "job 単位の permissions を足しても検知できるよう個数を固定する",
  );
  const permissions = WORKFLOW.match(/^permissions:\n((?: {2}[^\n]+\n)+)/m);
  assert.ok(permissions, "permissions ブロックがある");
  assert.match(permissions[1], /contents: read/);
  assert.match(permissions[1], /issues: write/);
  assert.match(permissions[1], /pull-requests: write/);
  assert.doesNotMatch(permissions[1], /pull-requests: admin/);
});

test("workflow は既定ブランチの検査ファイルだけを資格情報なしで取り出す", () => {
  assert.match(WORKFLOW, /actions\/checkout@[0-9a-f]{40} # v/);
  assert.ok(WORKFLOW.includes("ref: $" + "{{ github.event.repository.default_branch }"));
  assert.ok(WORKFLOW.includes("persist-credentials: false"));
  assert.ok(!WORKFLOW.includes("github.event.pull_request.head.sha"));
  assert.ok(!WORKFLOW.includes("github.event.pull_request.head.ref"));
});

test("workflow の起動条件: issue のラベルの付け外しと PR の下書き化・下書き解除で動く", () => {
  assert.match(WORKFLOW, /issues:\n\s+types: \[[^\]]*\blabeled\b[^\]]*\bunlabeled\b[^\]]*\]/);
  assert.match(
    readWorkflow("text-checks-pr-signal.yml"),
    /pull_request:\n\s+types: \[[^\]]*\bconverted_to_draft\b[^\]]*\]/,
  );
});

test("workflow の concurrency: 件名だけの編集は本文の検査と別の group に分ける", () => {
  assert.match(WORKFLOW, /group: text-checks-.*'title' \|\| 'body'/);
  assert.match(WORKFLOW, /!github\.event\.changes\.body/);
});

test("コメントを新しく作る条件: 指摘と注意は作り、緑だけなら作らない（赤は ok だけで決まる）", () => {
  assert.equal(caller.needsNewComment({ ok: false, hits: [], notices: [] }), true);
  assert.equal(
    caller.needsNewComment({ ok: true, hits: [], notices: [{ rule: "r", line: 1 }] }),
    true,
  );
  assert.equal(caller.needsNewComment({ ok: true, hits: [], notices: [] }), false);
  assert.equal(caller.needsNewComment({ ok: true, problems: [] }), false);
});

test("子プロセスの環境変数: 追加の禁止語の生の値と設定の上書きを消し、ファイルのパスだけ渡す", () => {
  const env = caller.buildChildEnv(
    {
      PATH: "/bin",
      PUBLIC_TEXT_EXTRA: "生の禁止語",
      PUBLIC_TEXT_EXTRA_FILE: "/old",
      TEXT_CHECKS_CONFIG: "/evil.json",
    },
    "/tmp/extra.txt",
  );
  assert.equal(env.PATH, "/bin");
  assert.equal(env.PUBLIC_TEXT_EXTRA, undefined);
  assert.equal(env.TEXT_CHECKS_CONFIG, undefined);
  assert.equal(env.PUBLIC_TEXT_EXTRA_FILE, "/tmp/extra.txt");
  assert.equal(
    caller.buildChildEnv({ PUBLIC_TEXT_EXTRA_FILE: "/old" }, null).PUBLIC_TEXT_EXTRA_FILE,
    undefined,
  );
});

test("目印を真似した利用者のコメントは更新対象にしない", () => {
  const marker = `${config.marker}:public-body`;
  const userCopy = { id: 1, user: { login: "someone" }, body: `${marker}\n利用者が写した文` };
  const own = { id: 2, user: { login: "github-actions[bot]" }, body: `${marker}\n公式の文` };
  assert.equal(caller.findMarkedComment([userCopy], marker), undefined);
  assert.equal(caller.findMarkedComment([userCopy, own], marker), own);
});

test("注意だけで通す形は結果の文に規則名と行番号だけで出る", () => {
  const r = caller.runPublicCheck("作業場は /Users/example/work にある");
  assert.equal(r.ok, true);
  assert.ok(r.notices.some((n) => n.rule === "注意: パス" && n.line === 1 && n.count === 1));
  const report = caller.formatReport("public", r, config, "public-body");
  assert.match(report, /- 注意: パス: 1件、1行目/);
  assert.ok(!report.includes("/Users/example/work"));
});

test("sha256 の公開証跡は止めず、注意だけで人の判断へ残す", () => {
  const r = caller.runPublicCheck(`sha256: ${"a".repeat(64)}`);
  assert.equal(r.ok, true);
  assert.deepEqual(r.hits, []);
  assert.ok(r.notices.some((n) => n.rule === "注意: 64字以上の16進" && n.line === 1));
});

test("注意は規則ごとにまとめ、行番号は20件までに制限する", () => {
  const notices = Array.from({ length: 25 }, (_, i) => ({
    rule: "注意: パス",
    line: i + 1,
    count: 1,
  }));
  const report = caller.formatReport(
    "public",
    { ok: true, hits: [], notices },
    config,
    "public-body",
  );
  assert.match(
    report,
    /注意: パス: 25件、1・2・3・4・5・6・7・8・9・10・11・12・13・14・15・16・17・18・19・20行目（ほか5行）/,
  );
  assert.ok(!report.includes("21行目"));
});

test("子プロセスの出力容量は本文上限いっぱいの注意を受けられるサイズ", () => {
  assert.equal(caller.CHILD_OUTPUT_MAX_BUFFER, 8 * 1024 * 1024);
  const text = "~/\n".repeat(21000);
  const r = caller.runPublicCheck(text);
  assert.equal(r.ok, true);
  assert.equal(r.notices.filter((n) => n.rule === "注意: パス").length, 21000);
});

test("workflow はコメント作成・編集でも公開内容チェックを動かし、通知はコメントIDごとに分ける", () => {
  assert.match(WORKFLOW, /issue_comment:\n\s+types: \[created, edited\]/);
  assert.match(WORKFLOW, /pull_request_review_comment:\n\s+types: \[created, edited\]/);
  assert.match(WORKFLOW, /checks\.runEventChecks/);
  assert.equal(
    caller
      .formatReport("public", { ok: true, hits: [], notices: [] }, config, "public-comment-10")
      .split("\n")[0],
    `${config.marker}:public-comment-10`,
  );
});

test("対象外: ボット・下書き PR・アラート系ラベルは書き方チェックを飛ばす", () => {
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "github-actions[bot]" }, config),
    true,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "kouiso-devin-automation[bot]" }, config),
    true,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "pull_request", author: "someone", draft: true }, config),
    true,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "someone", labels: ["ci-failure"] }, config),
    true,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "issue", author: "someone", labels: ["bug"] }, config),
    false,
  );
  assert.equal(
    caller.shouldSkipFormat({ kind: "pull_request", author: "someone", draft: false }, config),
    false,
  );
});

test("書き方の結果の文は目印で始まり、足りないものを本体の文のまま並べる", () => {
  const r = caller.runFormatCheck(example("pr_ng.md"), "pr");
  const report = caller.formatReport("format", r, config);
  assert.equal(report.split("\n")[0], `${config.marker}:format`);
  assert.match(report, /- 見出し「変更内容」がありません/);
  assert.equal(
    caller.formatReport("format", { ok: true, problems: [] }, config),
    `${config.marker}:format\n書き方チェック: OK`,
  );
});

function withSpawnResult(result, fn) {
  const original = childProcess.spawnSync;
  childProcess.spawnSync = () => result;
  try {
    fn();
  } finally {
    childProcess.spawnSync = original;
  }
}

test("公開内容チェックは空なら子プロセスを呼ばず、終了コード2を成功扱いしない", () => {
  const original = childProcess.spawnSync;
  childProcess.spawnSync = () => {
    throw new Error("空なら呼ばない");
  };
  try {
    assert.equal(caller.runPublicCheck("").ok, true);
    assert.equal(caller.runPublicCheck("  \n").ok, true);
  } finally {
    childProcess.spawnSync = original;
  }
  withSpawnResult({ status: 2, stdout: '{"ok":false,"hits":[],"notices":[]}', error: null }, () => {
    assert.throws(() => caller.runPublicCheck("x"), /終了コード 2/);
  });
  withSpawnResult({ status: null, stdout: "", error: new Error("missing") }, () => {
    assert.throws(() => caller.runPublicCheck("x"), /起動に失敗|終了コード/);
  });
});

test("書き方チェックは壊れた設定・JSONでない出力で fail-closed", () => {
  assert.throws(
    () => caller.runFormatCheck("## 概要\nx", "pr", { configFile: "/definitely/missing.json" }),
    /終了コード 2/,
  );
  withSpawnResult({ status: 0, stdout: "not-json", error: null }, () => {
    assert.throws(() => caller.runFormatCheck("x", "pr"), /JSON ではありません/);
  });
  withSpawnResult({ status: 0, stdout: "", error: null }, () => {
    assert.throws(() => caller.runPublicCheck("x"), /JSON を返しませんでした/);
  });
});

test("アンダースコアの直後にある鍵も公開内容チェックで赤", () => {
  const r = caller.runPublicCheck(join("TOKEN_", "gh", "p_", "EXAMPLEONLY0000"));
  assert.equal(r.ok, false);
  assert.ok(r.hits.some((h) => h.rule === "秘密の値(よくある鍵の形)"));
});

test("別名「変更」は完全一致なので「変更しなかったこと」を変更内容に数えない", () => {
  const pr =
    "## 対象 issue\n\nCloses #441\n\n## 背景\n\n直した。\n\n## 変更しなかったこと\n\n- 触らなかった部分だけ書く\n";
  const r = caller.runFormatCheck(pr, "pr");
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes("見出し「変更内容」がありません"));
  assert.deepEqual(caller.runFormatCheck(pr.replace("変更しなかったこと", "変更"), "pr"), {
    ok: true,
    problems: [],
  });
});

test("eventTarget は issue コメントと PR レビューコメントを振り分ける", () => {
  const issueComment = caller.eventTarget({
    comment: {
      id: 10,
      body: "c",
      html_url: "https://example.test/c10",
      user: { login: "someone" },
    },
    issue: { number: 44, body: "i", user: { login: "owner" }, labels: [] },
  });
  assert.equal(issueComment.kind, "comment");
  assert.equal(issueComment.commentKind, "issue");
  assert.equal(issueComment.number, 44);
  const reviewComment = caller.eventTarget({
    comment: {
      id: 11,
      body: "rc",
      html_url: "https://example.test/rc11",
      user: { login: "someone" },
    },
    pull_request: { number: 45, body: "pr", user: { login: "owner" }, draft: false },
  });
  assert.equal(reviewComment.kind, "comment");
  assert.equal(reviewComment.commentKind, "pull_request_review");
  assert.equal(reviewComment.number, 45);
  assert.equal(reviewComment.commentId, 11);
});

test("executePlan は通知の書き込み失敗を警告に残し false を返す", async () => {
  const warnings = [];
  const core = { warning: (message) => warnings.push(message) };
  const execute = async () => {
    throw Object.assign(new Error("forbidden"), { status: 403 });
  };
  const ok = await caller.executePlan({
    execute,
    plan: { action: "create", body: "x" },
    core,
    report: "<!-- text-checks:428 -->:k\n公開内容チェック: 要確認\n- メールアドレス: 1件、2行目",
  });
  assert.equal(ok, false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /通知コメントを書けませんでした（403）/);
  assert.match(warnings[0], /メールアドレス/);
  const written = [];
  const writtenOk = await caller.executePlan({
    execute: async (plan) => written.push(plan),
    plan: { action: "create", body: "x" },
    core,
    report: "x",
  });
  assert.equal(writtenOk, true);
  assert.equal(written.length, 1);
});

test("planUpsert は作る・更新する・変えない・要らないを返す", () => {
  const marker = `${config.marker}:k`;
  assert.equal(caller.planUpsert([], marker, "new", true).action, "create");
  assert.equal(caller.planUpsert([], marker, "new", false).action, "none");
  const own = { id: 9, user: { login: "github-actions[bot]" }, body: `${marker}\nold` };
  assert.deepEqual(caller.planUpsert([own], marker, "new", false), {
    action: "update",
    commentId: 9,
    body: "new",
  });
  assert.equal(caller.planUpsert([own], marker, own.body, false).reason, "same-body");
});

test("注意だけのボットのコメントでは新しい通知を作らず、違反では作る", () => {
  const noticeOnly = { ok: true, hits: [], notices: [{ rule: "r", line: 1, count: 1 }] };
  assert.equal(caller.needsNewComment(noticeOnly, { author: "coderabbitai[bot]", config }), false);
  assert.equal(caller.needsNewComment(noticeOnly, { author: "someone", config }), true);
  assert.equal(
    caller.needsNewComment(
      { ok: false, hits: [], notices: [] },
      { author: "coderabbitai[bot]", config },
    ),
    true,
  );
});

test("コメントの通知には対象コメントへのリンクを書く", () => {
  const report = caller.formatReport(
    "public",
    { ok: false, hits: [{ rule: "メールアドレス", line: 1, count: 1 }], notices: [] },
    config,
    "public-comment-1",
    { sourceUrl: "https://github.com/kouiso/designdiff/pull/444#discussion_r1" },
  );
  assert.match(
    report,
    /対象コメント: https:\/\/github\.com\/kouiso\/designdiff\/pull\/444#discussion_r1/,
  );
});

test("formatLines は20件ちょうどで省略せず21件で省略し、目印の前方一致を取り違えない", () => {
  assert.equal(
    caller.formatLines(Array.from({ length: 20 }, (_, i) => i + 1)).includes("ほか"),
    false,
  );
  assert.match(caller.formatLines(Array.from({ length: 21 }, (_, i) => i + 1)), /ほか1行/);
  const own = (id, marker) => ({
    id,
    user: { login: "github-actions[bot]" },
    body: `${marker}\nx`,
  });
  const one = own(1, "public-comment-1");
  const twelve = own(12, "public-comment-12");
  assert.equal(caller.findMarkedComment([twelve, one], "public-comment-1"), one);
});

test("sparse-checkout の行は caller の使うファイルを全部含み、実在する", () => {
  const block = WORKFLOW.match(/sparse-checkout: \|\n((?:\s+\.github\/[^\n]+\n)+)/);
  assert.ok(block, "sparse-checkout の設定がある");
  const files = block[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const required of [
    ".github/scripts/text-check/public_text_check.py",
    ".github/scripts/text-check/format_check.py",
    ".github/scripts/text-checks-caller.cjs",
    ".github/text-checks.config.json",
    ".github/text-checks.headings.json",
  ]) {
    assert.ok(files.includes(required), required);
  }
  for (const file of files) assert.equal(existsSync(path.join(ROOT, file)), true, file);
});

test("導入直後だけ bootstrap を省き、運用中に caller が無ければ fail-closed", () => {
  assert.ok(WORKFLOW.includes("if [ -f .github/scripts/text-checks-bootstrap.sh ]; then"));
  assert.ok(WORKFLOW.includes("bash .github/scripts/text-checks-bootstrap.sh"));
  assert.ok(WORKFLOW.includes("bootstrap がありません"));
  assert.ok(WORKFLOW.includes("if: steps.bootstrap.outputs.skip != 'true'"));
  assert.ok(WORKFLOW.includes("checks.runEventChecks"));
});

test("workflow に埋めた bootstrap 入口の3分岐を実際に実行する", (t) => {
  const block = WORKFLOW.match(
    /- name: Detect first-run bootstrap\n\s+id: bootstrap\n\s+run: \|\n((?: {10}[^\n]*\n)+)/,
  );
  assert.ok(block, "workflow の bootstrap run ブロックを取り出せる");
  const entrypoint = block[1]
    .split("\n")
    .map((line) => line.replace(/^ {10}/, ""))
    .join("\n");
  const run = (files) => {
    const dir = mkdtempSync(path.join(tmpdir(), "text-checks-entrypoint-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.join(dir, ".github/scripts"), { recursive: true });
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    if (files.bootstrap) {
      copyFileSync(
        path.join(ROOT, ".github/scripts/text-checks-bootstrap.sh"),
        path.join(dir, ".github/scripts/text-checks-bootstrap.sh"),
      );
    }
    if (files.caller) writeFileSync(path.join(dir, ".github/scripts/text-checks-caller.cjs"), "");
    if (files.workflow) writeFileSync(path.join(dir, ".github/workflows/text-checks.yml"), "");
    const output = path.join(dir, "github-output");
    writeFileSync(output, "");
    return {
      output,
      result: childProcess.spawnSync("bash", ["-c", entrypoint], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: output },
      }),
    };
  };

  const normal = run({ bootstrap: true, caller: true, workflow: true });
  assert.equal(normal.result.status, 0, normal.result.stderr);
  assert.match(readFileSync(normal.output, "utf8"), /skip=false/);

  const firstRun = run({ bootstrap: false, caller: false, workflow: false });
  assert.equal(firstRun.result.status, 0, firstRun.result.stderr);
  assert.match(readFileSync(firstRun.output, "utf8"), /skip=true/);
  assert.match(firstRun.result.stdout, /導入PR/);

  const broken = run({ bootstrap: false, caller: false, workflow: true });
  assert.notEqual(broken.result.status, 0);
  assert.match(broken.result.stdout, /bootstrap がありません/);
});

test("bootstrap の3分岐を実際に実行する", (t) => {
  const script = path.join(ROOT, ".github/scripts/text-checks-bootstrap.sh");
  const run = (files) => {
    const dir = mkdtempSync(path.join(tmpdir(), "text-checks-bootstrap-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.join(dir, ".github/scripts"), { recursive: true });
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    if (files.caller) writeFileSync(path.join(dir, ".github/scripts/text-checks-caller.cjs"), "");
    if (files.workflow) writeFileSync(path.join(dir, ".github/workflows/text-checks.yml"), "");
    const output = path.join(dir, "github-output");
    writeFileSync(output, "");
    return {
      dir,
      output,
      result: childProcess.spawnSync("bash", [script], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: output },
      }),
    };
  };

  const normal = run({ caller: true, workflow: true });
  assert.equal(normal.result.status, 0, normal.result.stderr);
  assert.match(readFileSync(normal.output, "utf8"), /skip=false/);

  const firstRun = run({ caller: false, workflow: false });
  assert.equal(firstRun.result.status, 0, firstRun.result.stderr);
  assert.match(readFileSync(firstRun.output, "utf8"), /skip=true/);
  assert.match(firstRun.result.stdout, /導入PR/);

  const broken = run({ caller: false, workflow: true });
  assert.notEqual(broken.result.status, 0);
  assert.match(broken.result.stdout, /caller がありません/);
});

test("issue フォームの必須見出しは headings.json の別名とそろっている", () => {
  for (const file of ["bugfix.yml", "feature.yml", "sbi.yml"]) {
    const body = readFileSync(path.join(ROOT, ".github/ISSUE_TEMPLATE", file), "utf8");
    for (const label of ["今どこまで", "次にやること", "誰の判断待ち"]) {
      assert.ok(body.includes(`label: ${label}`), `${file}: ${label}`);
    }
    assert.ok(body.includes(file === "sbi.yml" ? "label: タスク概要" : 'label: "(Why?)'), file);
    assert.ok(
      body.includes(file === "sbi.yml" ? "label: 受け入れ基準" : 'label: "(Complete!)'),
      file,
    );
  }
});

test("自分の検査結果コメントは再検査しないが、人の引用は検査する", () => {
  assert.equal(
    caller.isOwnReportComment(
      "<!-- text-checks:428 -->:public-body\n結果",
      config,
      "github-actions[bot]",
    ),
    true,
  );
  assert.equal(
    caller.isOwnReportComment(
      "<!-- text-checks:428 -->:public-body\n人が引用した結果",
      config,
      "someone",
    ),
    false,
  );
  assert.equal(
    caller.isOwnReportComment(
      "<!-- text-checks:428 -->:public-body\n別botが引用した結果",
      config,
      "other-tool[bot]",
    ),
    false,
  );
  assert.equal(
    caller.isOwnReportComment(
      "<!-- text-checks:4280 -->:public-body\n別の目印",
      config,
      "github-actions[bot]",
    ),
    false,
  );
  assert.equal(caller.isOwnReportComment("普通のコメント", config, "someone"), false);
  assert.equal(
    caller.isOwnReportComment("<!-- text-checks:428 -->:public-body\n投稿者不明", config),
    false,
  );
  assert.equal(
    caller.isOwnReportComment(
      "引用の下に目印がある\n<!-- text-checks:428 -->:public-body\n結果",
      config,
      "github-actions[bot]",
    ),
    false,
  );
});

test("upstream の HTML と同名小見出しの回帰を写しでも防ぐ", () => {
  const summary =
    "## 概要\n<details>\n<summary>画面の違いを直した</summary>\n詳細\n</details>\n\n" +
    "## 変更内容\n直した\n\n## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(summary, "pr"), { ok: true, problems: [] });

  const pre =
    "## 概要\n書いた\n\n## 変更内容\n<pre>\n```\nexample\n</pre>\n" + "## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(pre, "pr"), { ok: true, problems: [] });

  const fencedPre =
    "## 概要\n書いた\n\n## 変更内容\n```html\n<pre>\n```\n" + "## 関連Issue\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(fencedPre, "pr"), { ok: true, problems: [] });

  const nestedClosed =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "<details>\n<summary>外</summary>\n<details>\n<summary>Refs #428</summary>\n内側\n</details>\n</details>\n";
  assert.ok(
    caller
      .runFormatCheck(nestedClosed, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );

  const listPre =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "- item\n\n<pre>\ncode\n</pre>\n    Refs #428\n";
  assert.ok(
    caller
      .runFormatCheck(listPre, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );

  const valid =
    "## 概要\n書いた\n\n## 変更内容\n直した\n" +
    "## 関連Issue\n説明\n### 関連Issue（実装）\nRefs #428\n" +
    "## 補足\n### 関連Issue（実装）\n関連メモ\n";
  assert.deepEqual(caller.runFormatCheck(valid, "pr"), { ok: true, problems: [] });

  const outsideOnly =
    "## 概要\n書いた\n\n## 変更内容\n直した\n" +
    "## 関連Issue\n説明\n### 関連Issue（実装）\n関連メモ\n" +
    "## 補足\n### 関連Issue（実装）\nRefs #428\n";
  assert.ok(
    caller
      .runFormatCheck(outsideOnly, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );

  const openDetailsPre =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "<details open>\n<summary>例</summary>\n<pre>\nRefs #428\n</pre>\n</details>\n";
  assert.ok(
    caller
      .runFormatCheck(openDetailsPre, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );

  const openDetailsPreReal =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "<details open>\n<summary>例</summary>\n<pre>\nabc\n\n## 関連Issue\nRefs #999\n</pre>\n</details>\nRefs #428\n";
  assert.deepEqual(caller.runFormatCheck(openDetailsPreReal, "pr"), { ok: true, problems: [] });

  const commentedPre =
    "## 概要\n書いた\n\n## 変更内容\n" +
    "<div>\n説明 <!-- HTMLで転記する際のタグ：\n<pre>\n-->\n</div>\n\n```md\n## 関連Issue\nRefs #999\n```\n";
  assert.ok(
    caller.runFormatCheck(commentedPre, "pr").problems.includes("見出し「関連Issue」がありません"),
  );

  const detailsPreClose =
    "## 概要\n書いた\n\n## 変更内容\n" +
    "<details open>\n<pre>\nx\n</pre>\n## 関連Issue\nRefs #999\n</details>\n";
  assert.ok(
    caller
      .runFormatCheck(detailsPreClose, "pr")
      .problems.includes("見出し「関連Issue」がありません"),
  );

  const listPreFence =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "- 例\n  <pre>\n  abc\n\n  ```html\n  a ``` b\n  </pre>\n\n  Refs #428\n";
  assert.deepEqual(caller.runFormatCheck(listPreFence, "pr"), { ok: true, problems: [] });

  const detailsInsidePre =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    "- 例\n  <pre>\n  abc\n\n  ```html\n  a ``` b\n  <details>\n  ```\n  </pre>\n\n  Refs #428\n";
  assert.deepEqual(caller.runFormatCheck(detailsInsidePre, "pr"), { ok: true, problems: [] });

  const htmlAttributeComment =
    "## 概要\n書いた\n\n## 変更内容\n直した\n\n## 関連Issue\n" +
    '<div>\n<span title="<!--">HTML の例</span>\n</div>\n\n```md\n## 関連Issue\nRefs #999\n```\n';
  assert.ok(
    caller
      .runFormatCheck(htmlAttributeComment, "pr")
      .problems.includes("「関連Issue」に #番号 か issue の URL がありません"),
  );
});

test("コメント経路: 人が目印を真似したコメントでも公開内容を検査し、赤なら失敗を返す", async () => {
  const plans = [];
  const infos = [];
  const core = {
    info: (message) => infos.push(message),
    warning: () => undefined,
  };
  let scanned = "";
  const result = await caller.checkCommentTarget({
    target: {
      kind: "comment",
      number: 1,
      body: `${config.marker}:public-comment-10\n${FAKE["秘密の値(よくある鍵の形)"]}`,
      author: "someone",
      commentId: 10,
      commentUrl: "https://example.test/comment/10",
    },
    existing: [],
    config,
    extraFile: null,
    execute: async (plan) => plans.push(plan),
    core,
    runPublicCheckImpl: (text) => {
      scanned = text;
      return {
        ok: false,
        hits: [{ rule: "秘密の値(よくある鍵の形)", line: 2, count: 1 }],
        notices: [],
      };
    },
  });

  assert.equal(result.skipped, false);
  assert.equal(scanned.includes("EXAMPLEONLY0000"), true);
  assert.deepEqual(result.failures, ["公開内容チェック: 秘密の値(よくある鍵の形)"]);
  assert.equal(plans[0]?.action, "create");
  assert.equal(infos.length, 0);
});

test("コメント経路: 通知を書けなくても失敗を返し、緑なら失敗にしない", async () => {
  const warnings = [];
  const core = {
    info: () => undefined,
    warning: (message) => warnings.push(message),
  };
  const target = {
    kind: "comment",
    number: 1,
    body: "普通のコメント",
    author: "someone",
    commentId: 11,
    commentUrl: "https://example.test/comment/11",
  };
  const failedWrite = await caller.checkCommentTarget({
    target,
    existing: [],
    config,
    extraFile: null,
    execute: async () => {
      const error = new Error("forbidden");
      error.status = 403;
      throw error;
    },
    core,
    runPublicCheckImpl: () => ({
      ok: false,
      hits: [{ rule: "秘密", line: 1, count: 1 }],
      notices: [],
    }),
  });
  assert.deepEqual(failedWrite.failures, ["通知コメントを書けません", "公開内容チェック: 秘密"]);
  assert.match(warnings[0], /通知コメントを書けませんでした/);

  const pass = await caller.checkCommentTarget({
    target,
    existing: [],
    config,
    extraFile: null,
    execute: async () => undefined,
    core,
    runPublicCheckImpl: () => ({ ok: true, hits: [], notices: [] }),
  });
  assert.deepEqual(pass.failures, []);
});

test("本文経路: 公開内容と書き方の失敗を両方返し、通知失敗も落とさない", async () => {
  const core = { info: () => undefined, warning: () => undefined };
  const result = await caller.checkBodyTarget({
    target: {
      kind: "pull_request",
      number: 2,
      body: "本文",
      author: "someone",
      labels: [],
      draft: false,
    },
    existing: [],
    config,
    extraFile: null,
    execute: async () => undefined,
    core,
    runPublicCheckImpl: () => ({
      ok: false,
      hits: [{ rule: "秘密", line: 1, count: 1 }],
      notices: [],
    }),
    runFormatCheckImpl: () => ({ ok: false, problems: ["見出しがありません"] }),
  });

  assert.deepEqual(result.failures, ["公開内容チェック: 秘密", "書き方チェック: 1件不足"]);

  const writeFailure = await caller.checkBodyTarget({
    target: {
      kind: "issue",
      number: 3,
      body: "本文",
      author: "someone",
      labels: [],
      draft: false,
    },
    existing: [],
    config,
    extraFile: null,
    execute: async () => {
      throw new Error("forbidden");
    },
    core,
    runPublicCheckImpl: () => ({ ok: true, hits: [], notices: [] }),
    runFormatCheckImpl: () => ({ ok: true, problems: [] }),
  });
  assert.deepEqual(writeFailure.failures, [
    "公開内容の通知コメントを書けません",
    "書き方の通知コメントを書けません",
  ]);
});

test("verify-text-check-source: 上流ディレクトリ経路の成功と読めないファイルの失敗を確かめる", (t) => {
  const script = path.join(ROOT, "script/verify-text-check-source.mjs");
  const makeUpstream = (omitSource = null) => {
    const upstream = mkdtempSync(path.join(tmpdir(), "text-checks-upstream-"));
    t.after(() => rmSync(upstream, { recursive: true, force: true }));
    for (const file of source.files) {
      if (file.source === omitSource) continue;
      const target = path.join(upstream, file.source);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(path.join(ROOT, file.path)));
    }
    return upstream;
  };
  const run = (upstream) =>
    childProcess.spawnSync("node", [script], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, TEXT_CHECKS_UPSTREAM_DIR: upstream },
    });

  const pass = run(makeUpstream());
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /OK: 13 ファイル/);

  const missing = run(makeUpstream("script/checks/public_text_check.py"));
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /上流を読めません/);
});

function fakeGithub(existing) {
  const calls = [];
  return {
    calls,
    github: {
      paginate: async (_method, args) => {
        calls.push(["paginate", args]);
        return existing;
      },
      rest: {
        issues: {
          listComments: {},
          updateComment: async (args) => calls.push(["updateComment", args]),
          createComment: async (args) => calls.push(["createComment", args]),
        },
      },
    },
  };
}

function fakeCore() {
  const infos = [];
  const warnings = [];
  const failures = [];
  return {
    infos,
    warnings,
    failures,
    core: {
      info: (message) => infos.push(message),
      warning: (message) => warnings.push(message),
      setFailed: (message) => failures.push(message),
    },
  };
}

test("runEventChecks: コメント経路の upsert と setFailed を実際に配線する", async () => {
  const { github, calls } = fakeGithub([]);
  const { core, failures } = fakeCore();
  const result = await caller.runEventChecks({
    github,
    context: {
      repo: { owner: "kouiso", repo: "designdiff" },
      payload: {
        action: "created",
        issue: { number: 11 },
        comment: {
          body: "人のコメント",
          user: { login: "someone" },
          id: 99,
          html_url: "https://example.test/comment/99",
        },
      },
    },
    core,
    config,
    processEnv: { PUBLIC_TEXT_EXTRA: "", RUNNER_TEMP: tmpdir() },
    runPublicCheckImpl: () => ({
      ok: false,
      hits: [{ rule: "秘密", line: 1, count: 1 }],
      notices: [],
    }),
  });

  assert.equal(result.skipped, false);
  assert.deepEqual(failures, ["公開内容チェック: 秘密"]);
  assert.equal(calls[0][0], "paginate");
  assert.equal(calls[1][0], "createComment");
  assert.match(calls[1][1].body, /公開内容チェック: 要確認/);
  assert.equal(calls[1][1].issue_number, 11);
});

test("runEventChecks: 件名だけの編集は API を読まず、自分の結果コメントは再検査しない", async () => {
  const title = fakeGithub([]);
  const titleCore = fakeCore();
  const titleOnly = await caller.runEventChecks({
    github: title.github,
    context: {
      repo: { owner: "kouiso", repo: "designdiff" },
      payload: {
        action: "edited",
        changes: {},
        pull_request: {
          number: 12,
          body: "本文",
          user: { login: "someone" },
          draft: false,
        },
      },
    },
    core: titleCore.core,
    config,
    processEnv: { PUBLIC_TEXT_EXTRA: "", RUNNER_TEMP: tmpdir() },
  });
  assert.deepEqual(titleOnly, { skipped: true, reason: "title-only", failures: [] });
  assert.equal(title.calls.length, 0);
  assert.deepEqual(titleCore.failures, []);

  const own = fakeGithub([]);
  const ownCore = fakeCore();
  const skipped = await caller.runEventChecks({
    github: own.github,
    context: {
      repo: { owner: "kouiso", repo: "designdiff" },
      payload: {
        action: "created",
        issue: { number: 13 },
        comment: {
          body: `${config.marker}:public-comment-1\n公開内容チェック: OK`,
          user: { login: "github-actions[bot]" },
          id: 100,
          html_url: "https://example.test/comment/100",
        },
      },
    },
    core: ownCore.core,
    config,
    processEnv: { PUBLIC_TEXT_EXTRA: "", RUNNER_TEMP: tmpdir() },
    runPublicCheckImpl: () => {
      throw new Error("再検査しない");
    },
  });
  assert.equal(skipped.skipped, true);
  assert.deepEqual(ownCore.failures, []);
  assert.equal(own.calls.filter(([name]) => name === "createComment").length, 0);
});

// ここから PR 本文の中継（signal → relay）の試験。
// workflow は各テストの中で読む。ファイルが無い時に、全テストではなく該当のテストだけを赤にするため。
const WORKFLOW_DIR = path.join(ROOT, ".github/workflows");
function readWorkflow(name) {
  return readFileSync(path.join(WORKFLOW_DIR, name), "utf8");
}
// コメント中の語に試験が引っかからないよう、行全体のコメントと行末の注記を落とす。
const stripComments = (yaml) =>
  yaml
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .map((line) => line.replace(/\s+#\s.*$/, ""))
    .join("\n");
const sparseList = (yaml) =>
  yaml
    .match(/sparse-checkout: \|\n((?:\s+\.github\/[^\n]+\n)+)/)?.[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
// run: と script: の中身だけを取り出す。if や concurrency の式はシェルや JS に展開されないので対象外。
function inlineCode(yaml) {
  const lines = yaml.split("\n");
  const blocks = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*)(?:- )?(?:run|script):\s*(.*)$/);
    if (!m) return;
    if (!m[2].startsWith("|")) {
      blocks.push(m[2]);
      return;
    }
    const indent = line.search(/run:|script:/);
    for (const next of lines.slice(i + 1)) {
      if (next.trim() && next.search(/\S/) <= indent) break;
      blocks.push(next);
    }
  });
  return blocks.join("\n");
}

test("どの workflow にも、公開リポで起動を止められる PR の特権イベントが残っていない", () => {
  const banned = join("pull_request", "_target");
  for (const name of readdirSync(WORKFLOW_DIR)) {
    assert.ok(!readWorkflow(name).includes(banned), name);
  }
});

test("signal は権限・checkout・secret を持たず、固定の文字を出すだけ", () => {
  const yaml = stripComments(readWorkflow("text-checks-pr-signal.yml"));
  assert.match(
    yaml,
    /^on:\n {2}pull_request:\n {4}types: \[opened, edited, reopened, synchronize, ready_for_review, converted_to_draft\]\n/m,
  );
  assert.match(yaml, /^permissions: \{\}$/m);
  assert.equal([...yaml.matchAll(/permissions:/g)].length, 1);
  assert.doesNotMatch(yaml, /uses:|checkout|secrets|env:|\$\{\{/);
  assert.equal([...yaml.matchAll(/run:/g)].length, 1);
  assert.match(yaml, /run: echo "[a-z -]+"\n/);
});

test("relay は signal の完了だけで起き、結論を問わず pull_request の実行だけを扱う", () => {
  const signalName = readWorkflow("text-checks-pr-signal.yml").match(/^name: (.+)$/m)[1];
  const yaml = stripComments(readWorkflow("text-checks-pr-relay.yml"));
  assert.ok(
    yaml.includes(
      `on:\n  workflow_run:\n    workflows: ["${signalName}"]\n    types: [completed]\n`,
    ),
  );
  assert.match(yaml, /if: github\.event\.workflow_run\.event == 'pull_request'\n/);
  assert.doesNotMatch(yaml, /conclusion/);
  assert.match(yaml, /cancel-in-progress: true/);
  const group = yaml.match(/group: (.+)/)[1];
  for (const part of ["workflow_run.event", "head_repository.id", "head_branch"]) {
    assert.ok(group.includes(part), part);
  }
});

test("relay の権限はちょうど4つ", () => {
  const yaml = stripComments(readWorkflow("text-checks-pr-relay.yml"));
  assert.equal([...yaml.matchAll(/permissions:/g)].length, 1);
  assert.deepEqual(
    yaml
      .match(/^permissions:\n((?: {2}[^\n]+\n)+)/m)[1]
      .trim()
      .split("\n")
      .map((line) => line.trim()),
    ["contents: read", "issues: write", "pull-requests: write", "statuses: write"],
  );
});

test("relay は既定ブランチだけを取り出し、PR のコードも成果物も使わず、式をコードへ埋めない", () => {
  const yaml = stripComments(readWorkflow("text-checks-pr-relay.yml"));
  assert.ok(yaml.includes("ref: $" + "{{ github.event.repository.default_branch }}\n"));
  assert.equal([...yaml.matchAll(/\bref:/g)].length, 1);
  assert.ok(yaml.includes("persist-credentials: false"));
  assert.doesNotMatch(yaml, /repository: /);
  assert.doesNotMatch(yaml, /pull_request\.head|workflow_run\.head_sha|refs\/pull/);
  assert.doesNotMatch(yaml, /artifact|gh run download|git fetch|git checkout/i);
  const code = inlineCode(yaml);
  assert.ok(code.includes("checks.relayWorkflowRun"));
  assert.ok(!code.includes("$" + "{{"));
  assert.deepEqual(sparseList(yaml), sparseList(WORKFLOW));
  assert.ok(yaml.includes("secrets.PUBLIC_TEXT_EXTRA"));
  const uses = (text) => [...text.matchAll(/\buses: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(uses(yaml), uses(WORKFLOW));
});

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const BASE_ID = 1;
const FORK_ID = 2;

function pr(number, { repoId = BASE_ID, ref = "feature/x", sha = SHA_A, ...rest } = {}) {
  return {
    number,
    body: `本文${number}`,
    user: { login: "someone" },
    draft: false,
    head: { sha, ref, repo: repoId === null ? null : { id: repoId } },
    base: { repo: { id: BASE_ID } },
    ...rest,
  };
}

function runPayload({
  repoId = BASE_ID,
  branch = "feature/x",
  sha = SHA_A,
  owner = "kouiso",
} = {}) {
  return {
    repository: { id: BASE_ID },
    workflow_run: {
      event: "pull_request",
      conclusion: "success",
      head_sha: sha,
      head_branch: branch,
      head_repository: { id: repoId, owner: { login: owner } },
      // fork からの PR では空になるので、番号の出どころに使わないことを確かめる
      pull_requests: [{ number: 999 }],
    },
  };
}

function relayGithub({ matched = [], open = matched, failOn = () => false } = {}) {
  const calls = [];
  const record = (name) => async (args) => {
    calls.push([name, args]);
    if (failOn(name, args)) throw Object.assign(new Error("api failure"), { status: 500 });
    return {};
  };
  const pulls = { list: {} };
  const issues = {
    listComments: {},
    updateComment: record("updateComment"),
    createComment: record("createComment"),
  };
  const github = {
    paginate: async (method, args) => {
      const name = method === pulls.list ? "pulls.list" : "listComments";
      await record(name)(args);
      if (method !== pulls.list) return [];
      return args.head ? matched : open;
    },
    rest: { pulls, issues, repos: { createCommitStatus: record("status") } },
  };
  const of = (name) => calls.filter(([n]) => n === name).map(([, args]) => args);
  return { github, calls, of };
}

const GREEN = () => ({ ok: true, hits: [], notices: [] });
const FORMAT_GREEN = () => ({ ok: true, problems: [] });

async function relay(fake, { payload = runPayload(), ...impl } = {}) {
  const logs = fakeCore();
  const result = await caller.relayWorkflowRun({
    github: fake.github,
    context: {
      repo: { owner: "kouiso", repo: "designdiff" },
      serverUrl: "https://github.com",
      runId: 77,
      payload,
    },
    core: logs.core,
    config,
    processEnv: { PUBLIC_TEXT_EXTRA: "", RUNNER_TEMP: tmpdir() },
    runPublicCheckImpl: impl.runPublicCheckImpl ?? GREEN,
    runFormatCheckImpl: impl.runFormatCheckImpl ?? FORMAT_GREEN,
  });
  return { result, ...logs };
}

const states = (fake) => fake.of("status").map((s) => `${s.sha.slice(0, 1)}:${s.state}`);

test("relay: 同じリポの PR は API の番号と head を使い、pending から success にする", async () => {
  const fake = relayGithub({ matched: [pr(5)] });
  const { failures } = await relay(fake);
  assert.deepEqual(failures, []);
  assert.deepEqual(fake.of("pulls.list")[0], {
    owner: "kouiso",
    repo: "designdiff",
    state: "open",
    head: "kouiso:feature/x",
    per_page: 100,
  });
  assert.equal(fake.of("listComments")[0].issue_number, 5);
  assert.deepEqual(states(fake), ["a:pending", "a:success"]);
  const last = fake.of("status").at(-1);
  assert.equal(last.context, "text-checks / PR 本文");
  assert.equal(last.target_url, "https://github.com/kouiso/designdiff/actions/runs/77");
});

test("relay: fork の PR も head の持ち主とブランチで見つける", async () => {
  const fake = relayGithub({ matched: [pr(6, { repoId: FORK_ID })] });
  await relay(fake, { payload: runPayload({ repoId: FORK_ID, owner: "forker" }) });
  assert.equal(fake.of("pulls.list")[0].head, "forker:feature/x");
  assert.equal(fake.of("listComments")[0].issue_number, 6);
});

test("relay: head が進んでいても今の本文を見て、今の head へ結果を付ける", async () => {
  const fake = relayGithub({ matched: [pr(5, { sha: SHA_B })] });
  let seen = "";
  await relay(fake, {
    runPublicCheckImpl: (text) => {
      seen = text;
      return GREEN();
    },
  });
  assert.equal(seen, "本文5");
  assert.deepEqual(states(fake), ["b:pending", "b:success"]);
});

test("relay: 同じ head の PR が2件なら両方を検査し、同じ commit には悪い方の結果を付ける", async () => {
  const fake = relayGithub({ matched: [pr(5), pr(7)] });
  const { failures } = await relay(fake, {
    runPublicCheckImpl: (text) =>
      text === "本文5"
        ? { ok: false, hits: [{ rule: "金額", line: 1, count: 1 }], notices: [] }
        : GREEN(),
  });
  assert.deepEqual(
    fake.of("listComments").map((a) => a.issue_number),
    [5, 7],
  );
  assert.deepEqual(states(fake), ["a:pending", "a:failure"]);
  assert.match(fake.of("status").at(-1).description, /#5 公開内容チェック: 金額/);
  assert.equal(failures.length, 1);
});

test("relay: 別ブランチでも同じ commit を head にする PR の違反は success で隠さない", async () => {
  const other = pr(8, { ref: "other" });
  const fake = relayGithub({ matched: [pr(5)], open: [pr(5), other] });
  await relay(fake, {
    runFormatCheckImpl: (text) =>
      text === "本文8" ? { ok: false, problems: ["見出しがありません"] } : FORMAT_GREEN(),
  });
  assert.deepEqual(states(fake), ["a:pending", "a:failure"]);
});

test("relay: 別のリポの同名ブランチ、別のブランチ、消えた fork、別の base は対象にしない", async () => {
  const fake = relayGithub({
    matched: [
      pr(1, { repoId: FORK_ID }),
      pr(2, { ref: "feature/y" }),
      pr(3, { repoId: null }),
      pr(4, { base: { repo: { id: 9 } } }),
    ],
  });
  const { failures, infos } = await relay(fake);
  assert.deepEqual(failures, []);
  assert.equal(infos.length, 1);
  assert.equal(fake.calls.length, 1);
});

test("relay: 該当の PR が無ければ info を出して正常に終える", async () => {
  const fake = relayGithub();
  const { failures, infos } = await relay(fake);
  assert.deepEqual(failures, []);
  assert.equal(infos.length, 1);
  assert.equal(fake.of("status").length, 0);
});

test("relay: 壊れた payload は API を呼ばずに失敗にする", async () => {
  const broken = [
    (p) => delete p.workflow_run,
    (p) => delete p.repository,
    (p) => {
      p.workflow_run.event = "push";
    },
    (p) => {
      p.workflow_run.head_sha = "A".repeat(40);
    },
    (p) => {
      p.workflow_run.head_sha = `${SHA_A}\n`;
    },
    (p) => {
      p.workflow_run.head_sha = [SHA_A];
    },
    (p) => {
      p.workflow_run.head_branch = "";
    },
    (p) => {
      p.workflow_run.head_branch = 3;
    },
    (p) => {
      p.workflow_run.head_repository = null;
    },
    (p) => {
      p.workflow_run.head_repository.id = "1";
    },
    (p) => {
      p.workflow_run.head_repository.owner.login = "";
    },
  ];
  for (const mutate of broken) {
    const payload = runPayload();
    mutate(payload);
    const fake = relayGithub({ matched: [pr(5)] });
    const { failures } = await relay(fake, { payload });
    assert.equal(failures.length, 1, mutate.toString());
    assert.equal(fake.calls.length, 0, mutate.toString());
  }
});

test("relay: 悪意のあるブランチ名は引数のまま渡し、ログにも状態にも出さない", async () => {
  for (const branch of ["$(id)", "a\"b'c", "x\n::error::y", "z&state=closed"]) {
    const fake = relayGithub({ matched: [pr(5, { ref: branch })] });
    const logs = await relay(fake, { payload: runPayload({ branch }) });
    const query = fake.of("pulls.list")[0];
    assert.equal(query.head, `kouiso:${branch}`);
    assert.equal(query.state, "open");
    const written = JSON.stringify([
      logs.infos,
      logs.warnings,
      logs.failures,
      fake.of("status"),
      fake.of("createComment"),
    ]);
    assert.ok(!written.includes(JSON.stringify(branch).slice(1, -1)), JSON.stringify(branch));
  }
});

test("relay: 公開内容に当たれば failure にし、当たった文字は状態に書かない", async () => {
  const text = FAKE.メールアドレス;
  const fake = relayGithub({ matched: [pr(5, { body: text })] });
  const { failures } = await relay(fake, { runPublicCheckImpl: caller.runPublicCheck });
  assert.deepEqual(states(fake), ["a:pending", "a:failure"]);
  const { description } = fake.of("status").at(-1);
  assert.match(description, /メールアドレス/);
  assert.ok(!description.includes("example.com"));
  assert.match(fake.of("createComment")[0].body, /公開内容チェック: 要確認/);
  assert.equal(failures.length, 1);
});

test("relay: 書き方の不足は failure、説明は140文字まで", async () => {
  const fake = relayGithub({ matched: [pr(5, { body: "x" })] });
  await relay(fake, { runFormatCheckImpl: caller.runFormatCheck });
  assert.deepEqual(states(fake), ["a:pending", "a:failure"]);
  assert.match(fake.of("status").at(-1).description, /書き方チェック: \d+件不足/);

  const long = relayGithub({ matched: [pr(5)] });
  await relay(long, {
    runPublicCheckImpl: () => ({
      ok: false,
      hits: Array.from({ length: 40 }, (_, i) => ({
        rule: `追加の禁止語 ${i} 番目`,
        line: 1,
        count: 1,
      })),
      notices: [],
    }),
  });
  assert.equal(Array.from(long.of("status").at(-1).description).length, 140);
});

test("relay: ボットと下書きは書き方を飛ばし、公開内容は見る", async () => {
  for (const override of [{ user: { login: "dependabot[bot]" } }, { draft: true }]) {
    const fake = relayGithub({ matched: [pr(5, override)] });
    let publicRuns = 0;
    await relay(fake, {
      runPublicCheckImpl: () => {
        publicRuns += 1;
        return GREEN();
      },
      runFormatCheckImpl: () => {
        throw new Error("書き方は飛ばす");
      },
    });
    assert.equal(publicRuns, 1);
    assert.deepEqual(states(fake), ["a:pending", "a:success"]);
  }
});

test("relay: 検査が例外なら error にして job を落とし、残りの PR も検査する", async () => {
  const fake = relayGithub({ matched: [pr(5), pr(7, { sha: SHA_B })] });
  const { failures } = await relay(fake, {
    runPublicCheckImpl: (text) => {
      if (text === "本文5") throw new Error("boom");
      return GREEN();
    },
  });
  assert.deepEqual(states(fake), ["a:pending", "b:pending", "a:error", "b:success"]);
  assert.equal(failures.length, 1);
});

test("relay: コメントの API が落ちた PR は error、他の PR は続ける", async () => {
  const fake = relayGithub({
    matched: [pr(5), pr(7, { sha: SHA_B })],
    failOn: (name, args) => name === "listComments" && args.issue_number === 5,
  });
  const { failures } = await relay(fake);
  assert.deepEqual(states(fake), ["a:pending", "b:pending", "a:error", "b:success"]);
  assert.equal(failures.length, 1);
});

test("relay: 同じ commit の PR を調べる API が落ちたら error", async () => {
  const fake = relayGithub({
    matched: [pr(5)],
    failOn: (name, args) => name === "pulls.list" && !args.head,
  });
  const { failures } = await relay(fake);
  assert.deepEqual(states(fake), ["a:pending", "a:error"]);
  assert.equal(failures.length, 1);
});

test("relay: PR を探す API が落ちたら例外のまま job を落とす", async () => {
  const fake = relayGithub({ failOn: (name) => name === "pulls.list" });
  await assert.rejects(relay(fake), /api failure/);
});

test("relay: 状態を書けない時は job を落とし、検査は続ける", async () => {
  const fake = relayGithub({ matched: [pr(5)], failOn: (name) => name === "status" });
  const { failures } = await relay(fake);
  assert.equal(fake.of("listComments").length, 1);
  assert.equal(fake.of("status").length, 2);
  assert.equal(failures.length, 1);
});

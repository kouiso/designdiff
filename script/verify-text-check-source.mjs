#!/usr/bin/env node
// .github/text-checks.source.json に書いた commit で、kouiso/brain の上流ファイルと写しが一致するか確かめる。
// brain は private なので、読める GitHub 認証を gh CLI 側に用意して実行する。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const sourcePath = path.join(root, ".github/text-checks.source.json");
const source = JSON.parse(readFileSync(sourcePath, "utf8"));
const failures = [];

const upstreamRoot = process.env.TEXT_CHECKS_UPSTREAM_DIR;

for (const file of source.files) {
  let upstream;
  if (upstreamRoot) {
    try {
      upstream = readFileSync(path.join(upstreamRoot, file.source));
    } catch (error) {
      failures.push(`${file.path}: 上流を読めません (${error.message})`);
      continue;
    }
  } else {
    const apiPath = `repos/${source.repo}/contents/${file.source}?ref=${source.commit}`;
    const result = spawnSync("gh", ["api", apiPath], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.status !== 0) {
      failures.push(`${file.path}: 上流を読めません (${result.stderr.trim() || "gh api failed"})`);
      continue;
    }
    const payload = JSON.parse(result.stdout);
    upstream = Buffer.from((payload.content || "").replace(/\n/g, ""), "base64");
  }
  const upstreamSha = createHash("sha256").update(upstream).digest("hex");
  const localSha = createHash("sha256")
    .update(readFileSync(path.join(root, file.path)))
    .digest("hex");
  if (upstreamSha !== file.sha256)
    failures.push(`${file.path}: 上流 ${upstreamSha} / 記録 ${file.sha256}`);
  if (localSha !== file.sha256)
    failures.push(`${file.path}: 写し ${localSha} / 記録 ${file.sha256}`);
}

if (failures.length) {
  process.stderr.write(`NG: 写しのずれが ${failures.length} 件あります\n`);
  for (const failure of failures) process.stderr.write(`- ${failure}\n`);
  process.exit(1);
}
process.stdout.write(
  `OK: ${source.files.length} ファイルが ${source.repo}@${source.commit} と一致します\n`,
);

<!-- AUTO-GENERATED from AGENTS.md by script/sync-ai-rules.sh -->
<!-- DO NOT HAND-EDIT — changes will be overwritten on next sync -->
<!-- To update: edit AGENTS.md, then run: bash script/sync-ai-rules.sh -->

# designdiff — Gemini Code Assist Style Guide

## Review Language

- Write all review comments in **Japanese**
- Internal thinking may be in English, but output must be Japanese

## PR Summary

- Write PR summaries in a poetic, readable format (CodeRabbit style)

---

<!-- ===== AGENTS.md CONTENT (auto-synced) ===== -->

# designdiff (figdiff)

Design diff tool for Figma — compares design screenshots and surfaces visual regressions.
TypeScript/Node.js monorepo using Turborepo.

> ⚠️ `.gemini/styleguide.md` and `.github/copilot-instructions.md` are auto-generated from this file
> by `script/sync-ai-rules.sh`. Do NOT edit them directly.
> Shared AI rules, skills (`.agents/skills/` → generated `.claude/skills/`) and per-AI entry points: see [docs/ai-rules.md](https://github.com/kouiso/designdiff/blob/develop/docs/ai-rules.md).

## Tech Stack

| Category | Technology |
|---|---|
| Runtime | Node.js ≥25 + TypeScript |
| Monorepo | Turborepo + pnpm workspaces |
| Linter | Biome + oxlint |
| Build | Turbo |
| Testing | Vitest |

## Commands

```bash
pnpm install             # Install dependencies
pnpm dev                 # Start all packages in dev mode
pnpm build               # Build all packages
pnpm lint                # Biome lint + arrow function check
pnpm lint:oxlint         # oxlint (type-aware)
pnpm typecheck           # TypeScript type check
pnpm test                # Run tests
```

## Coding Rules

- Comments: Japanese, explain *why* only (not what)
- Commit messages: English, Conventional Commits (`feat:`, `fix:`, `chore:`, etc.)
- No `eslint-disable` / `oxlint-disable` (fix root cause)
- oxlint stops `any`, `as`, `@ts-ignore`, `console.log` and empty `catch {}`. Keep them out by hand where it does not look: `any` and `as` in tests, `as` in `app/figma-plugin/src/`, `console.log` in tests and `.mjs` scripts, and every file under `ignorePatterns` in `.oxlintrc.json`
- `git reset --hard/--soft/--mixed` forbidden
- `--no-verify` forbidden / `--force` forbidden (use `--force-with-lease` only)
- Update `CHANGELOG.md` with every user-facing change (Keep a Changelog, SemVer). Behavioral changes, new tools, and breaking changes must land an entry in the same PR — a release diff without a changelog line is incomplete.

## Review Focus — Recurring AI Mistakes (MUST violations)

The following patterns are **recurring AI implementation errors** in this repo.
Review bots MUST flag each as a **violation (MUST fix)** when detected in a diff or PR body.
Cite the relevant file from `prompt/instruction/` as the rule basis.

| # | Category | Detection Signal in Diff / PR | Severity |
|---|---|---|---|
| 1 | **false-done** | Behavioral change PR with no Playwright/screenshot/execution evidence in PR body | 違反 (MUST) |
| 2 | **guard-missing** | Division, image processing, file I/O, or coordinate transform with no boundary/guard check | 違反 (MUST) |
| 3 | **type/lint/naming** | In files where oxlint has the rule off: `as SomeType` (not `as const`), `any`, `console.log`. Anywhere: a plural folder name that `check-naming` does not list | 違反 (MUST) |
| 4 | **stale-id / silent-swallow** | Hardcoded Figma/node ID literal; an empty `catch {}` in files oxlint ignores; a `catch` that holds only a comment; silent empty `return` on error path | 違反 (MUST) |
| 5 | **PR-bypass / unauthorized-git** | CI/workflow file added directly to main without a PR; evidence of `--force` or `--no-verify` | 違反 (MUST) |
| 6 | **self-certification** | Code/test uses `compare_design`, `match%`, or FigDiff's own status as a correctness oracle | 違反 (MUST) |
| 7 | **review-plagiarism** | Review comment is a restatement of another bot's finding without independent code reading | 注意 (NOTE) |

> Rule basis: `prompt/instruction/verification-mandate.md`, `prohibition.md`, `code-review.md`, `essential-thinking.md`

## 共通 skill の読み替え

- レビューの手順: `.agents/skills/review-pr/SKILL.md`
- 手元の検査: `node script/ci.mjs fast && pnpm lint:oxlint && pnpm typecheck`
- PR の base: `develop`
- `self-review` と `pr-self-comment` は、社内の共通の手順の写し。ここでは直さない

## GitHub Project での作業管理

- この repo のボードの設定は `.github/scrum-board.yml` にある
- 手順は global skill `scrum-board` に従う

## PR の共通ルール

PR の共通ルール（証跡・点検表・承認・マージの条件）は `.agents/skills/pr-rules/SKILL.md` が正本。PR を作る時・レビューする時は、まず pr-rules を読む。

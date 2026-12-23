import { create } from "zustand";

import type { DiffVerdict } from "@figdiff/shared";

/** 比較したデザインがどのページのものか。 */
export interface PageTarget {
  projectId: string;
  pageId: string;
}

/** デザインを比較画面へ載せた時点のページの版。版が進んだ後の比較結果は採用せん。 */
export interface RevisionedPageTarget extends PageTarget {
  revision: string;
}

export interface PageResult {
  score: number | null;
  verdict: DiffVerdict;
  /** diffReport が無い比較は null。「測っていない」を 0 件と混ぜない。 */
  issueCount: number | null;
}

interface PageResultState {
  results: Record<string, PageResult>;
  record: (target: RevisionedPageTarget, result: PageResult) => void;
  clear: (target: RevisionedPageTarget) => void;
  invalidatePage: (projectId: string, pageId: string) => void;
  invalidateProject: (projectId: string) => void;
}

export const pageResultKey = (projectId: string, pageId: string): string =>
  JSON.stringify([projectId, pageId]);

const projectKeyPrefix = (projectId: string): string =>
  `${JSON.stringify([projectId]).slice(0, -1)},`;

// 無効化は画面に出さん内部の版で追う。実行中の比較が後から古い結果を書き戻すのを防ぐ。
const pageRevisions = new Map<string, number>();
const projectRevisions = new Map<string, number>();

export const revisionedTarget = ({ projectId, pageId }: PageTarget): RevisionedPageTarget => ({
  projectId,
  pageId,
  revision: `${projectRevisions.get(projectId) ?? 0}:${pageRevisions.get(pageResultKey(projectId, pageId)) ?? 0}`,
});

const isCurrent = (target: RevisionedPageTarget): boolean =>
  revisionedTarget(target).revision === target.revision;

const without = (
  results: Record<string, PageResult>,
  shouldDrop: (key: string) => boolean,
): Record<string, PageResult> =>
  Object.fromEntries(Object.entries(results).filter(([key]) => !shouldDrop(key)));

// 保存はせず、アプリを開いている間だけ持つ。
export const usePageResultStore = create<PageResultState>((set) => ({
  results: {},

  record: (target, result) => {
    if (!isCurrent(target)) return;
    const key = pageResultKey(target.projectId, target.pageId);
    set((state) => ({ results: { ...state.results, [key]: result } }));
  },

  clear: (target) => {
    if (!isCurrent(target)) return;
    const key = pageResultKey(target.projectId, target.pageId);
    set((state) => ({ results: without(state.results, (other) => other === key) }));
  },

  invalidatePage: (projectId, pageId) => {
    const key = pageResultKey(projectId, pageId);
    pageRevisions.set(key, (pageRevisions.get(key) ?? 0) + 1);
    set((state) => ({ results: without(state.results, (other) => other === key) }));
  },

  invalidateProject: (projectId) => {
    projectRevisions.set(projectId, (projectRevisions.get(projectId) ?? 0) + 1);
    const prefix = projectKeyPrefix(projectId);
    set((state) => ({ results: without(state.results, (key) => key.startsWith(prefix)) }));
  },
}));

export interface ProjectResultSummary {
  /** 計測済みページの平均。1ページも測っていなければ null。 */
  score: number | null;
  /** 最も悪い判定。結果が無ければ null。 */
  verdict: DiffVerdict | null;
  measured: number;
}

const VERDICT_WORST_FIRST: readonly DiffVerdict[] = ["fail", "inconclusive", "pass"];

export const summarizeProject = (
  results: Record<string, PageResult>,
  projectId: string,
): ProjectResultSummary => {
  const prefix = projectKeyPrefix(projectId);
  const own = Object.entries(results)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, result]) => result);
  const scores = own.flatMap((result) => (result.score === null ? [] : [result.score]));
  const total = scores.reduce((sum, score) => sum + score, 0);
  return {
    score: scores.length === 0 ? null : Math.round(total / scores.length),
    verdict:
      VERDICT_WORST_FIRST.find((verdict) => own.some((result) => result.verdict === verdict)) ??
      null,
    measured: scores.length,
  };
};

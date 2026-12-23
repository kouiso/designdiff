import { create } from "zustand";

import type { DiffVerdict } from "@figdiff/shared";

/** 比較したデザインがどのページのものか。 */
export interface PageTarget {
  projectId: string;
  pageId: string;
  /** 1ページに複数のデザインソースがある。結果はソースごとに持つ。 */
  sourceId: string;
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

/** sourceId ごとの結果。 */
export type SourceResults = Record<string, PageResult>;

interface PageResultState {
  results: Record<string, SourceResults>;
  record: (target: RevisionedPageTarget, result: PageResult) => void;
  clear: (target: RevisionedPageTarget) => void;
  invalidateSource: (target: PageTarget) => void;
  invalidatePage: (projectId: string, pageId: string) => void;
  invalidateProject: (projectId: string) => void;
}

export const pageResultKey = (projectId: string, pageId: string): string =>
  JSON.stringify([projectId, pageId]);

const sourceRevisionKey = ({ projectId, pageId, sourceId }: PageTarget): string =>
  JSON.stringify([projectId, pageId, sourceId]);

const projectKeyPrefix = (projectId: string): string =>
  `${JSON.stringify([projectId]).slice(0, -1)},`;

// 無効化は画面に出さん内部の版で追う。実行中の比較が後から古い結果を書き戻すのを防ぐ。
const pageRevisions = new Map<string, number>();
const projectRevisions = new Map<string, number>();
const sourceRevisions = new Map<string, number>();

const bump = (revisions: Map<string, number>, key: string): void => {
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
};

export const revisionedTarget = (target: PageTarget): RevisionedPageTarget => {
  const { projectId, pageId, sourceId } = target;
  const revision = [
    projectRevisions.get(projectId),
    pageRevisions.get(pageResultKey(projectId, pageId)),
    sourceRevisions.get(sourceRevisionKey(target)),
  ]
    .map((value) => value ?? 0)
    .join(":");
  return { projectId, pageId, sourceId, revision };
};

export const isCurrentTarget = (target: RevisionedPageTarget): boolean =>
  revisionedTarget(target).revision === target.revision;

const withoutKeys = <T>(
  record: Record<string, T>,
  shouldDrop: (key: string) => boolean,
): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !shouldDrop(key)));

const dropSource = (
  results: Record<string, SourceResults>,
  { projectId, pageId, sourceId }: PageTarget,
): Record<string, SourceResults> => {
  const key = pageResultKey(projectId, pageId);
  const page = results[key];
  if (!page) return results;
  return { ...results, [key]: withoutKeys(page, (other) => other === sourceId) };
};

// 保存はせず、アプリを開いている間だけ持つ。
export const usePageResultStore = create<PageResultState>((set) => ({
  results: {},

  record: (target, result) => {
    if (!isCurrentTarget(target)) return;
    const key = pageResultKey(target.projectId, target.pageId);
    set((state) => ({
      results: {
        ...state.results,
        [key]: { ...state.results[key], [target.sourceId]: result },
      },
    }));
  },

  clear: (target) => {
    if (!isCurrentTarget(target)) return;
    set((state) => ({ results: dropSource(state.results, target) }));
  },

  invalidateSource: (target) => {
    bump(sourceRevisions, sourceRevisionKey(target));
    set((state) => ({ results: dropSource(state.results, target) }));
  },

  invalidatePage: (projectId, pageId) => {
    const key = pageResultKey(projectId, pageId);
    bump(pageRevisions, key);
    set((state) => ({ results: withoutKeys(state.results, (other) => other === key) }));
  },

  invalidateProject: (projectId) => {
    bump(projectRevisions, projectId);
    const prefix = projectKeyPrefix(projectId);
    set((state) => ({ results: withoutKeys(state.results, (key) => key.startsWith(prefix)) }));
  },
}));

const VERDICT_WORST_FIRST: readonly DiffVerdict[] = ["fail", "inconclusive", "pass"];

// 判定が同じなら低い点が悪い。点が出せなかった結果は、どの点よりも悪く扱う。
const compareWorstFirst = (a: PageResult, b: PageResult): number =>
  VERDICT_WORST_FIRST.indexOf(a.verdict) - VERDICT_WORST_FIRST.indexOf(b.verdict) ||
  (a.score ?? -1) - (b.score ?? -1);

const worstOf = (results: readonly PageResult[]): PageResult | null =>
  [...results].sort(compareWorstFirst)[0] ?? null;

export interface PageSummary {
  /** 最も悪いソースの結果。点・判定・課題数はすべてこの1件のもの。 */
  result: PageResult | null;
  compared: number;
  total: number;
}

export const summarizePage = (
  sourceResults: SourceResults | undefined,
  sources: readonly { id: string }[],
): PageSummary => ({
  result: worstOf(Object.values(sourceResults ?? {})),
  compared: sources.filter((source) => sourceResults?.[source.id]).length,
  total: sources.length,
});

export interface ProjectResultSummary {
  /** 計測済みページの平均。1ページも測っていなければ null。 */
  score: number | null;
  /** 最も悪い判定。結果が無ければ null。 */
  verdict: DiffVerdict | null;
  measured: number;
}

export const summarizeProject = (
  results: Record<string, SourceResults>,
  projectId: string,
): ProjectResultSummary => {
  const prefix = projectKeyPrefix(projectId);
  const pages = Object.entries(results)
    .filter(([key]) => key.startsWith(prefix))
    .flatMap(([, sources]) => worstOf(Object.values(sources)) ?? []);
  const scores = pages.flatMap((result) => (result.score === null ? [] : [result.score]));
  const total = scores.reduce((sum, score) => sum + score, 0);
  return {
    score: scores.length === 0 ? null : Math.round(total / scores.length),
    verdict: worstOf(pages)?.verdict ?? null,
    measured: scores.length,
  };
};

import type {
  CompareDesignResult,
  ConvergenceHistory,
  DesignToken,
  FigmaAuthState,
  Frame,
  IgnoreRegionConfigEntry,
  IgnoreRegionConfigFile,
  NodeInspection,
  Project,
} from "@figdiff/shared";

import type { OverlayScaleMode, OverlayViewMode } from "@/store/overlay-store";

/**
 * プラットフォーム非依存のコマンドインターフェース
 * Electron / Web それぞれのアダプターがこれを実装する
 */
export interface ProjectSummary {
  id: string;
  name: string;
  implementationUrl: string;
  pageCount: number;
  updatedAt: string;
}

export interface ProjectAdapter {
  list(): Promise<ProjectSummary[]>;
  load(projectId: string): Promise<Project>;
  save(project: Project): Promise<void>;
  delete(projectId: string): Promise<void>;
}

export interface OAuthAdapter {
  start(): Promise<void>;
  logout(): Promise<void>;
  status(): Promise<FigmaAuthState>;
  saveClient(clientId: string, clientSecret: string): Promise<void>;
  getClientId(): Promise<string | null>;
}

export interface PlatformAdapter {
  readonly figma: FigmaAdapter;
  readonly token: TokenAdapter;
  readonly file: FileAdapter;
  readonly project: ProjectAdapter;
  readonly oauth: OAuthAdapter;
  readonly ignoreRegion: IgnoreRegionAdapter | null;
}

export interface IgnoreRegionAdapter {
  list(projectId: string, frameName?: string): Promise<IgnoreRegionConfigEntry[]>;
  save(projectId: string, entry: IgnoreRegionConfigEntry): Promise<IgnoreRegionConfigFile>;
  delete(projectId: string, regionId: string): Promise<IgnoreRegionConfigFile>;
}

export interface FigmaAdapter {
  getFrames(fileKey: string): Promise<Frame[]>;
  getFrameImage(fileKey: string, nodeId: string, scale?: number): Promise<string>;
  getNodeDetail(fileKey: string, nodeId: string, depth?: number): Promise<NodeInspection>;
  getDesignTokens(fileKey: string, nodeId: string, depth?: number): Promise<DesignToken[]>;
}

export interface TokenAdapter {
  save(token: string): Promise<void>;
  get(): Promise<string | null>;
  has(): Promise<boolean>;
  delete(): Promise<void>;
}

export interface FileAdapter {
  readLocalImage(path: string): Promise<string>;
  captureUrlScreenshot(url: string, width: number, height: number): Promise<string>;
}

export interface ReportExportAdapter {
  save(result: CompareDesignResult, format: "markdown" | "json"): Promise<string | null>;
}

export type IssueReportCategory = "bug" | "usability" | "enhancement" | "docs";

export interface IssueReportInput {
  title: string;
  body: string;
  category?: IssueReportCategory;
}

export interface IssueReportPreview {
  draftId: string;
  repository: { owner: string; repo: string };
  title: string;
  body: string;
  labels: string[];
  maskedCount: number;
  duplicate: { status: "found"; issueNumber: number; issueUrl: string } | { status: "none" };
}

export interface IssueReportSubmitResult {
  issueUrl: string;
  issueNumber: number;
  deduped: boolean;
  maskedCount: number;
}

export interface IssueReportAdapter {
  prepare(input: IssueReportInput): Promise<IssueReportPreview>;
  submit(draftId: string): Promise<IssueReportSubmitResult>;
  discard(draftId: string): Promise<void>;
}

export interface FigmaNodeVerificationInput {
  fileKey: string;
  frameNodeId: string;
  targetNodeId: string;
  scale?: number;
}

export interface FigmaNodeVerificationSource {
  sourceVersion: string;
  frameNodeId: string;
  targetNodeId: string;
  targetNodeName: string;
  rootBox: { x: number; y: number; width: number; height: number };
  targetBox: { x: number; y: number; width: number; height: number };
  imageBase64: string;
  requestedScale: number;
}

export interface FigmaNodeVerificationAdapter {
  load(input: FigmaNodeVerificationInput): Promise<FigmaNodeVerificationSource>;
}

/**
 * Electron専用機能
 * Web版では利用不可 — 利用前に hasOverlay() で確認すること
 */
export interface OverlayAdapter {
  open(url: string): Promise<void>;
  close(): Promise<void>;
  updateOffset(offset: number, left?: number): Promise<void>;
  setOverlayImage(base64: string, opacity: number): Promise<void>;
  updateOpacity(opacity: number): Promise<void>;
  removeOverlay(): Promise<void>;
  captureScreenshot(): Promise<string>;
  onNavigated(callback: (url: string) => void): () => void;
  setMode(
    mode: OverlayViewMode,
    base64: string,
    opacity: number,
    splitPosition: number,
  ): Promise<void>;
  updateScale(scale: number, scaleMode: OverlayScaleMode): Promise<void>;
  updateSplitPosition(splitPosition: number): Promise<void>;
  toggleStart(intervalMs: number): Promise<void>;
  toggleStop(): Promise<void>;
}

/**
 * MCP サーバが積んだ収束履歴の読み取り。Electron 専用 —
 * 利用前に hasConvergenceHistory を確認すること。
 * Web 版はローカルの ~/.figdiff を読めんので原理的に提供できん。
 */
export interface ConvergenceAdapter {
  list(): Promise<ConvergenceHistory[]>;
  read(sourceKey: string): Promise<ConvergenceHistory | null>;
  /**
   * 記録が変わったことだけ伝える。中身は list() で取り直す。
   *
   * 履歴そのものを payload に載せんのは、読み取り経路を list() の1本に保つため。
   * main 側でも読んで結果を積む形にすると経路が2本になり、片方が失敗を握り潰して
   * 古い履歴を出したまま黙る状態が生まれる (実際にそうなっとった)。
   * 読むのが1本なら、失敗の伝わり方も1本で揃う。
   */
  onUpdated(callback: () => void): () => void;
}

export interface PlatformCapabilities {
  readonly hasOverlay: boolean;
  readonly hasConvergenceHistory: boolean;
  readonly hasLocalFileAccess: boolean;
  readonly hasSecureTokenStorage: boolean;
}

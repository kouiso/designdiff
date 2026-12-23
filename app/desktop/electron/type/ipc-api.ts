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
  ViewMode,
} from "@figdiff/shared";

export type OverlayViewMode = ViewMode;
export type OverlayScaleMode = "fit_width" | "actual_size";

// platform-adapter.ts の ProjectSummary と同一定義（レイヤー境界のため重複許容）
export interface ProjectSummary {
  id: string;
  name: string;
  implementationUrl: string;
  pageCount: number;
  updatedAt: string;
}

export interface ProjectAPI {
  list(): Promise<ProjectSummary[]>;
  load(projectId: string): Promise<Project>;
  save(project: Project): Promise<void>;
  delete(projectId: string): Promise<void>;
}

export interface ActiveSessionPayload {
  comparisonId: string;
  sourceKey: string;
  projectId?: string;
  implementationUrl?: string;
  designSource: string;
  designImagePath?: string;
  matchRate: number;
  status: "PASS" | "FAIL" | "UNCERTAIN" | "ERROR";
  updatedAt: number;
}

export interface ActiveSessionAPI {
  read(): Promise<ActiveSessionPayload | null>;
  readImage(imagePath: string): Promise<string | null>;
  onUpdated(callback: (session: ActiveSessionPayload) => void): () => void;
}

/**
 * MCP サーバが積んだ収束履歴を読む。読み取り専用。
 * デスクトップから書き換えられると、AI が実際に踏んだ反復と画面の反復がズレる。
 */
export interface ConvergenceAPI {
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

/**
 * Renderer プロセスから呼び出せる IPC API の型定義
 * contextBridge 経由で window.electronAPI として公開される
 */
export interface ElectronAPI {
  getFigmaFrames(fileKey: string): Promise<Frame[]>;
  getFigmaPageFrames(fileKey: string, pageNodeId: string): Promise<Frame[]>;
  getFigmaFrameImage(fileKey: string, nodeId: string, scale?: number): Promise<string>;
  getFigmaNodeDetail(fileKey: string, nodeId: string, depth?: number): Promise<NodeInspection>;
  getFigmaDesignTokens(fileKey: string, nodeId: string, depth?: number): Promise<DesignToken[]>;
  saveFigmaToken(token: string): Promise<void>;
  getFigmaToken(): Promise<string | null>;
  deleteFigmaToken(): Promise<void>;
  readLocalImage(path: string): Promise<string>;
  saveComparisonReport(request: {
    result: CompareDesignResult;
    format: "markdown" | "json";
  }): Promise<string | null>;
  getPathForFile(file: File): string;
  captureUrlScreenshot(url: string, width: number, height: number): Promise<string>;
  overlay: OverlayAPI;
  project: ProjectAPI;
  oauth: OAuthAPI;
  activeSession: ActiveSessionAPI;
  convergence: ConvergenceAPI;
  ignoreRegion: IgnoreRegionAPI;
  issueReport: IssueReportAPI;
  figmaNodeVerification: FigmaNodeVerificationAPI;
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

export interface FigmaNodeVerificationAPI {
  load(input: FigmaNodeVerificationInput): Promise<FigmaNodeVerificationSource>;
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

export interface IssueReportAPI {
  prepare(input: IssueReportInput): Promise<IssueReportPreview>;
  submit(draftId: string): Promise<IssueReportSubmitResult>;
  discard(draftId: string): Promise<void>;
}

export interface IgnoreRegionAPI {
  list(projectId: string, frameName?: string): Promise<IgnoreRegionConfigEntry[]>;
  save(projectId: string, entry: IgnoreRegionConfigEntry): Promise<IgnoreRegionConfigFile>;
  delete(projectId: string, regionId: string): Promise<IgnoreRegionConfigFile>;
}

export interface OAuthAPI {
  start(): Promise<void>;
  logout(): Promise<void>;
  status(): Promise<FigmaAuthState>;
  saveClient(clientId: string, clientSecret: string): Promise<void>;
  getClientId(): Promise<string | null>;
}

export interface OverlayAPI {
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

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

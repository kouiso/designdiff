import { useState } from "react";
import type { DragEvent } from "react";

import {
  ArrowRight,
  ExternalLink,
  FileImage,
  FolderPlus,
  Globe,
  ImagePlus,
  Plus,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { parseDesignInput } from "@figdiff/shared";
import type { DesignSource, ProjectPage } from "@figdiff/shared";

import type { Page } from "@/app";
import { VERDICT_TONE } from "@/component/compare/compare-score";
import { Input } from "@/component/ui/input";
import { ScoreRing } from "@/component/ui/score-ring";
import { StatusPill } from "@/component/ui/status-pill";
import { useCompareStore } from "@/store/compare-store";
import { pageResultKey, summarizePage, usePageResultStore } from "@/store/page-result-store";
import { generateId, useProjectListStore } from "@/store/project-list-store";
import { useProjectStore } from "@/store/project-store";
import { useSettingStore } from "@/store/setting-store";

interface ProjectViewProps {
  onNavigate: (page: Page) => void;
}

const sourceLabel = (source: DesignSource): string => {
  return source.type === "figma" ? source.figmaUrl : source.filePath;
};

interface PageHeaderProps {
  projectId: string;
  implementationUrl: string;
  page: ProjectPage;
  isFigmaConnected: boolean;
}

function PageHeader({ projectId, implementationUrl, page, isFigmaConnected }: PageHeaderProps) {
  const { t } = useTranslation();
  const sourceResults = usePageResultStore((s) => s.results[pageResultKey(projectId, page.id)]);
  const { result, compared, total } = summarizePage(sourceResults, page.designSources);
  const tone = result ? VERDICT_TONE[result.verdict] : undefined;

  return (
    <section
      data-testid="page-header"
      className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between"
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-token)",
        background: "var(--surface)",
        padding: 20,
      }}
    >
      <div className="min-w-0">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <StatusPill status={tone ?? "idle"} />
          <span
            className="fd-chip"
            style={{ background: "var(--cobalt-soft)", color: "var(--cobalt)" }}
          >
            {isFigmaConnected ? "Figma" : t("home.tokenRequired")}
          </span>
          <span className="fd-chip">
            <Globe size={13} />
            {implementationUrl}
            {page.path}
          </span>
        </div>
        <h1 className="truncate" style={{ fontSize: 28, fontWeight: 800, lineHeight: 1.1 }}>
          {page.name}
        </h1>
        <p className="mt-1" style={{ color: "var(--muted-fg)", fontSize: 13 }}>
          {total > 1
            ? t("tree.sourceCoverage", { total, compared })
            : t("projectView.sourceCount", { count: total })}
        </p>
      </div>
      <ScoreRing score={result?.score ?? null} tone={tone} size={80} stroke={7} />
    </section>
  );
}

export const ProjectView = ({ onNavigate }: ProjectViewProps) => {
  const { t } = useTranslation();
  const currentProject = useProjectListStore((s) => s.currentProject);
  const selectedPageId = useProjectListStore((s) => s.selectedPageId);
  const removePage = useProjectListStore((s) => s.removePage);
  const addDesignSource = useProjectListStore((s) => s.addDesignSource);
  const removeDesignSource = useProjectListStore((s) => s.removeDesignSource);
  const saveCurrentProject = useProjectListStore((s) => s.saveCurrentProject);
  const setAddingPage = useProjectListStore((s) => s.setAddingPage);
  const projectLoading = useProjectStore((s) => s.isLoading);
  const projectError = useProjectStore((s) => s.error);
  const figmaToken = useSettingStore((s) => s.figmaToken);
  const oauthState = useSettingStore((s) => s.oauthState);
  // 別ページ向けのスクリーンショットは比較に使わんので、読み込み済みとは見せん。
  const isScreenshotReady = useCompareStore(
    (s) =>
      !!s.screenshotImage &&
      (!s.screenshotOwner ||
        (!!currentProject &&
          !!selectedPageId &&
          s.screenshotOwner === pageResultKey(currentProject.id, selectedPageId))),
  );
  const setScreenshotImage = useCompareStore((s) => s.setScreenshotImage);

  const [newSourceLabel, setNewSourceLabel] = useState("");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [showAddSource, setShowAddSource] = useState(false);
  const [isDraggingSourceImage, setIsDraggingSourceImage] = useState(false);
  const [isDraggingScreenshot, setIsDraggingScreenshot] = useState(false);

  if (!currentProject) {
    return (
      <div className="flex h-full items-center justify-center" style={{ color: "var(--muted-fg)" }}>
        {t("projectView.noProject", "No project loaded")}
      </div>
    );
  }

  const selectedPage = currentProject.pages.find((p) => p.id === selectedPageId);
  const primarySource = selectedPage?.designSources[0] ?? null;
  const isFigmaConnected = oauthState.mode === "oauth" || oauthState.mode === "pat" || !!figmaToken;

  const handleAddSource = () => {
    if (!selectedPageId || !newSourceUrl.trim()) return;
    const url = newSourceUrl.trim();
    const label = newSourceLabel.trim() || url;

    let source: DesignSource;
    try {
      const parsed = parseDesignInput(url);
      if (parsed.type === "figma_url") {
        source = {
          type: "figma",
          id: generateId(),
          label,
          figmaUrl: url,
          fileKey: parsed.fileKey,
          nodeId: parsed.nodeId,
        };
      } else {
        source = {
          type: "local_image",
          id: generateId(),
          label,
          filePath: url,
        };
      }
    } catch {
      source = {
        type: "local_image",
        id: generateId(),
        label,
        filePath: url,
      };
    }

    addDesignSource(selectedPageId, source);
    setNewSourceLabel("");
    setNewSourceUrl("");
    setShowAddSource(false);
    saveCurrentProject();
  };

  const isImageFile = (file: File): boolean => {
    if (file.type.startsWith("image/")) return true;
    return /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file.name);
  };

  const handleSourceDragOver = (event: DragEvent<HTMLDivElement>) => {
    const hasFile = Array.from(event.dataTransfer.items).some((item) => item.kind === "file");
    if (!hasFile) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDraggingSourceImage(true);
  };

  const handleSourceDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingSourceImage(false);

    const file = Array.from(event.dataTransfer.files).find(isImageFile);
    if (!file) return;

    const path = window.electronAPI?.getPathForFile(file);
    if (!path) return;

    setNewSourceUrl(path);
    setNewSourceLabel((current) => current || file.name.replace(/\.[^.]+$/, ""));
  };

  const handleScreenshotDragOver = (event: DragEvent<HTMLDivElement>) => {
    const hasFile = Array.from(event.dataTransfer.items).some((item) => item.kind === "file");
    if (!hasFile) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDraggingScreenshot(true);
  };

  const handleScreenshotDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingScreenshot(false);

    const file = Array.from(event.dataTransfer.files).find(isImageFile);
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        const page =
          currentProject && selectedPageId
            ? { projectId: currentProject.id, pageId: selectedPageId }
            : undefined;
        setScreenshotImage(reader.result, page);
      }
    };
    reader.onerror = () => {
      useCompareStore.getState().setError(t("compare.loadFailed"));
    };
    reader.readAsDataURL(file);
  };

  const handleCompare = async (source: DesignSource) => {
    const inputUrl = source.type === "figma" ? source.figmaUrl : source.filePath;
    const target =
      currentProject && selectedPageId
        ? { projectId: currentProject.id, pageId: selectedPageId, sourceId: source.id }
        : null;
    // 追い越された読み込みは、画面を移さずに捨てる。
    if ((await useProjectStore.getState().loadDesign(inputUrl, target)) === false) return;
    const { frameImage } = useProjectStore.getState();
    if (frameImage) {
      useCompareStore.getState().setDesignImage(frameImage);
      onNavigate("compare");
    } else if (source.type === "figma") {
      onNavigate("project");
    }
  };

  return (
    <div className="flex h-full" style={{ background: "var(--bg)", color: "var(--fg)" }}>
      <main className="scroll min-w-0 flex-1 overflow-y-auto p-5">
        {selectedPage ? (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <PageHeader
              projectId={currentProject.id}
              implementationUrl={currentProject.implementationUrl}
              page={selectedPage}
              isFigmaConnected={isFigmaConnected}
            />

            <section
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-token)",
                background: "var(--surface)",
                padding: 20,
              }}
            >
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <h2 style={{ fontSize: 16, fontWeight: 760 }}>
                    {t("projectView.sources", "Design Sources")}
                  </h2>
                  <p style={{ color: "var(--muted-fg)", fontSize: 13 }}>
                    {primarySource
                      ? sourceLabel(primarySource)
                      : t("projectView.noSources", "No design sources yet")}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="fd-btn"
                    onClick={() => setShowAddSource(!showAddSource)}
                  >
                    <Plus size={15} />
                    {t("projectView.addSource", "Add Design Source")}
                  </button>
                  <button
                    type="button"
                    className="fd-btn ghost text-destructive"
                    onClick={() => {
                      removePage(selectedPage.id);
                      saveCurrentProject();
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>

              {showAddSource && (
                <div
                  className="mb-4 space-y-2"
                  onDragEnter={handleSourceDragOver}
                  onDragOver={handleSourceDragOver}
                  onDragLeave={() => setIsDraggingSourceImage(false)}
                  onDrop={handleSourceDrop}
                  style={{
                    border: `1px solid ${
                      isDraggingSourceImage ? "var(--cobalt)" : "var(--border)"
                    }`,
                    borderRadius: "var(--radius-sm-token)",
                    background: isDraggingSourceImage ? "var(--cobalt-soft)" : "var(--bg)",
                    padding: 12,
                  }}
                >
                  <Input
                    value={newSourceLabel}
                    onChange={(e) => setNewSourceLabel(e.target.value)}
                    placeholder={t("projectView.sourceLabel", "Label (e.g. PC Design, SP Design)")}
                  />
                  <Input
                    value={newSourceUrl}
                    onChange={(e) => setNewSourceUrl(e.target.value)}
                    placeholder={t("projectView.sourceUrl", "Figma URL or local image path")}
                  />
                  <div className="flex gap-2">
                    <button type="button" className="fd-btn primary" onClick={handleAddSource}>
                      {t("common.add", "Add")}
                    </button>
                    <button
                      type="button"
                      className="fd-btn ghost"
                      onClick={() => setShowAddSource(false)}
                    >
                      {t("common.cancel", "Cancel")}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-3 md:grid-cols-2">
                {selectedPage.designSources.map((source) => (
                  <article
                    key={source.id}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-sm-token)",
                      background: "var(--bg)",
                      padding: 12,
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="fd-pill"
                            style={{
                              background: "var(--cobalt-soft)",
                              color: "var(--cobalt)",
                            }}
                          >
                            {source.type === "figma" ? "Figma" : "Local"}
                          </span>
                          <h3 className="truncate" style={{ fontWeight: 720 }}>
                            {source.label}
                          </h3>
                        </div>
                        <p
                          className="mt-2 truncate"
                          style={{ color: "var(--muted-fg)", fontSize: 12 }}
                        >
                          {sourceLabel(source)}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="fd-icon-btn h-6 text-destructive"
                        onClick={() => {
                          removeDesignSource(selectedPage.id, source.id);
                          saveCurrentProject();
                        }}
                        aria-label={t("common.delete")}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="fd-btn mt-3 w-full justify-center"
                      onClick={() => handleCompare(source)}
                    >
                      <ExternalLink size={15} />
                      {t("projectView.compare", "Compare")}
                    </button>
                  </article>
                ))}

                {selectedPage.designSources.length === 0 && !showAddSource && (
                  <button
                    type="button"
                    className="flex flex-col items-center justify-center gap-2"
                    onClick={() => setShowAddSource(true)}
                    style={{
                      border: "1px dashed var(--border-strong)",
                      borderRadius: "var(--radius-sm-token)",
                      color: "var(--muted-fg)",
                      minHeight: 150,
                    }}
                  >
                    <FileImage size={28} />
                    {t("projectView.noSources", "No design sources yet")}
                  </button>
                )}
              </div>
            </section>

            <section
              className="grid gap-4 lg:grid-cols-[1fr_auto]"
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-token)",
                background: "var(--surface)",
                padding: 20,
              }}
            >
              <div
                onDragEnter={handleScreenshotDragOver}
                onDragOver={handleScreenshotDragOver}
                onDragLeave={() => setIsDraggingScreenshot(false)}
                onDrop={handleScreenshotDrop}
                style={{
                  border: `1px dashed ${
                    isDraggingScreenshot ? "var(--cobalt)" : "var(--border-strong)"
                  }`,
                  borderRadius: "var(--radius-sm-token)",
                  background: isDraggingScreenshot ? "var(--cobalt-soft)" : "var(--bg)",
                  minHeight: 170,
                  padding: 18,
                }}
              >
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <ImagePlus size={30} style={{ color: "var(--cobalt)" }} />
                  <h2 style={{ fontSize: 16, fontWeight: 760 }}>{t("compare.screenshotLabel")}</h2>
                  <p style={{ color: "var(--muted-fg)", fontSize: 13 }}>
                    {isScreenshotReady
                      ? t("compare.screenshotLoaded")
                      : t("compare.screenshotInstruction")}
                  </p>
                </div>
              </div>
              <div className="flex min-w-52 flex-col justify-between gap-3">
                {projectError && (
                  <div
                    style={{
                      border: "1px solid var(--diff)",
                      borderRadius: "var(--radius-sm-token)",
                      background: "var(--diff-soft)",
                      color: "var(--diff)",
                      padding: 10,
                      fontSize: 13,
                    }}
                  >
                    {projectError}
                  </div>
                )}
                <button
                  type="button"
                  className="fd-btn primary justify-center"
                  disabled={!primarySource || projectLoading}
                  onClick={() => {
                    if (primarySource) {
                      handleCompare(primarySource);
                    }
                  }}
                >
                  {t("project.startCompare")}
                  <ArrowRight size={16} />
                </button>
              </div>
            </section>
          </div>
        ) : currentProject.pages.length > 0 ? (
          <div
            className="flex h-full items-center justify-center"
            style={{ color: "var(--muted-fg)" }}
          >
            {t("projectView.selectPage")}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center">
            <div
              className="max-w-md text-center"
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-token)",
                background: "var(--surface)",
                padding: 32,
              }}
            >
              <FolderPlus className="mx-auto mb-3" size={44} style={{ color: "var(--faint-fg)" }} />
              <p className="mono mb-2 truncate" style={{ color: "var(--muted-fg)", fontSize: 12 }}>
                {currentProject.implementationUrl}
              </p>
              <h3 style={{ fontSize: 18, fontWeight: 760 }}>
                {t("projectView.emptyTitle", "Getting Started")}
              </h3>
              <p className="mt-2" style={{ color: "var(--muted-fg)", fontSize: 14 }}>
                {t(
                  "projectView.emptyDescription",
                  "Compare your Figma designs with the actual implementation in 3 steps",
                )}
              </p>
              <button
                type="button"
                className="fd-btn primary mt-6 w-full justify-center"
                onClick={() => setAddingPage(true)}
              >
                <Plus size={16} />
                {t("projectView.addFirstPage", "Add Your First Page")}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

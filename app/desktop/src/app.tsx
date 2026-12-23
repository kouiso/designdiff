import { useCallback, useEffect, useState } from "react";

import { ComparePage } from "./component/compare/compare-page";
import { ConvergencePage } from "./component/convergence/convergence-page";
import { EmptyWindow } from "./component/home/empty-window";
import { HomePage } from "./component/home/home-page";
import { Navigator } from "./component/layout/navigator";
import { OverlayTopBar } from "./component/layout/overlay-top-bar";
import { PageTabStrip } from "./component/layout/page-tab-strip";
import { TabBar } from "./component/layout/tab-bar";
import { LiveOverlayPage } from "./component/live-overlay/live-overlay-page";
import { ProjectPage } from "./component/project/project-page";
import { ProjectView } from "./component/project/project-view";
import { SettingsDialog } from "./component/setting/setting-dialog";
import { TokenRequiredDialog } from "./component/setting/token-required-dialog";
import { ErrorBoundary } from "./component/ui/error-boundary";
import { getOverlay } from "./lib/platform";
import { cn } from "./lib/util";
import { useOverlayStore } from "./store/overlay-store";
import { useProjectListStore } from "./store/project-list-store";
import { useSettingStore } from "./store/setting-store";
import { useTabStore } from "./store/tab-store";

export type Page = "home" | "project" | "compare" | "live_overlay" | "project_view" | "convergence";

/** NOTE: 設定は画面ではなく、今の画面の上に開く窓。 */
export type NavTarget = Page | "settings";

const QUICK_COMPARE_PROJECT_ID = "quick-compare";

export const App = () => {
  const [standalonePage, setStandalonePage] = useState<Page | null>(null);
  const loadSettings = useSettingStore((s) => s.loadSettings);
  const loadProjects = useProjectListStore((s) => s.loadProjects);
  const openProject = useProjectListStore((s) => s.openProject);
  const currentProjectId = useProjectListStore((s) => s.currentProject?.id ?? null);
  const activeTab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null);
  // WHY: 最後のタブを閉じた時は専用の案内を出し、ホームへは自分で移った時だけ出す。
  const [homeRequested, setHomeRequested] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createRequested, setCreateRequested] = useState(false);
  const isOverlayActive = useOverlayStore((s) => s.isOpen || s.isLoading);
  const hasTabs = useTabStore((s) => s.tabs.length > 0);
  const activeProjectId = activeTab?.projectId ?? null;

  const currentPage = activeTab?.page ?? standalonePage ?? "home";

  useEffect(() => {
    loadSettings();
    loadProjects();
  }, [loadSettings, loadProjects]);

  useEffect(() => {
    if (!activeProjectId || activeProjectId === QUICK_COMPARE_PROJECT_ID) return;
    if (currentProjectId === activeProjectId) return;

    openProject(activeProjectId);
  }, [activeProjectId, currentProjectId, openProject]);

  const handleNavigate = useCallback(
    (target: NavTarget) => {
      const leavingOverlay = currentPage === "live_overlay" && target !== "live_overlay";
      if (leavingOverlay) {
        useOverlayStore.getState().closeSite();
      }

      if (target === "settings") {
        setSettingsOpen(true);
        return;
      }

      if (target === "live_overlay") {
        setStandalonePage("live_overlay");
        useTabStore.getState().setActiveTab(null);
        return;
      }

      // 収束の記録はプロジェクト横断で見る。タブに紐づけると、
      // 対象が別プロジェクトのときに開けんようになる。
      if (target === "convergence") {
        setStandalonePage("convergence");
        useTabStore.getState().setActiveTab(null);
        return;
      }

      setStandalonePage(null);

      if (target === "home") {
        setHomeRequested(true);
        useTabStore.getState().setActiveTab(null);
        return;
      }
      if (activeTab) {
        useTabStore.getState().setTabPage(activeTab.id, target);
      }
    },
    [currentPage, activeTab],
  );

  useEffect(() => {
    if (activeTab) setHomeRequested(false);
  }, [activeTab]);

  useEffect(() => {
    if (activeTab && standalonePage) {
      if (standalonePage === "live_overlay") {
        useOverlayStore.getState().closeSite();
      }
      setStandalonePage(null);
    }
  }, [activeTab, standalonePage]);

  useEffect(() => {
    if (currentPage === "live_overlay" || !isOverlayActive) return;
    useOverlayStore.getState().closeSite();
  }, [currentPage, isOverlayActive]);

  useEffect(() => {
    if (currentPage === "live_overlay") return;
    getOverlay()
      .then((overlay) => overlay?.close())
      .catch(() => {
        // ページ遷移直後にネイティブビューが既に閉じている場合は無視する
      });
  }, [currentPage]);

  const showHome = !activeTab && !standalonePage;
  const showEmptyWindow = showHome && !hasTabs && !homeRequested;

  const handleCreateProject = () => {
    setCreateRequested(true);
    handleNavigate("home");
  };

  const isOverlayPage = !showHome && currentPage === "live_overlay";
  const isWorkspace = !showHome && (currentPage === "compare" || currentPage === "project_view");

  return (
    <ErrorBoundary>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <TabBar onNavigate={handleNavigate} />
        {showEmptyWindow ? (
          <main className="min-h-0 flex-1">
            <EmptyWindow onOpenProject={() => handleNavigate("home")} />
          </main>
        ) : (
          <div className={cn("flex min-h-0 flex-1", isOverlayPage && "flex-col")}>
            {isOverlayPage ? (
              <OverlayTopBar onNavigate={handleNavigate} />
            ) : (
              <Navigator
                currentPage={showHome ? "home" : currentPage}
                onNavigate={handleNavigate}
                onCreateProject={handleCreateProject}
              />
            )}
            <main
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
                showHome ? "p-6" : isWorkspace || currentPage === "live_overlay" ? "p-0" : "p-2",
              )}
            >
              {!showHome && currentPage === "project_view" && (
                <PageTabStrip currentPage={currentPage} onNavigate={handleNavigate} />
              )}
              <div className="min-h-0 flex-1">
                {showHome && (
                  <HomePage
                    onNavigate={handleNavigate}
                    createRequested={createRequested}
                    onCreateRequestHandled={() => setCreateRequested(false)}
                  />
                )}
                {!showHome && currentPage === "project_view" && (
                  <ProjectView onNavigate={handleNavigate} />
                )}
                {!showHome && currentPage === "project" && (
                  <ProjectPage onNavigate={handleNavigate} />
                )}
                {!showHome && currentPage === "compare" && (
                  <ComparePage
                    renderPageTabs={(trailing) => (
                      <PageTabStrip
                        currentPage="compare"
                        onNavigate={handleNavigate}
                        trailing={trailing}
                      />
                    )}
                  />
                )}
                {!showHome && currentPage === "live_overlay" && (
                  <LiveOverlayPage onNavigate={handleNavigate} />
                )}
                {!showHome && currentPage === "convergence" && <ConvergencePage />}
              </div>
            </main>
          </div>
        )}
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
        <TokenRequiredDialog />
      </div>
    </ErrorBoundary>
  );
};

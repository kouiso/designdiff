import { create } from "zustand";

import type { Project, ProjectPage, DesignSource } from "@figdiff/shared";

import { getPlatform } from "@/lib/platform";
import { usePageResultStore } from "@/store/page-result-store";
import { useTabStore } from "@/store/tab-store";

interface ProjectSummary {
  id: string;
  name: string;
  implementationUrl: string;
  pageCount: number;
  updatedAt: string;
}

interface ProjectListState {
  projects: ProjectSummary[];
  isLoading: boolean;
  error: string | null;

  currentProject: Project | null;
  selectedPageId: string | null;
  selectedSourceId: string | null;
  /** ページ追加フォームは本文のボタンからも開くので、ツリーの外でも持てる場所に置く。 */
  isAddingPage: boolean;

  loadProjects: () => Promise<void>;
  createProject: (name: string, implementationUrl: string) => Promise<Project>;
  openProject: (projectId: string) => Promise<void>;
  deleteProject: (projectId: string) => Promise<void>;
  saveCurrentProject: () => Promise<void>;

  addPage: (name: string, path: string) => void;
  removePage: (pageId: string) => void;
  selectPage: (pageId: string) => void;
  setAddingPage: (isAddingPage: boolean) => void;
  closePageTab: (pageId: string, shownPageId: string | null) => void;

  addDesignSource: (pageId: string, source: DesignSource) => void;
  removeDesignSource: (pageId: string, sourceId: string) => void;
  selectSource: (sourceId: string) => void;

  clearError: () => void;
  resetCurrent: () => void;
}

export const generateId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

let latestOpenProjectRequestId = 0;

export const useProjectListStore = create<ProjectListState>((set, get) => ({
  projects: [],
  isLoading: false,
  error: null,
  currentProject: null,
  selectedPageId: null,
  selectedSourceId: null,
  isAddingPage: false,

  loadProjects: async () => {
    set({ isLoading: true, error: null });
    try {
      const platform = await getPlatform();
      const projects = await platform.project.list();
      set({ projects, isLoading: false });
    } catch (e) {
      set({ error: String(e), isLoading: false });
    }
  },

  createProject: async (name, implementationUrl) => {
    const now = new Date().toISOString();
    const project: Project = {
      id: generateId(),
      name,
      implementationUrl,
      pages: [],
      createdAt: now,
      updatedAt: now,
    };
    try {
      const platform = await getPlatform();
      await platform.project.save(project);
      set({ currentProject: project });
      await get().loadProjects();
      return project;
    } catch (e) {
      set({ error: String(e) });
      throw e;
    }
  },

  openProject: async (projectId) => {
    const requestId = ++latestOpenProjectRequestId;
    set({ isLoading: true, error: null });
    try {
      const platform = await getPlatform();
      const project = await platform.project.load(projectId);
      if (requestId !== latestOpenProjectRequestId) return;

      const rememberedPageId = useTabStore
        .getState()
        .tabs.find((tab) => tab.projectId === projectId)?.activePageId;
      const nextPage =
        project.pages.find((page) => page.id === rememberedPageId) ?? project.pages[0];
      set({
        currentProject: project,
        selectedPageId: nextPage?.id ?? null,
        isAddingPage: false,
        selectedSourceId: null,
        isLoading: false,
      });
    } catch (e) {
      if (requestId !== latestOpenProjectRequestId) return;
      set({ error: String(e), isLoading: false });
    }
  },

  deleteProject: async (projectId) => {
    try {
      const platform = await getPlatform();
      await platform.project.delete(projectId);
      usePageResultStore.getState().invalidateProject(projectId);
      const { currentProject } = get();
      if (currentProject?.id === projectId) {
        set({ currentProject: null, selectedPageId: null, selectedSourceId: null });
      }
      await get().loadProjects();
    } catch (e) {
      set({ error: String(e) });
    }
  },

  saveCurrentProject: async () => {
    const { currentProject } = get();
    if (!currentProject) return;
    try {
      const updated = { ...currentProject, updatedAt: new Date().toISOString() };
      const platform = await getPlatform();
      await platform.project.save(updated);
      // 閉じたツリーは一覧のページ数を出すので、保存した内容に合わせる。
      const summary = {
        id: updated.id,
        name: updated.name,
        implementationUrl: updated.implementationUrl,
        pageCount: updated.pages.length,
        updatedAt: updated.updatedAt,
      };
      set({
        currentProject: updated,
        projects: get().projects.map((item) => (item.id === updated.id ? summary : item)),
      });
    } catch (e) {
      set({ error: String(e) });
    }
  },

  addPage: (name, path) => {
    const { currentProject } = get();
    if (!currentProject) return;
    const newPage: ProjectPage = {
      id: generateId(),
      name,
      path,
      designSources: [],
    };
    const updated = {
      ...currentProject,
      pages: [...currentProject.pages, newPage],
      updatedAt: new Date().toISOString(),
    };
    set({ currentProject: updated, selectedPageId: newPage.id });
  },

  removePage: (pageId) => {
    const { currentProject, selectedPageId } = get();
    if (!currentProject) return;
    const updated = {
      ...currentProject,
      pages: currentProject.pages.filter((p) => p.id !== pageId),
      updatedAt: new Date().toISOString(),
    };
    set({
      currentProject: updated,
      selectedPageId: selectedPageId === pageId ? (updated.pages[0]?.id ?? null) : selectedPageId,
    });
    usePageResultStore.getState().invalidatePage(currentProject.id, pageId);
  },

  selectPage: (pageId) => {
    set({ selectedPageId: pageId, selectedSourceId: null });
  },

  setAddingPage: (isAddingPage) => set({ isAddingPage }),

  closePageTab: (pageId, shownPageId) => {
    const { tabs, activeTabId } = useTabStore.getState();
    const tab = tabs.find((item) => item.id === activeTabId);
    const { selectedPageId } = get();
    if (!tab) return;
    const open = tab.openPageIds ?? [];
    const rest = open.filter((id) => id !== pageId);
    const isActive = pageId === selectedPageId || pageId === shownPageId;
    const neighbour = rest[Math.max(0, open.indexOf(pageId) - 1)] ?? null;
    const nextPageId = isActive ? neighbour : selectedPageId;
    // 選択を先に移す。逆順やと、選択中のまま外したタブが同期で開き直される。
    set({ selectedPageId: nextPageId, selectedSourceId: null });
    useTabStore.getState().setPageTabs(tab.id, rest, nextPageId);
  },

  addDesignSource: (pageId, source) => {
    const { currentProject } = get();
    if (!currentProject) return;
    const updated = {
      ...currentProject,
      pages: currentProject.pages.map((p) =>
        p.id === pageId ? { ...p, designSources: [...p.designSources, source] } : p,
      ),
      updatedAt: new Date().toISOString(),
    };
    set({ currentProject: updated });
  },

  removeDesignSource: (pageId, sourceId) => {
    const { currentProject } = get();
    if (!currentProject) return;
    const updated = {
      ...currentProject,
      pages: currentProject.pages.map((p) =>
        p.id === pageId
          ? { ...p, designSources: p.designSources.filter((s) => s.id !== sourceId) }
          : p,
      ),
      updatedAt: new Date().toISOString(),
    };
    set({ currentProject: updated });
    usePageResultStore
      .getState()
      .invalidateSource({ projectId: currentProject.id, pageId, sourceId });
  },

  selectSource: (sourceId) => {
    set({ selectedSourceId: sourceId });
  },

  clearError: () => set({ error: null }),

  resetCurrent: () => set({ currentProject: null, selectedPageId: null, selectedSourceId: null }),
}));

// ページがどこから選ばれても、開いているプロジェクトタブのページタブへ反映する。
// 削除されたページのタブもここで落とす。
const syncPageTabs = (): void => {
  const { currentProject, selectedPageId } = useProjectListStore.getState();
  const { tabs, activeTabId, setPageTabs } = useTabStore.getState();
  const tab = tabs.find((item) => item.id === activeTabId);
  if (!currentProject || tab?.projectId !== currentProject.id) return;

  const pageIds = new Set(currentProject.pages.map((page) => page.id));
  const previous = tab.openPageIds ?? [];
  const open = previous.filter((id) => pageIds.has(id));
  if (selectedPageId && pageIds.has(selectedPageId) && !open.includes(selectedPageId)) {
    open.push(selectedPageId);
  }
  const isSame =
    tab.activePageId === selectedPageId &&
    open.length === previous.length &&
    open.every((id, index) => id === previous[index]);
  if (!isSame) setPageTabs(tab.id, open, selectedPageId);
};

useProjectListStore.subscribe(syncPageTabs);
useTabStore.subscribe(syncPageTabs);

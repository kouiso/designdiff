import { useEffect, useRef, useState } from "react";

import { FolderPlus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Input } from "@/component/ui/input";
import { useProjectListStore } from "@/store/project-list-store";

export function AddPageForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const addPage = useProjectListStore((s) => s.addPage);
  const saveCurrentProject = useProjectListStore((s) => s.saveCurrentProject);
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  // 本文側のボタンから開いたときも、離れた場所に出たフォームへ入力を移す。
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const handleAdd = () => {
    if (!name.trim()) return;
    const rawPath = path.trim() || name.trim().toLowerCase().replace(/\s+/g, "-");
    addPage(name.trim(), rawPath.startsWith("/") ? rawPath : `/${rawPath}`);
    saveCurrentProject();
    onClose();
  };

  return (
    <div
      className="my-1 space-y-2"
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm-token)",
        background: "var(--bg)",
        padding: 8,
      }}
    >
      <Input
        ref={nameRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={t("projectView.pageName", "Page name")}
        className="h-8 text-xs"
      />
      <Input
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder={t("projectView.pagePath", "/path")}
        className="h-8 text-xs"
      />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="fd-btn primary flex-1 justify-center" onClick={handleAdd}>
          <FolderPlus size={14} />
          {t("common.add", "Add")}
        </button>
        <button type="button" className="fd-btn ghost" onClick={onClose}>
          {t("common.cancel", "Cancel")}
        </button>
      </div>
    </div>
  );
}

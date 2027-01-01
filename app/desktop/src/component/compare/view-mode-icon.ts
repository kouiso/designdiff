import { createLucideIcon } from "lucide-react";

// lucide の同名の絵は角の丸みと線の形がデザインと違うので、デザインの線をそのまま持つ。
export const SideBySideIcon = createLucideIcon("design-side-by-side", [
  ["path", { d: "M3 3h7v7H3z", key: "top-left" }],
  ["path", { d: "M14 3h7v7h-7z", key: "top-right" }],
  ["path", { d: "M14 14h7v7h-7z", key: "bottom-right" }],
  ["path", { d: "M3 14h7v7H3z", key: "bottom-left" }],
]);

export const SplitScreenIcon = createLucideIcon("design-split-screen", [
  ["path", { d: "M12 3v18", key: "divider" }],
  ["path", { d: "M3 6a3 3 0 0 0 3 3h2", key: "left" }],
  ["path", { d: "M21 6a3 3 0 0 1-3 3h-2", key: "right" }],
]);

export const DesignOnlyIcon = createLucideIcon("design-image", [
  ["path", { d: "M3 3h18v18H3z", key: "frame" }],
  ["path", { d: "M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z", key: "sun" }],
  ["path", { d: "M21 15l-5-5L5 21", key: "hill" }],
]);

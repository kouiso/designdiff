import type { ReactNode } from "react";

interface SetCardProps {
  title: string;
  description: string;
  children: ReactNode;
  /** NOTE: 右の操作だけでは収まらない入力や知らせを、行の下に出す。 */
  footer?: ReactNode;
}

export function SetCard({ title, description, children, footer }: SetCardProps) {
  return (
    <div
      className="border-t py-[18px] tracking-normal"
      style={{ borderColor: "var(--border)", lineHeight: "normal" }}
    >
      <div className="flex items-center gap-5">
        <div className="min-w-0 flex-1">
          <div data-testid="set-card-title" style={{ fontWeight: 700, fontSize: 14.5 }}>
            {title}
          </div>
          <div className="mt-0.5" style={{ color: "var(--faint-fg)", fontSize: 12.5 }}>
            {description}
          </div>
        </div>
        <div className="shrink-0">{children}</div>
      </div>
      {footer}
    </div>
  );
}

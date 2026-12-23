import { cn } from "@/lib/util";

interface LogoProps {
  size?: number;
  variant?: "mark" | "full";
  className?: string;
}

export function Logo({ size = 28, variant = "full", className }: LogoProps) {
  return (
    <span
      className={cn("inline-flex select-none items-center", className)}
      style={{ gap: size * 0.34 }}
    >
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <defs>
          <linearGradient
            id="figdiff-logo-gradient"
            x1="0"
            y1="0"
            x2="32"
            y2="32"
            gradientUnits="userSpaceOnUse"
          >
            <stop stopColor="var(--cobalt)" />
            <stop offset="1" stopColor="var(--cobalt-strong)" />
          </linearGradient>
        </defs>
        <rect
          x="3"
          y="3"
          width="18"
          height="18"
          rx="5.5"
          fill="var(--cobalt-soft)"
          stroke="var(--cobalt)"
          strokeWidth="2"
        />
        <rect
          x="11"
          y="11"
          width="18"
          height="18"
          rx="5.5"
          fill="var(--bg)"
          stroke="var(--cobalt-strong)"
          strokeWidth="2"
        />
        <path
          d="M11 16.5h5.5V21h-3.5a2 2 0 0 1-2-2v-2.5Z"
          fill="url(#figdiff-logo-gradient)"
          opacity="0.92"
        />
      </svg>
      {variant === "full" && (
        <span
          role="img"
          aria-label="FigDiff"
          style={{
            fontSize: size * 0.66,
            fontWeight: 800,
            letterSpacing: "-0.02em",
            lineHeight: 1,
            color: "var(--fg)",
          }}
        >
          Fig<span style={{ color: "var(--cobalt)" }}>Diff</span>
        </span>
      )}
    </span>
  );
}

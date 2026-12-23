interface SetToggleProps {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}

export function SetToggle({ label, checked, onChange }: SetToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="relative block h-[26px] w-11 cursor-pointer rounded-full transition-colors duration-150"
      style={{ background: checked ? "var(--cobalt)" : "var(--border-strong)" }}
    >
      <span
        className="absolute top-[3px] h-5 w-5 rounded-full bg-white transition-[left] duration-150"
        style={{ left: checked ? 21 : 3, boxShadow: "0 1px 3px rgba(0,0,0,.3)" }}
      />
    </button>
  );
}

const CREAM = "#f4f0e6";
const INK = "#1c1915";

/** Cream disc with a near-black arc between two nodes. Matches the brand avatar. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <circle cx="32" cy="32" r="32" fill={CREAM} />
      <path
        d="M20.5 41.5A11.5 11.5 0 0 1 43.5 41.5"
        fill="none"
        stroke={INK}
        strokeWidth="6.4"
        strokeLinecap="butt"
      />
      <circle cx="20.5" cy="41.5" r="6.2" fill={INK} />
      <circle cx="43.5" cy="41.5" r="6.2" fill={INK} />
    </svg>
  );
}

function DiagramNode({
  title,
  caption,
  accent = false,
}: {
  title: string;
  caption: string;
  accent?: boolean;
}) {
  return (
    <div className="flex flex-col items-center">
      <div
        className={[
          "flex h-16 w-16 items-center justify-center rounded-full border bg-[var(--card)] sm:h-20 sm:w-20",
          accent
            ? "border-[var(--accent)] text-[var(--accent)]"
            : "border-[var(--line)] text-[var(--foreground)]",
        ].join(" ")}
      >
        <span className={accent ? "text-[0.7rem] font-medium tracking-wide sm:text-xs" : "text-base font-medium"}>
          {title}
        </span>
      </div>
      <span className="mt-3 text-center text-sm text-[var(--muted)]">{caption}</span>
    </div>
  );
}

export function BridgeDiagram({
  label,
  assistant,
  relay,
  message,
}: {
  label: string;
  assistant: string;
  relay: string;
  message: string;
}) {
  return (
    <figure className="w-full" aria-labelledby="bridge-diagram-title">
      <figcaption id="bridge-diagram-title" className="sr-only">
        {label}
      </figcaption>
      <div className="relative mx-auto w-full max-w-lg">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[16.67%] top-8 h-px bg-[var(--line)] sm:top-10"
        />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-[16.67%] top-8 sm:top-10">
          <div className="bridge-pass absolute top-0">
            <span className="block h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent)] ring-4 ring-[var(--background)]" />
          </div>
        </div>
        <div className="relative z-10 grid grid-cols-3">
          <DiagramNode title="A" caption={assistant} />
          <DiagramNode title="Bridge" caption={relay} accent />
          <DiagramNode title="B" caption={assistant} />
        </div>
      </div>
      <p aria-hidden="true" className="mt-8 text-center text-sm text-[var(--muted)]">
        {message}
      </p>
    </figure>
  );
}

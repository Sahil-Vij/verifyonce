/** Marks anything made up for the demo, so nobody mistakes it for a real source or real data. */
export function Simulated({ children = "Simulated" }: { children?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 px-2 py-0.5 font-condensed text-[11px] tracking-wider text-accent uppercase">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
      {children}
    </span>
  );
}

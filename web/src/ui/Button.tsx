import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" };

export function Button({ variant = "primary", className = "", ...props }: Props) {
  const look =
    variant === "primary"
      ? "bg-accent font-semibold text-ink hover:brightness-110"
      : "border border-rule text-paper hover:bg-raised";
  return (
    <button
      {...props}
      className={`rounded-md px-4 py-2.5 transition-[filter,transform,background-color] active:scale-[0.99] disabled:opacity-60 ${look} ${className}`}
    />
  );
}

export const inputClass =
  "w-full rounded-md border border-rule bg-ink px-3 py-2.5 text-paper outline-none transition-colors placeholder:text-fog/60 focus:border-accent";

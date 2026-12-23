"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

interface StatusRefreshButtonProps {
  label?: string;
  pendingLabel?: string;
  variant?: "primary" | "secondary";
}

export function StatusRefreshButton({
  label = "Yenile",
  pendingLabel = "Yenileniyor…",
  variant = "secondary",
}: StatusRefreshButtonProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const handleRefresh = () => {
    startTransition(() => {
      router.refresh();
    });
  };

  const variantClasses =
    variant === "primary"
      ? "border border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)] hover:opacity-90"
      : "border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]";

  return (
    <button
      type="button"
      onClick={handleRefresh}
      disabled={isPending}
      aria-busy={isPending}
      className={`inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[2px] px-4 text-[12px] font-semibold tracking-[0.06em] transition-colors duration-[120ms] ease-out disabled:cursor-wait disabled:opacity-60 ${variantClasses}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={`h-4 w-4 shrink-0 ${isPending ? "animate-spin" : ""}`}
      >
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 3v6h-6" />
      </svg>
      <span>{isPending ? pendingLabel : label}</span>
    </button>
  );
}

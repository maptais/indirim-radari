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
      ? "border border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-on-solid)] hover:bg-[var(--accent-strong)]"
      : "border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]";

  return (
    <button
      type="button"
      onClick={handleRefresh}
      disabled={isPending}
      aria-busy={isPending}
      className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors disabled:cursor-wait disabled:opacity-70 ${variantClasses}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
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

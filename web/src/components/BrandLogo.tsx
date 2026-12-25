export function BrandMark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
    >
      {/* Dış radar halkası (sağ üst odak boşluklu 270° yay) */}
      <path
        d="M27.314 12.118A12 12 0 1 1 19.882 4.686"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="square"
      />
      {/* İç konsantrik odak halkası */}
      <circle
        cx="16"
        cy="16"
        r="6.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeOpacity="0.45"
      />
      {/* Radar tarama ekseni */}
      <line
        x1="16"
        y1="16"
        x2="24.2"
        y2="7.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {/* Merkez pivot noktası */}
      <circle cx="16" cy="16" r="1.65" fill="currentColor" />
      {/* İndirim odak noktası (#DC2626) */}
      <circle cx="24.5" cy="7.5" r="2.6" fill="var(--sale-red, #DC2626)" />
    </svg>
  );
}

export function BrandLogo() {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 sm:gap-2.5">
      <BrandMark className="h-[22px] w-[22px] shrink-0 text-[var(--text-primary)] sm:h-6 sm:w-6" />
      <span className="font-editorial whitespace-nowrap text-[14px] font-bold uppercase tracking-[0.11em] text-[var(--text-primary)] min-[400px]:text-[16px] sm:text-[19px] sm:tracking-[0.14em] lg:text-[21px]">
        İNDİRİM RADARI
      </span>
    </span>
  );
}

"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  loginWithEmailPassword,
  registerWithEmailPassword,
  requestPasswordReset,
} from "@/lib/account/client";
import { sanitizeInternalNextPath } from "@/lib/account/redirect";
import { useAccount } from "./AccountProvider";

interface AuthFormClientProps {
  mode: "login" | "register";
}

function PasswordVisibilityIcon({ visible }: { visible: boolean }) {
  if (visible) {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
      >
        <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
        <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
        <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
        <line x1="2" x2="22" y1="2" y2="22" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function AuthFormClient({ mode }: AuthFormClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { session, refreshAccount } = useAccount();

  const nextPath = sanitizeInternalNextPath(searchParams.get("next"), "/");
  const reason = searchParams.get("reason");

  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isResetMode, setIsResetMode] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const isRegister = mode === "register";

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setErrorMessage("Lütfen e-posta adresinizi girin.");
      return;
    }

    if (isResetMode && !isRegister) {
      setIsSubmitting(true);
      try {
        const res = await requestPasswordReset(trimmedEmail);
        if (!res.ok) {
          setErrorMessage(
            res.error ?? "Şifre sıfırlama bağlantısı gönderilemedi."
          );
          return;
        }
        setInfoMessage(
          res.data?.message ??
            "E-posta adresiniz kayıtlıysa şifre sıfırlama bağlantısı gönderildi."
        );
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (isRegister) {
      if (password.length < 8) {
        setErrorMessage("Şifreniz en az 8 karakter olmalıdır.");
        return;
      }
      if (password !== confirmPassword) {
        setErrorMessage("Girilen şifreler birbiriyle eşleşmiyor.");
        return;
      }
    } else if (password.length < 6) {
      setErrorMessage("Şifreniz en az 6 karakter olmalıdır.");
      return;
    }

    setIsSubmitting(true);
    try {
      if (isRegister) {
        const res = await registerWithEmailPassword({
          email: trimmedEmail,
          password,
          display_name: displayName.trim() || undefined,
        });

        if (!res.ok) {
          setErrorMessage(res.error ?? "Kayıt işlemi tamamlanamadı.");
          return;
        }

        if (res.data?.requiresEmailConfirmation) {
          setInfoMessage(
            "Kayıt isteğiniz alındı! E-posta adresinize doğrulama bağlantısı gönderildiyse bağlantıya tıklayarak profil kurulumuna geçebilirsiniz; zaten hesabınız varsa giriş yapabilirsiniz."
          );
          return;
        }

        await refreshAccount();
        router.replace("/onboarding");
        return;
      }

      const res = await loginWithEmailPassword({
        email: trimmedEmail,
        password,
      });

      if (!res.ok) {
        setErrorMessage(res.error ?? "Giriş yapılamadı.");
        return;
      }

      await refreshAccount();
      if (!res.data?.onboardingCompleted) {
        router.replace("/onboarding");
        return;
      }
      router.replace(nextPath);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="auth-heading"
      className="mx-auto w-full max-w-md space-y-7 py-4 sm:py-10"
    >
      <div className="space-y-2 border-b border-[var(--border-subtle)] pb-5">
        <h1
          id="auth-heading"
          className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] sm:text-[32px] sm:leading-10"
        >
          {isRegister
            ? "Hesap Oluştur"
            : isResetMode
              ? "Şifreni Sıfırla"
              : "Giriş Yap"}
        </h1>
        <p className="text-[13px] leading-[18px] text-[var(--text-muted)]">
          {isRegister
            ? "Beden, cinsiyet ve favori marka tercihlerini kaydet; beğendiğin indirimleri tüm cihazlarında takip et."
            : isResetMode
              ? "Kayıtlı e-posta adresini gir; hesabına güvenli bir şifre sıfırlama bağlantısı gönderelim."
              : "Kişiselleştirilmiş indirim akışına ve kaydettiğin ürünlere hemen ulaş."}
        </p>
      </div>

      {reason === "save" && !isRegister && !isResetMode ? (
        <div
          role="status"
          className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-[13px] leading-relaxed text-[var(--text-primary)]"
        >
          Ürünleri kaydetmek ve cihazlar arasında senkronize etmek için
          hesabınıza giriş yapın veya saniyeler içinde yeni hesap oluşturun.
        </div>
      ) : null}

      {!session.authConfigured ? (
        <div
          role="alert"
          className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-[13px] leading-relaxed text-[var(--text-primary)]"
        >
          Hesap servisi henüz yapılandırılmadı. Misafir olarak{" "}
          <Link href="/" className="font-semibold underline underline-offset-4">
            İndirim Akışını
          </Link>{" "}
          görüntülemeye devam edebilirsiniz.
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] p-4 text-[13px] text-[var(--status-failed-text)]"
        >
          {errorMessage}
        </div>
      ) : null}

      {infoMessage ? (
        <div
          role="status"
          className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-[13px] leading-relaxed text-[var(--text-primary)]"
        >
          {infoMessage}
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-6 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-6 sm:p-8"
      >
        {isRegister ? (
          <div className="space-y-1.5">
            <label
              htmlFor="auth-display-name"
              className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              Ad veya Takma Ad (İsteğe Bağlı)
            </label>
            <input
              id="auth-display-name"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Örn. Deniz"
              maxLength={80}
              autoComplete="name"
              className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent px-0 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-[120ms] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="auth-email"
            className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            E-posta Adresi
          </label>
          <input
            id="auth-email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="ornek@eposta.com"
            autoComplete="email"
            className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent px-0 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-[120ms] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
          />
        </div>

        {!isResetMode ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="auth-password"
                className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
              >
                Şifre
              </label>
              {!isRegister ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsResetMode(true);
                    setErrorMessage(null);
                    setInfoMessage(null);
                  }}
                  className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 transition-colors hover:text-[var(--text-primary)]"
                >
                  Şifremi Unuttum
                </button>
              ) : null}
            </div>
            <div className="relative flex items-center">
              <input
                id="auth-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={isRegister ? 8 : 6}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={isRegister ? "En az 8 karakter" : "Şifreniz"}
                autoComplete={isRegister ? "new-password" : "current-password"}
                className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent pl-0 pr-10 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-[120ms] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
              />
              <button
                type="button"
                aria-label={showPassword ? "Şifreyi gizle" : "Şifreyi göster"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-0 inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                <PasswordVisibilityIcon visible={showPassword} />
              </button>
            </div>
          </div>
        ) : null}

        {isRegister ? (
          <div className="space-y-1.5">
            <label
              htmlFor="auth-confirm-password"
              className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
            >
              Şifre Tekrar
            </label>
            <div className="relative flex items-center">
              <input
                id="auth-confirm-password"
                type={showConfirmPassword ? "text" : "password"}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Şifrenizi tekrar girin"
                autoComplete="new-password"
                className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent pl-0 pr-10 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-[120ms] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
              />
              <button
                type="button"
                aria-label={
                  showConfirmPassword
                    ? "Tekrar şifresini gizle"
                    : "Tekrar şifresini göster"
                }
                aria-pressed={showConfirmPassword}
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                className="absolute right-0 inline-flex h-9 w-9 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                <PasswordVisibilityIcon visible={showConfirmPassword} />
              </button>
            </div>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={isSubmitting || !session.authConfigured}
          className="mt-2 inline-flex h-12 w-full items-center justify-center rounded-[2px] bg-[var(--accent)] px-4 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--accent-on-solid)] transition-opacity duration-[120ms] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isSubmitting
            ? isRegister
              ? "Hesap oluşturuluyor…"
              : isResetMode
                ? "Bağlantı gönderiliyor…"
                : "Giriş yapılıyor…"
            : isRegister
              ? "Hesap Oluştur ve Kuruluma Geç"
              : isResetMode
                ? "Sıfırlama Bağlantısı Gönder"
                : "Giriş Yap"}
        </button>

        {isResetMode && !isRegister ? (
          <button
            type="button"
            onClick={() => {
              setIsResetMode(false);
              setErrorMessage(null);
              setInfoMessage(null);
            }}
            className="inline-flex h-10 w-full items-center justify-center rounded-[2px] border border-[var(--border-subtle)] text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
          >
            Giriş Ekranına Dön
          </button>
        ) : null}
      </form>

      <div className="flex flex-col items-center gap-3 text-center text-[13px] text-[var(--text-muted)]">
        {isRegister ? (
          <p>
            Zaten hesabın var mı?{" "}
            <Link
              href={
                nextPath !== "/"
                  ? `/login?next=${encodeURIComponent(nextPath)}`
                  : "/login"
              }
              className="font-medium text-[var(--text-primary)] underline underline-offset-4 hover:opacity-80"
            >
              Giriş Yap
            </Link>
          </p>
        ) : (
          <p>
            Henüz hesabın yok mu?{" "}
            <Link
              href="/register"
              className="font-medium text-[var(--text-primary)] underline underline-offset-4 hover:opacity-80"
            >
              Ücretsiz Hesap Oluştur
            </Link>
          </p>
        )}

        <Link
          href="/"
          className="text-[12px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
        >
          Misafir olarak İndirim Akışına dön
        </Link>
      </div>
    </section>
  );
}

"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  loginWithEmailPassword,
  registerWithEmailPassword,
} from "@/lib/account/client";
import { sanitizeInternalNextPath } from "@/lib/account/validation";
import { useAccount } from "./AccountProvider";

interface AuthFormClientProps {
  mode: "login" | "register";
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
      className="mx-auto w-full max-w-md space-y-5 py-2 sm:py-6"
    >
      <div className="space-y-2 text-center">
        <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--accent-text)]">
          Kişisel Hesap · Cihazlar Arası Senkronizasyon
        </div>
        <h1
          id="auth-heading"
          className="text-2xl font-bold tracking-tight text-[var(--text-primary)]"
        >
          {isRegister ? "Ücretsiz Hesap Oluştur" : "Hesabına Giriş Yap"}
        </h1>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          {isRegister
            ? "Beden, cinsiyet ve favori marka tercihlerini kaydet; beğendiğin indirimleri tüm cihazlarında takip et."
            : "Kişiselleştirilmiş indirim akışına ve kaydettiğin ürünlere hemen ulaş."}
        </p>
      </div>

      {reason === "save" && !isRegister ? (
        <div
          role="status"
          className="rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/70 p-4 text-sm text-[var(--accent-text)]"
        >
          Ürünleri kaydetmek ve cihazlar arasında senkronize etmek için
          hesabınıza giriş yapın veya saniyeler içinde yeni hesap oluşturun.
        </div>
      ) : null}

      {!session.authConfigured ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--critical-border)]/50 bg-[var(--critical-bg)] p-4 text-sm text-[var(--critical-text)]"
        >
          Supabase Auth ortam değişkenleri henüz yapılandırılmadı. Misafir
          olarak{" "}
          <Link href="/" className="font-semibold underline">
            İndirim Akışını
          </Link>{" "}
          görüntülemeye devam edebilirsiniz.
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-failed-border)]/60 bg-[var(--status-failed-bg)] p-4 text-sm text-[var(--status-failed-text)]"
        >
          {errorMessage}
        </div>
      ) : null}

      {infoMessage ? (
        <div
          role="status"
          className="rounded-2xl border border-[var(--discount-border)]/55 bg-[var(--discount-bg)] p-4 text-sm text-[var(--discount-text)]"
        >
          {infoMessage}
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6"
      >
        {isRegister ? (
          <div className="space-y-1.5">
            <label
              htmlFor="auth-display-name"
              className="block text-xs font-semibold text-[var(--text-secondary)]"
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
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="auth-email"
            className="block text-xs font-semibold text-[var(--text-secondary)]"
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
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="auth-password"
            className="block text-xs font-semibold text-[var(--text-secondary)]"
          >
            Şifre
          </label>
          <input
            id="auth-password"
            type="password"
            required
            minLength={isRegister ? 8 : 6}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={isRegister ? "En az 8 karakter" : "Şifreniz"}
            autoComplete={isRegister ? "new-password" : "current-password"}
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>

        {isRegister ? (
          <div className="space-y-1.5">
            <label
              htmlFor="auth-confirm-password"
              className="block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Şifre Tekrar
            </label>
            <input
              id="auth-confirm-password"
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Şifrenizi tekrar girin"
              autoComplete="new-password"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
          </div>
        ) : null}

        <button
          type="submit"
          disabled={isSubmitting || !session.authConfigured}
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSubmitting
            ? isRegister
              ? "Hesap oluşturuluyor…"
              : "Giriş yapılıyor…"
            : isRegister
              ? "Hesap Oluştur ve Kuruluma Geç"
              : "Giriş Yap"}
        </button>
      </form>

      <div className="flex flex-col items-center gap-2 text-center text-sm text-[var(--text-secondary)]">
        {isRegister ? (
          <p>
            Zaten hesabın var mı?{" "}
            <Link
              href={
                nextPath !== "/"
                  ? `/login?next=${encodeURIComponent(nextPath)}`
                  : "/login"
              }
              className="font-semibold text-[var(--accent-text)] underline underline-offset-2 hover:text-[var(--text-primary)]"
            >
              Giriş Yap
            </Link>
          </p>
        ) : (
          <p>
            Henüz hesabın yok mu?{" "}
            <Link
              href="/register"
              className="font-semibold text-[var(--accent-text)] underline underline-offset-2 hover:text-[var(--text-primary)]"
            >
              Ücretsiz Hesap Oluştur
            </Link>
          </p>
        )}

        <Link
          href="/"
          className="inline-flex min-h-[44px] items-center justify-center px-3 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          Misafir olarak İndirim Akışına dön
        </Link>
      </div>
    </section>
  );
}

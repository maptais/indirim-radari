import type { CatalogProduct } from "../catalog/types";
import {
  GUEST_ACCOUNT_STATE,
  type AccountSessionState,
  type ProfileUpdatePayload,
  type UserProfile,
} from "./types";

export interface ApiActionResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

const NO_STORE_INIT: RequestInit = {
  cache: "no-store",
  credentials: "same-origin",
};

async function safeParseJson(
  response: Response
): Promise<Record<string, unknown>> {
  try {
    const parsed = (await response.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export async function fetchAccountSession(): Promise<AccountSessionState> {
  try {
    const response = await fetch("/api/account/me", {
      ...NO_STORE_INIT,
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return { ...GUEST_ACCOUNT_STATE, savedProductIds: [] };
    }
    const body = (await response.json()) as Partial<AccountSessionState>;
    return {
      authenticated: body.authenticated === true,
      authConfigured: body.authConfigured !== false,
      user: body.user ?? null,
      profile: body.profile ?? null,
      savedProductIds: Array.isArray(body.savedProductIds)
        ? body.savedProductIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return { ...GUEST_ACCOUNT_STATE, savedProductIds: [] };
  }
}

export async function loginWithEmailPassword(payload: {
  email: string;
  password: string;
}): Promise<
  ApiActionResult<{ onboardingCompleted: boolean; email: string | null }>
> {
  try {
    const response = await fetch("/api/auth/login", {
      ...NO_STORE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Giriş yapılamadı. E-posta ve şifrenizi kontrol edin.",
      };
    }
    return {
      ok: true,
      status: response.status,
      data: {
        onboardingCompleted: body.onboardingCompleted === true,
        email: typeof body.email === "string" ? body.email : null,
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edin.",
    };
  }
}

export async function registerWithEmailPassword(payload: {
  email: string;
  password: string;
  display_name?: string;
}): Promise<
  ApiActionResult<{
    requiresEmailConfirmation: boolean;
    onboardingCompleted: boolean;
  }>
> {
  try {
    const response = await fetch("/api/auth/register", {
      ...NO_STORE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Hesap oluşturulamadı. Bilgilerinizi kontrol edip tekrar deneyin.",
      };
    }
    return {
      ok: true,
      status: response.status,
      data: {
        requiresEmailConfirmation: body.requiresEmailConfirmation === true,
        onboardingCompleted: body.onboardingCompleted === true,
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edin.",
    };
  }
}

export async function logoutAccount(): Promise<ApiActionResult<{ ok: true }>> {
  try {
    const response = await fetch("/api/auth/logout", {
      ...NO_STORE_INIT,
      method: "POST",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: "Çıkış yapılamadı. Lütfen tekrar deneyin.",
      };
    }
    return { ok: true, status: response.status, data: { ok: true } };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Sunucuya bağlanılamadı.",
    };
  }
}

export async function requestPasswordReset(
  email: string
): Promise<ApiActionResult<{ message: string }>> {
  try {
    const response = await fetch("/api/auth/reset-password", {
      ...NO_STORE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ email }),
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Şifre sıfırlama bağlantısı gönderilemedi. Lütfen tekrar deneyin.",
      };
    }
    return {
      ok: true,
      status: response.status,
      data: {
        message:
          typeof body.message === "string"
            ? body.message
            : "E-posta adresiniz kayıtlıysa şifre sıfırlama bağlantısı gönderildi.",
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edin.",
    };
  }
}

export async function updateUserProfile(
  payload: ProfileUpdatePayload
): Promise<ApiActionResult<{ profile: UserProfile; pushSynced: boolean }>> {
  try {
    const response = await fetch("/api/account/profile", {
      ...NO_STORE_INIT,
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Profil tercihleri kaydedilemedi.",
      };
    }
    return {
      ok: true,
      status: response.status,
      data: {
        profile: body.profile as UserProfile,
        pushSynced: body.pushSynced === true,
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Profil kaydedilirken ağ hatası oluştu.",
    };
  }
}

export async function fetchSavedProductsList(): Promise<
  ApiActionResult<{ savedProductIds: string[]; items: CatalogProduct[] }>
> {
  try {
    const response = await fetch("/api/saved", {
      ...NO_STORE_INIT,
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Kaydedilen ürünler alınamadı.",
      };
    }
    return {
      ok: true,
      status: response.status,
      data: {
        savedProductIds: Array.isArray(body.savedProductIds)
          ? (body.savedProductIds as string[])
          : [],
        items: Array.isArray(body.items) ? (body.items as CatalogProduct[]) : [],
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Kaydedilen ürünler yüklenirken ağ hatası oluştu.",
    };
  }
}

export async function saveProductBookmark(
  productId: string
): Promise<ApiActionResult<{ productId: string }>> {
  try {
    const response = await fetch("/api/saved", {
      ...NO_STORE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ product_id: productId }),
    });
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string" ? body.error : "Ürün kaydedilemedi.",
      };
    }
    return { ok: true, status: response.status, data: { productId } };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Ürün kaydedilirken ağ hatası oluştu.",
    };
  }
}

export async function removeProductBookmark(
  productId: string
): Promise<ApiActionResult<{ productId: string }>> {
  try {
    const response = await fetch(
      `/api/saved/${encodeURIComponent(productId)}`,
      {
        ...NO_STORE_INIT,
        method: "DELETE",
        headers: { Accept: "application/json" },
      }
    );
    const body = await safeParseJson(response);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          typeof body.error === "string"
            ? body.error
            : "Ürün kaydedilenlerden kaldırılamadı.",
      };
    }
    return { ok: true, status: response.status, data: { productId } };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "İşlem sırasında ağ hatası oluştu.",
    };
  }
}

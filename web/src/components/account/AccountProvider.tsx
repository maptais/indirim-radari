"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  fetchAccountSession,
  logoutAccount,
  removeProductBookmark,
  saveProductBookmark,
} from "@/lib/account/client";
import {
  GUEST_ACCOUNT_STATE,
  type AccountSessionState,
  type UserProfile,
} from "@/lib/account/types";

interface ToggleSaveResult {
  ok: boolean;
  requiresAuth?: boolean;
  saved?: boolean;
  error?: string;
}

interface AccountContextValue {
  session: AccountSessionState;
  isLoading: boolean;
  savedIdSet: ReadonlySet<string>;
  savingIds: ReadonlySet<string>;
  refreshAccount: () => Promise<AccountSessionState>;
  setProfileLocal: (profile: UserProfile) => void;
  toggleSavedProduct: (productId: string) => Promise<ToggleSaveResult>;
  signOut: () => Promise<boolean>;
}

const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AccountSessionState>({
    ...GUEST_ACCOUNT_STATE,
    savedProductIds: [],
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [savingIds, setSavingIds] = useState<Set<string>>(() => new Set());

  const refreshAccount = useCallback(async (): Promise<AccountSessionState> => {
    const next = await fetchAccountSession();
    setSession(next);
    setIsLoading(false);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const next = await fetchAccountSession();
      if (!cancelled) {
        setSession(next);
        setIsLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const setProfileLocal = useCallback((profile: UserProfile) => {
    setSession((prev) => ({
      ...prev,
      profile,
    }));
  }, []);

  const savedIdSet = useMemo(
    () => new Set(session.savedProductIds),
    [session.savedProductIds]
  );

  const toggleSavedProduct = useCallback(
    async (productId: string): Promise<ToggleSaveResult> => {
      if (!session.authenticated) {
        return { ok: false, requiresAuth: true };
      }
      if (savingIds.has(productId)) {
        return { ok: true, saved: savedIdSet.has(productId) };
      }

      const wasSaved = savedIdSet.has(productId);
      setSavingIds((prev) => {
        const next = new Set(prev);
        next.add(productId);
        return next;
      });

      // İyimser (optimistic) güncelleme
      setSession((prev) => {
        const nextIds = wasSaved
          ? prev.savedProductIds.filter((id) => id !== productId)
          : [productId, ...prev.savedProductIds.filter((id) => id !== productId)];
        return { ...prev, savedProductIds: nextIds };
      });

      try {
        const res = wasSaved
          ? await removeProductBookmark(productId)
          : await saveProductBookmark(productId);

        if (!res.ok) {
          // Hata durumunda önceki duruma geri al
          setSession((prev) => {
            const revertedIds = wasSaved
              ? [productId, ...prev.savedProductIds.filter((id) => id !== productId)]
              : prev.savedProductIds.filter((id) => id !== productId);
            return { ...prev, savedProductIds: revertedIds };
          });
          return {
            ok: false,
            requiresAuth: res.status === 401,
            error: res.error,
          };
        }

        return { ok: true, saved: !wasSaved };
      } finally {
        setSavingIds((prev) => {
          const next = new Set(prev);
          next.delete(productId);
          return next;
        });
      }
    },
    [savedIdSet, savingIds, session.authenticated]
  );

  const signOut = useCallback(async (): Promise<boolean> => {
    const res = await logoutAccount();
    if (res.ok) {
      setSession({
        ...GUEST_ACCOUNT_STATE,
        authConfigured: session.authConfigured,
        savedProductIds: [],
      });
      return true;
    }
    return false;
  }, [session.authConfigured]);

  const value = useMemo<AccountContextValue>(
    () => ({
      session,
      isLoading,
      savedIdSet,
      savingIds,
      refreshAccount,
      setProfileLocal,
      toggleSavedProduct,
      signOut,
    }),
    [
      session,
      isLoading,
      savedIdSet,
      savingIds,
      refreshAccount,
      setProfileLocal,
      toggleSavedProduct,
      signOut,
    ]
  );

  return (
    <AccountContext.Provider value={value}>{children}</AccountContext.Provider>
  );
}

export function useAccount(): AccountContextValue {
  const ctx = useContext(AccountContext);
  if (!ctx) {
    throw new Error("useAccount yalnızca AccountProvider içinde kullanılabilir.");
  }
  return ctx;
}

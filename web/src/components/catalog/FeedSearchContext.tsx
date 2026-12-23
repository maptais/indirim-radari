"use client";

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface FeedSearchContextValue {
  searchQuery: string;
  setSearchQuery: (value: string) => void;
}

const FeedSearchContext = createContext<FeedSearchContextValue | null>(null);

export function FeedSearchProvider({ children }: { children: ReactNode }) {
  const [searchQuery, setSearchQuery] = useState<string>("");

  const value = useMemo(
    () => ({ searchQuery, setSearchQuery }),
    [searchQuery]
  );

  return (
    <FeedSearchContext.Provider value={value}>
      {children}
    </FeedSearchContext.Provider>
  );
}

export function useFeedSearch(): FeedSearchContextValue {
  const ctx = useContext(FeedSearchContext);
  if (!ctx) {
    throw new Error(
      "useFeedSearch yalnızca FeedSearchProvider içinde kullanılabilir."
    );
  }
  return ctx;
}

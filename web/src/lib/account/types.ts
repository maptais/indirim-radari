import type { AdultGender, BrandSlug } from "../brands";
import {
  mergeCategorizedSizes,
  TOP_CLOTHING_SIZES,
  type CategorizedSizePreferences,
} from "../sizes";

export const PROFILE_GENDERS = ["men", "women", "unisex"] as const;
export type ProfileGender = (typeof PROFILE_GENDERS)[number];

export const PROFILE_GENDER_LABELS: Readonly<Record<ProfileGender, string>> = {
  men: "Erkek",
  women: "Kadın",
  unisex: "Hepsi / Unisex",
};

export const PROFILE_GENDER_DESCRIPTIONS: Readonly<
  Record<ProfileGender, string>
> = {
  men: "Erkek ve Unisex ürünleri öne çıkarır.",
  women: "Kadın ve Unisex ürünleri öne çıkarır.",
  unisex: "Kadın, Erkek ve Unisex tüm yetişkin ürünleri gösterir.",
};

/** Onboarding üst giyim bedenleri (XS–XXL) */
export const ONBOARDING_CLOTHING_SIZES = TOP_CLOTHING_SIZES;

/** `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz. */
export const USER_PROFILE_COLUMNS =
  "user_id,display_name,gender,clothing_sizes,outerwear_sizes,pants_sizes,shoe_sizes,favorite_brands,onboarding_completed,updated_at";

export const SAVED_PRODUCT_COLUMNS = "user_id,product_id,created_at";

export interface RawUserProfileRow {
  user_id: string;
  display_name: string | null;
  gender: string;
  clothing_sizes: string[] | null;
  outerwear_sizes?: string[] | null;
  pants_sizes?: string[] | null;
  shoe_sizes: string[] | null;
  favorite_brands: string[] | null;
  onboarding_completed: boolean;
  updated_at: string;
}

export interface UserProfile {
  userId: string;
  displayName: string;
  gender: ProfileGender;
  clothingSizes: string[];
  outerwearSizes: string[];
  pantsSizes: string[];
  shoeSizes: string[];
  favoriteBrands: BrandSlug[];
  onboardingCompleted: boolean;
  updatedAt: string;
}

export interface AccountUserSummary {
  id: string;
  email: string | null;
}

export interface AccountSessionState {
  authenticated: boolean;
  authConfigured: boolean;
  user: AccountUserSummary | null;
  profile: UserProfile | null;
  savedProductIds: string[];
}

export const GUEST_ACCOUNT_STATE: Readonly<AccountSessionState> = Object.freeze(
  {
    authenticated: false,
    authConfigured: true,
    user: null,
    profile: null,
    savedProductIds: [],
  }
);

export interface ProfileUpdatePayload {
  display_name?: string;
  gender: ProfileGender;
  clothing_sizes: string[];
  outerwear_sizes?: string[];
  pants_sizes?: string[];
  shoe_sizes: string[];
  favorite_brands: BrandSlug[];
  onboarding_completed?: boolean;
  sync_push_preferences?: boolean;
}

/**
 * Profil cinsiyet tercihini katalog & bildirim eşleşme kuralına dönüştürür:
 * - `men` -> `["men", "unisex"]`
 * - `women` -> `["women", "unisex"]`
 * - `unisex` -> `["men", "women", "unisex"]`
 */
export function mapProfileGenderToAdultGenders(
  gender: ProfileGender
): AdultGender[] {
  if (gender === "men") {
    return ["men", "unisex"];
  }
  if (gender === "women") {
    return ["women", "unisex"];
  }
  return ["men", "women", "unisex"];
}

export function mapProfileGenderToPushChoice(
  gender: ProfileGender
): "all" | "men" | "women" {
  if (gender === "men") return "men";
  if (gender === "women") return "women";
  return "all";
}

export function getProfileCategorizedSizes(
  profile: UserProfile
): CategorizedSizePreferences {
  return {
    clothingSizes: profile.clothingSizes,
    outerwearSizes: profile.outerwearSizes,
    pantsSizes: profile.pantsSizes,
    shoeSizes: profile.shoeSizes,
  };
}

export function getCombinedProfileSizes(profile: UserProfile): string[] {
  return mergeCategorizedSizes(getProfileCategorizedSizes(profile), 50);
}

export function formatProfileSummaryLabel(profile: UserProfile): string {
  const parts: string[] = [PROFILE_GENDER_LABELS[profile.gender]];
  const allSizes = getCombinedProfileSizes(profile);
  if (allSizes.length > 0) {
    const preview = allSizes.slice(0, 3).join(", ");
    parts.push(
      allSizes.length > 3 ? `${preview} +${allSizes.length - 3}` : preview
    );
  }
  return parts.join(" · ");
}

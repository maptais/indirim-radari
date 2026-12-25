import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { hashOwnerToken } from "./auth";
import {
  SUBSCRIPTION_AUTH_COLUMNS,
  SUBSCRIPTION_DELIVERY_COLUMNS,
  SUBSCRIPTION_PUBLIC_COLUMNS,
  type AdultGender,
  type BrandSlug,
} from "./constants";

export type DeactivatedReason =
  | "user_unsubscribed"
  | "http_404"
  | "http_410"
  | "manual";

/** İstemciye güvenle dönebilecek abonelik özeti (endpoint, p256dh, auth ve hash HARİÇ). */
export interface PublicSubscriptionSummary {
  id: string;
  genders: AdultGender[];
  sizes: string[];
  clothing_sizes?: string[];
  outerwear_sizes?: string[];
  pants_sizes?: string[];
  shoe_sizes?: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
  notify_saved_price_drop?: boolean;
  notify_saved_reminder?: boolean;
  is_active: boolean;
  last_test_push_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionAuthRecord extends PublicSubscriptionSummary {
  owner_token_hash: string;
  user_id: string | null;
}

export interface SubscriptionDeliveryRecord {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  owner_token_hash: string;
  user_id: string | null;
  is_active: boolean;
  last_test_push_at: string | null;
}

export interface CreateSubscriptionRowInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  owner_token_hash: string;
  user_id?: string | null;
  genders: AdultGender[];
  sizes: string[];
  clothing_sizes?: string[];
  outerwear_sizes?: string[];
  pants_sizes?: string[];
  shoe_sizes?: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
  notify_saved_price_drop?: boolean;
  notify_saved_reminder?: boolean;
}

export interface UpdateSubscriptionPreferencesInput {
  user_id?: string | null;
  genders?: AdultGender[];
  sizes?: string[];
  clothing_sizes?: string[];
  outerwear_sizes?: string[];
  pants_sizes?: string[];
  shoe_sizes?: string[];
  brands?: BrandSlug[];
  min_discount?: number;
  notify_price_drop?: boolean;
  notify_critical_stock?: boolean;
  notify_saved_price_drop?: boolean;
  notify_saved_reminder?: boolean;
}

export interface ReactivateSubscriptionInput extends UpdateSubscriptionPreferencesInput {
  p256dh: string;
  auth: string;
  owner_token_hash?: string;
}

export interface PushSubscriptionRepository {
  findAuthById(id: string): Promise<SubscriptionAuthRecord | null>;
  findAuthByEndpoint(endpoint: string): Promise<SubscriptionAuthRecord | null>;
  findAuthByOwnerTokenHash(ownerTokenHash: string): Promise<SubscriptionAuthRecord | null>;
  findDeliveryById(id: string): Promise<SubscriptionDeliveryRecord | null>;
  findDeliveryByOwnerTokenHash(ownerTokenHash: string): Promise<SubscriptionDeliveryRecord | null>;
  insertSubscription(input: CreateSubscriptionRowInput): Promise<PublicSubscriptionSummary>;
  reactivateSubscription(
    id: string,
    input: ReactivateSubscriptionInput
  ): Promise<PublicSubscriptionSummary>;
  updatePreferences(
    id: string,
    patch: UpdateSubscriptionPreferencesInput
  ): Promise<PublicSubscriptionSummary | null>;
  deactivate(id: string, reason: DeactivatedReason): Promise<boolean>;
  claimTestPushCooldown(
    id: string,
    nowIso: string,
    cooldownCutoffIso: string
  ): Promise<boolean>;
  unlinkUserByOwnerTokenHash(
    ownerTokenHash: string,
    userId: string
  ): Promise<boolean>;
  markTestPushSent(id: string, sentAtIso: string): Promise<void>;
}

export function toPublicSubscriptionSummary(
  row: SubscriptionAuthRecord | PublicSubscriptionSummary
): PublicSubscriptionSummary {
  return {
    id: row.id,
    genders: row.genders,
    sizes: row.sizes,
    clothing_sizes: row.clothing_sizes ?? [],
    outerwear_sizes: row.outerwear_sizes ?? [],
    pants_sizes: row.pants_sizes ?? [],
    shoe_sizes: row.shoe_sizes ?? [],
    brands: row.brands,
    min_discount: row.min_discount,
    notify_price_drop: row.notify_price_drop,
    notify_critical_stock: row.notify_critical_stock,
    notify_saved_price_drop: row.notify_saved_price_drop ?? row.notify_price_drop ?? true,
    notify_saved_reminder: row.notify_saved_reminder ?? true,
    is_active: row.is_active,
    last_test_push_at: row.last_test_push_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

let cachedServiceClient: SupabaseClient | null = null;

function getSupabaseServiceClient(): SupabaseClient {
  if (cachedServiceClient) {
    return cachedServiceClient;
  }
  const url = (
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ""
  ).trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Sunucu yapılandırması eksik: SUPABASE_URL ve SUPABASE_SERVICE_ROLE_KEY tanımlanmalıdır."
    );
  }

  cachedServiceClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return cachedServiceClient;
}

export class SupabasePushRepository implements PushSubscriptionRepository {
  private readonly client: SupabaseClient;

  constructor(client?: SupabaseClient) {
    this.client = client ?? getSupabaseServiceClient();
  }

  async findAuthById(id: string): Promise<SubscriptionAuthRecord | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .select(SUBSCRIPTION_AUTH_COLUMNS)
      .eq("id", id)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_READ_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as SubscriptionAuthRecord | null) ?? null;
  }

  async findAuthByEndpoint(endpoint: string): Promise<SubscriptionAuthRecord | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .select(SUBSCRIPTION_AUTH_COLUMNS)
      .eq("endpoint", endpoint)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_READ_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as SubscriptionAuthRecord | null) ?? null;
  }

  async findAuthByOwnerTokenHash(
    ownerTokenHash: string
  ): Promise<SubscriptionAuthRecord | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .select(SUBSCRIPTION_AUTH_COLUMNS)
      .eq("owner_token_hash", ownerTokenHash)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_READ_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as SubscriptionAuthRecord | null) ?? null;
  }

  async findDeliveryById(id: string): Promise<SubscriptionDeliveryRecord | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .select(SUBSCRIPTION_DELIVERY_COLUMNS)
      .eq("id", id)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_READ_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as SubscriptionDeliveryRecord | null) ?? null;
  }

  async findDeliveryByOwnerTokenHash(
    ownerTokenHash: string
  ): Promise<SubscriptionDeliveryRecord | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .select(SUBSCRIPTION_DELIVERY_COLUMNS)
      .eq("owner_token_hash", ownerTokenHash)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_READ_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as SubscriptionDeliveryRecord | null) ?? null;
  }

  async insertSubscription(
    input: CreateSubscriptionRowInput
  ): Promise<PublicSubscriptionSummary> {
    const insertPayload: Record<string, unknown> = {
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      owner_token_hash: input.owner_token_hash,
      genders: input.genders,
      sizes: input.sizes,
      clothing_sizes: input.clothing_sizes ?? [],
      outerwear_sizes: input.outerwear_sizes ?? [],
      pants_sizes: input.pants_sizes ?? [],
      shoe_sizes: input.shoe_sizes ?? [],
      brands: input.brands,
      min_discount: input.min_discount,
      notify_price_drop: input.notify_price_drop,
      notify_critical_stock: input.notify_critical_stock,
      notify_saved_price_drop: input.notify_saved_price_drop ?? input.notify_price_drop ?? true,
      notify_saved_reminder: input.notify_saved_reminder ?? true,
      is_active: true,
      deactivated_reason: null,
    };
    if (input.user_id !== undefined) {
      insertPayload.user_id = input.user_id;
    }

    const { data, error } = await this.client
      .from("push_subscriptions")
      .insert(insertPayload)
      .select(SUBSCRIPTION_PUBLIC_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(`DB_INSERT_ERROR:${error?.code ?? "UNKNOWN"}`);
    }
    return data as PublicSubscriptionSummary;
  }

  async reactivateSubscription(
    id: string,
    input: ReactivateSubscriptionInput
  ): Promise<PublicSubscriptionSummary> {
    const updatePayload: Record<string, unknown> = {
      p256dh: input.p256dh,
      auth: input.auth,
      is_active: true,
      deactivated_reason: null,
    };
    if (input.owner_token_hash !== undefined) {
      updatePayload.owner_token_hash = input.owner_token_hash;
    }
    if (input.user_id !== undefined) {
      updatePayload.user_id = input.user_id;
    }
    if (input.genders !== undefined) updatePayload.genders = input.genders;
    if (input.sizes !== undefined) updatePayload.sizes = input.sizes;
    if (input.clothing_sizes !== undefined) {
      updatePayload.clothing_sizes = input.clothing_sizes;
    }
    if (input.outerwear_sizes !== undefined) {
      updatePayload.outerwear_sizes = input.outerwear_sizes;
    }
    if (input.pants_sizes !== undefined) {
      updatePayload.pants_sizes = input.pants_sizes;
    }
    if (input.shoe_sizes !== undefined) {
      updatePayload.shoe_sizes = input.shoe_sizes;
    }
    if (input.brands !== undefined) updatePayload.brands = input.brands;
    if (input.min_discount !== undefined) {
      updatePayload.min_discount = input.min_discount;
    }
    if (input.notify_price_drop !== undefined) {
      updatePayload.notify_price_drop = input.notify_price_drop;
    }
    if (input.notify_critical_stock !== undefined) {
      updatePayload.notify_critical_stock = input.notify_critical_stock;
    }
    if (input.notify_saved_price_drop !== undefined) {
      updatePayload.notify_saved_price_drop = input.notify_saved_price_drop;
    }
    if (input.notify_saved_reminder !== undefined) {
      updatePayload.notify_saved_reminder = input.notify_saved_reminder;
    }

    const { data, error } = await this.client
      .from("push_subscriptions")
      .update(updatePayload)
      .eq("id", id)
      .select(SUBSCRIPTION_PUBLIC_COLUMNS)
      .single();

    if (error || !data) {
      throw new Error(`DB_UPDATE_ERROR:${error?.code ?? "UNKNOWN"}`);
    }
    return data as PublicSubscriptionSummary;
  }

  async updatePreferences(
    id: string,
    patch: UpdateSubscriptionPreferencesInput
  ): Promise<PublicSubscriptionSummary | null> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .update(patch)
      .eq("id", id)
      .select(SUBSCRIPTION_PUBLIC_COLUMNS)
      .maybeSingle();

    if (error) {
      throw new Error(`DB_UPDATE_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return (data as PublicSubscriptionSummary | null) ?? null;
  }

  async deactivate(id: string, reason: DeactivatedReason): Promise<boolean> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .update({
        is_active: false,
        deactivated_reason: reason,
        user_id: null,
      })
      .eq("id", id)
      .select("id")
      .maybeSingle();

    if (error) {
      throw new Error(`DB_UPDATE_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return Boolean(data);
  }

  /**
   * Test push soğuma penceresini `sender.send()` ÖNCESİNDE atomik koşullu UPDATE ile kilitler.
   * Eşzamanlı TOCTOU yarışlarını ve 502 başarısız gönderim tekrarlarını kapatır.
   */
  async claimTestPushCooldown(
    id: string,
    nowIso: string,
    cooldownCutoffIso: string
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .update({ last_test_push_at: nowIso })
      .eq("id", id)
      .eq("is_active", true)
      .or(`last_test_push_at.is.null,last_test_push_at.lte.${cooldownCutoffIso}`)
      .select("id")
      .maybeSingle();

    if (error) {
      throw new Error(`DB_UPDATE_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return Boolean(data);
  }

  async unlinkUserByOwnerTokenHash(
    ownerTokenHash: string,
    userId: string
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from("push_subscriptions")
      .update({ user_id: null })
      .eq("owner_token_hash", ownerTokenHash)
      .eq("user_id", userId)
      .select("id");

    if (error) {
      throw new Error(`DB_UPDATE_ERROR:${error.code ?? "UNKNOWN"}`);
    }
    return Array.isArray(data) && data.length > 0;
  }

  async markTestPushSent(id: string, sentAtIso: string): Promise<void> {
    const { error } = await this.client
      .from("push_subscriptions")
      .update({ last_test_push_at: sentAtIso })
      .eq("id", id);

    if (error) {
      throw new Error(`DB_UPDATE_ERROR:${error.code ?? "UNKNOWN"}`);
    }
  }
}

/**
 * Çıkış (`POST /api/auth/logout`) sırasında cihazdaki `ir_push_owner` çerezine bağlı
 * aboneliğin çıkış yapan kullanıcıyla olan `user_id` bağını koparır.
 */
export async function unlinkPushSubscriptionForUserByToken(
  rawOwnerToken: string,
  userId: string
): Promise<boolean> {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ""
  ).trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!url || !serviceRoleKey || !rawOwnerToken || !userId) {
    return false;
  }

  try {
    const repo = new SupabasePushRepository(getSupabaseServiceClient());
    return await repo.unlinkUserByOwnerTokenHash(
      hashOwnerToken(rawOwnerToken),
      userId
    );
  } catch {
    return false;
  }
}

/**
 * Giriş yapmış kullanıcının bağlı aktif Web Push aboneliklerini profilindeki
 * cinsiyet, beden ve favori marka tercihleriyle uyumlu hale getirir.
 * Sunucu hizmet anahtarı yoksa veya bağlı abonelik yoksa sessizce `false` döner.
 */
export async function syncLinkedPushSubscriptionsForUser(
  userId: string,
  preferences: {
    genders: AdultGender[];
    sizes: string[];
    clothing_sizes?: string[];
    outerwear_sizes?: string[];
    pants_sizes?: string[];
    shoe_sizes?: string[];
    brands: BrandSlug[];
  }
): Promise<boolean> {
  const url = (
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ""
  ).trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!url || !serviceRoleKey) {
    return false;
  }

  try {
    const client = getSupabaseServiceClient();
    const updatePayload: Record<string, unknown> = {
      genders: preferences.genders,
      sizes: preferences.sizes,
      brands: preferences.brands,
    };
    if (preferences.clothing_sizes !== undefined) {
      updatePayload.clothing_sizes = preferences.clothing_sizes;
    }
    if (preferences.outerwear_sizes !== undefined) {
      updatePayload.outerwear_sizes = preferences.outerwear_sizes;
    }
    if (preferences.pants_sizes !== undefined) {
      updatePayload.pants_sizes = preferences.pants_sizes;
    }
    if (preferences.shoe_sizes !== undefined) {
      updatePayload.shoe_sizes = preferences.shoe_sizes;
    }

    const { data, error } = await client
      .from("push_subscriptions")
      .update(updatePayload)
      .eq("user_id", userId)
      .eq("is_active", true)
      .select("id");

    if (error) {
      return false;
    }
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

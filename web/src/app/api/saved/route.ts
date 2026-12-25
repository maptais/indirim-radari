import { connection, NextResponse } from "next/server";
import { SAVED_PRODUCT_COLUMNS } from "@/lib/account/types";
import { savedProductMutationSchema } from "@/lib/account/validation";
import { sanitizeCatalogProduct } from "@/lib/catalog/sanitize";
import {
  PRODUCT_CARD_COLUMNS,
  type CatalogProduct,
  type RawProductRow,
} from "@/lib/catalog/types";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(): Promise<NextResponse> {
  await connection();
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Hesap servisi yapılandırılmadı." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json(
      { error: "Kaydedilen ürünlerinizi görmek için giriş yapmalısınız." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const { data: savedRows, error: savedError } = await supabase
    .from("saved_products")
    .select(SAVED_PRODUCT_COLUMNS)
    .eq("user_id", authData.user.id)
    .order("created_at", { ascending: false });

  if (savedError) {
    return NextResponse.json(
      { error: "Kaydedilen ürünler alınamadı." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const orderedIds = (savedRows ?? [])
    .map((row) => (row as { product_id?: string }).product_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  if (orderedIds.length === 0) {
    return NextResponse.json(
      { savedProductIds: [], items: [] },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  const { data: productRows, error: productError } = await supabase
    .from("products")
    .select(PRODUCT_CARD_COLUMNS)
    .eq("is_active", true)
    .in("id", orderedIds);

  if (productError) {
    return NextResponse.json(
      { error: "Kaydedilen ürün detayları yüklenemedi." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const productById = new Map<string, CatalogProduct>();
  for (const row of (productRows ?? []) as unknown as RawProductRow[]) {
    const sanitized = sanitizeCatalogProduct(row);
    if (sanitized) {
      productById.set(sanitized.id, sanitized);
    }
  }

  const items: CatalogProduct[] = [];
  for (const id of orderedIds) {
    const matched = productById.get(id);
    if (matched) {
      items.push(matched);
    }
  }

  return NextResponse.json(
    {
      savedProductIds: orderedIds,
      items,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Hesap servisi yapılandırılmadı." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json(
      { error: "Ürün kaydetmek için hesabınıza giriş yapın." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Geçersiz JSON istek gövdesi." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = savedProductMutationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Geçersiz ürün kimliği.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  // Kaydedildiği andaki güncel fiyatı (`saved_price`) ürün tablosundan oku
  const { data: productRow } = await supabase
    .from("products")
    .select("id,current_price")
    .eq("id", parsed.data.product_id)
    .maybeSingle();

  const rawCurrentPrice = (productRow as { current_price?: number | string } | null)
    ?.current_price;
  const savedPrice =
    rawCurrentPrice !== undefined &&
    rawCurrentPrice !== null &&
    Number.isFinite(Number(rawCurrentPrice)) &&
    Number(rawCurrentPrice) > 0
      ? Number(rawCurrentPrice)
      : null;

  const { error } = await supabase.from("saved_products").upsert(
    {
      user_id: authData.user.id,
      product_id: parsed.data.product_id,
      ...(savedPrice !== null ? { saved_price: savedPrice } : {}),
    },
    { onConflict: "user_id,product_id", ignoreDuplicates: true }
  );

  if (error) {
    return NextResponse.json(
      { error: "Ürün kaydedilemedi. Lütfen tekrar deneyin." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    { ok: true, product_id: parsed.data.product_id },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}

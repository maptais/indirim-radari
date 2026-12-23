import { NextResponse } from "next/server";
import { isValidAccountUuid } from "@/lib/account/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

type RouteContext = {
  params: Promise<{ productId: string }>;
};

export async function DELETE(
  _request: Request,
  context: RouteContext
): Promise<NextResponse> {
  const { productId } = await context.params;

  if (!isValidAccountUuid(productId)) {
    return NextResponse.json(
      { error: "Geçersiz ürün kimliği." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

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
      { error: "Bu işlem için giriş yapmalısınız." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const { error } = await supabase
    .from("saved_products")
    .delete()
    .eq("user_id", authData.user.id)
    .eq("product_id", productId);

  if (error) {
    return NextResponse.json(
      { error: "Ürün kaydedilenlerden kaldırılamadı." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    { ok: true, product_id: productId },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

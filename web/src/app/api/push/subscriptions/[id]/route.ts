import {
  handleDeleteSubscription,
  handleGetSubscription,
  handlePatchSubscription,
} from "@/lib/push/handlers";
import { getAuthenticatedUser } from "@/lib/supabase/server";

type RouteContext = {
  params: Promise<{ id: string }>;
};

const authDeps = {
  getAuthenticatedUserId: async () => (await getAuthenticatedUser())?.id ?? null,
};

export async function GET(
  request: Request,
  context: RouteContext
): Promise<Response> {
  const { id } = await context.params;
  return handleGetSubscription(request, undefined, id);
}

export async function PATCH(
  request: Request,
  context: RouteContext
): Promise<Response> {
  const { id } = await context.params;
  return handlePatchSubscription(request, authDeps, id);
}

export async function DELETE(
  request: Request,
  context: RouteContext
): Promise<Response> {
  const { id } = await context.params;
  return handleDeleteSubscription(request, undefined, id);
}

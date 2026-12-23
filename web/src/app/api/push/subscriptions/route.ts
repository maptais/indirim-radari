import {
  handleCreateSubscription,
  handleDeleteSubscription,
  handleGetSubscription,
  handlePatchSubscription,
} from "@/lib/push/handlers";
import { getAuthenticatedUser } from "@/lib/supabase/server";

const authDeps = {
  getAuthenticatedUserId: async () => (await getAuthenticatedUser())?.id ?? null,
};

export async function GET(request: Request): Promise<Response> {
  return handleGetSubscription(request, authDeps);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateSubscription(request, authDeps);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchSubscription(request, authDeps);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteSubscription(request, authDeps);
}

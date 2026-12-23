import { handleTestPush } from "@/lib/push/handlers";
import { getAuthenticatedUser } from "@/lib/supabase/server";

const authDeps = {
  getAuthenticatedUserId: async () => (await getAuthenticatedUser())?.id ?? null,
};

export async function POST(request: Request): Promise<Response> {
  return handleTestPush(request, authDeps);
}

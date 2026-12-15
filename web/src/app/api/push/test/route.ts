import { handleTestPush } from "@/lib/push/handlers";

export async function POST(request: Request): Promise<Response> {
  return handleTestPush(request);
}

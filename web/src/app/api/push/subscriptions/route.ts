import {
  handleCreateSubscription,
  handleDeleteSubscription,
  handleGetSubscription,
  handlePatchSubscription,
} from "@/lib/push/handlers";

export async function GET(request: Request): Promise<Response> {
  return handleGetSubscription(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateSubscription(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return handlePatchSubscription(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteSubscription(request);
}

import { sendNotification } from "web-push";

export interface WebPushTarget {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface WebPushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  type: "test" | "price_drop" | "critical_stock";
  brand?: string;
  event_id?: string;
}

export interface WebPushSendResult {
  ok: boolean;
  statusCode: number;
  errorCode?: string;
}

export interface WebPushSender {
  send(
    target: WebPushTarget,
    payload: WebPushNotificationPayload
  ): Promise<WebPushSendResult>;
}

function resolveVapidConfig(): {
  publicKey: string;
  privateKey: string;
  subject: string;
} {
  const publicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY ?? "").trim();
  const subject = (
    process.env.VAPID_CLAIMS_SUB ??
    process.env.VAPID_SUBJECT ??
    ""
  ).trim();

  if (!publicKey || !privateKey || !subject) {
    throw new Error(
      "VAPID yapılandırması eksik: NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY ve VAPID_CLAIMS_SUB tanımlanmalıdır."
    );
  }
  return { publicKey, privateKey, subject };
}

export class VapidWebPushSender implements WebPushSender {
  async send(
    target: WebPushTarget,
    payload: WebPushNotificationPayload
  ): Promise<WebPushSendResult> {
    const { publicKey, privateKey, subject } = resolveVapidConfig();

    try {
      const response = await sendNotification(
        target,
        JSON.stringify(payload),
        {
          TTL: 60 * 5,
          urgency: "high",
          vapidDetails: {
            subject,
            publicKey,
            privateKey,
          },
        }
      );
      return {
        ok: true,
        statusCode: response.statusCode || 201,
      };
    } catch (err: unknown) {
      const statusCode =
        typeof err === "object" &&
        err !== null &&
        "statusCode" in err &&
        typeof (err as { statusCode?: unknown }).statusCode === "number"
          ? (err as { statusCode: number }).statusCode
          : 502;

      return {
        ok: false,
        statusCode,
        errorCode:
          statusCode === 404
            ? "HTTP_404"
            : statusCode === 410
              ? "HTTP_410"
              : `HTTP_${statusCode}`,
      };
    }
  }
}

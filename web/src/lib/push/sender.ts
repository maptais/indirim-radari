import dns from "node:dns";
import { sendNotification } from "web-push";
import { isPrivateOrReservedIp, isValidPushEndpoint } from "./validation";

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

export type DnsLookupAllFn = (
  hostname: string
) => Promise<Array<{ address: string; family?: number }>>;

export type SendNotificationFn = typeof sendNotification;

export interface VapidWebPushSenderOptions {
  dnsLookup?: DnsLookupAllFn;
  sendNotificationFn?: SendNotificationFn;
}

const defaultDnsLookupAll: DnsLookupAllFn = async (hostname) => {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
};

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
  private readonly dnsLookup: DnsLookupAllFn;
  private readonly sendNotificationFn: SendNotificationFn;

  constructor(options: VapidWebPushSenderOptions = {}) {
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookupAll;
    this.sendNotificationFn = options.sendNotificationFn ?? sendNotification;
  }

  async send(
    target: WebPushTarget,
    payload: WebPushNotificationPayload
  ): Promise<WebPushSendResult> {
    // 1. Gönderim öncesi endpoint tekrar doğrulaması (allowlist + HTTPS + port + kontrol karakteri)
    if (!isValidPushEndpoint(target.endpoint)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_PUSH_ENDPOINT",
      };
    }

    // 2. DNS çözümlemesi ile özel/loopback/link-local/metadata/reserved IP reddi (DNS rebinding & SSRF koruması)
    let hostname: string;
    try {
      hostname = new URL(target.endpoint.trim()).hostname;
    } catch {
      return {
        ok: false,
        statusCode: 400,
        errorCode: "INVALID_PUSH_ENDPOINT",
      };
    }

    let resolved: Array<{ address: string; family?: number }>;
    try {
      resolved = await this.dnsLookup(hostname);
    } catch {
      return {
        ok: false,
        statusCode: 502,
        errorCode: "DNS_RESOLUTION_FAILED",
      };
    }

    if (!Array.isArray(resolved) || resolved.length === 0) {
      return {
        ok: false,
        statusCode: 502,
        errorCode: "DNS_RESOLUTION_FAILED",
      };
    }

    for (const record of resolved) {
      if (!record?.address || isPrivateOrReservedIp(record.address)) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: "SSRF_BLOCKED_IP",
        };
      }
    }

    const { publicKey, privateKey, subject } = resolveVapidConfig();

    try {
      const response = await this.sendNotificationFn(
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

"""SSRF korumalı, `curl_cffi` TLS taklitli ve opsiyonel Playwright yedekli ortak HTTP istemcisi."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import email.utils
import ipaddress
import json
import logging
import os
import random
import re
import shutil
import socket
import tempfile
import time
from typing import Any
from urllib.parse import urlencode, urljoin, urlsplit, urlunsplit

import certifi
import httpcore
import httpx

try:
    from curl_cffi import CurlOpt
    from curl_cffi import requests as cffi_requests
    from curl_cffi.requests.exceptions import RequestException as CffiRequestException

    _HAS_CURL_CFFI = True
except ImportError:  # pragma: no cover - yalnızca bağımlılık yoksa
    CurlOpt = None  # type: ignore[assignment]
    cffi_requests = None  # type: ignore[assignment]
    CffiRequestException = Exception  # type: ignore[assignment,misc]
    _HAS_CURL_CFFI = False

from scraper.budget import BudgetExhaustedError, SoftBudgetTimer

logger = logging.getLogger("indirim_radari.http_client")

RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 500, 502, 503, 504})
REDIRECT_STATUS_CODES: frozenset[int] = frozenset({301, 302, 303, 307, 308})
_SENSITIVE_REDIRECT_HEADERS: frozenset[str] = frozenset(
    {"authorization", "proxy-authorization", "cookie"}
)
_CONTROL_OR_SPACE_RE = re.compile(r"[\s\x00-\x1f\x7f]")

DEFAULT_BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

DEFAULT_TR_DOCUMENT_HEADERS: dict[str, str] = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
    "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}

DEFAULT_TR_JSON_HEADERS: dict[str, str] = {
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
}

_PLAYWRIGHT_BLOCKED_RESOURCE_TYPES: frozenset[str] = frozenset(
    {"image", "media", "font", "stylesheet"}
)


class SSRFBlockedError(ValueError):
    """URL izinli alan adları veya `https://` şema politikasını ihlal ettiğinde yükseltilir."""


class AntiBotChallengeError(RuntimeError):
    """Hedef kaynak CAPTCHA / anti-bot doğrulama geçidiyle korunduğunda yükseltilir."""

    def __init__(self, provider: str, url: str, status_code: int) -> None:
        self.provider = provider
        self.url = sanitize_url_for_log(url)
        self.status_code = status_code
        super().__init__(
            f"Anti-bot / CAPTCHA doğrulama engeli ({provider}, HTTP {status_code}): {self.url}"
        )


class JsonDecodeContextError(json.JSONDecodeError):
    """JSON ayrıştırma hatasına HTTP status, Content-Type ve gövde özetini ekler."""

    def __init__(
        self,
        original: json.JSONDecodeError,
        *,
        status_code: int,
        content_type: str,
        url: str,
        body_preview: str,
    ) -> None:
        self.status_code = status_code
        self.content_type = content_type
        self.url = sanitize_url_for_log(url)
        self.body_preview = body_preview
        detail = (
            f"{original.msg} (HTTP {status_code}, Content-Type={content_type!r}, "
            f"url={self.url}, body={body_preview!r})"
        )
        super().__init__(detail, original.doc, original.pos)


def _parse_retry_after_seconds(raw: str | None) -> float | None:
    """`Retry-After` başlığını (saniye veya HTTP-date) saniye cinsine çevirir."""
    if not raw or not raw.strip():
        return None
    cleaned = raw.strip()
    try:
        val = float(cleaned)
        return max(0.0, val)
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(cleaned)
        if dt is not None:
            return max(0.0, dt.timestamp() - time.time())
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def sanitize_url_for_log(url: str) -> str:
    """Log veya hata mesajlarında sorgu dizgesindeki olası belirteçleri gizler."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "<invalid-url>"
    host = parts.hostname or "<no-host>"
    path = parts.path or "/"
    return f"{parts.scheme}://{host}{path}"


def _resolve_ascii_ca_bundle() -> str:
    """Windows üzerinde Türkçe/Unicode klasör yollarında libcurl CA açma hatasını (curl 77) önler."""
    ca_path = certifi.where()
    try:
        ca_path.encode("ascii")
        return ca_path
    except UnicodeEncodeError:
        dest = os.path.join(tempfile.gettempdir(), "indirim_radari_cacert.pem")
        try:
            if not os.path.exists(dest) or os.path.getsize(dest) != os.path.getsize(ca_path):
                shutil.copyfile(ca_path, dest)
            dest.encode("ascii")
            return dest
        except Exception:  # noqa: BLE001
            return ca_path


def detect_antibot_challenge(
    status_code: int,
    headers: Mapping[str, str],
    body: str,
) -> str | None:
    """Yanıtta çözülmesi/atlatılması yasak bir CAPTCHA veya PoW anti-bot engeli olup olmadığını tespit eder."""
    lower_headers = {str(k).lower(): str(v).lower() for k, v in headers.items()}
    mitigated = lower_headers.get("x-vercel-mitigated", "")
    if mitigated == "challenge" or "x-vercel-challenge-token" in lower_headers:
        return "vercel_security_checkpoint"

    if lower_headers.get("cf-mitigated", "") == "challenge":
        return "cloudflare_challenge"

    snippet = (body or "")[:4000]
    lower_snippet = snippet.lower()

    if "vercel security checkpoint" in lower_snippet:
        return "vercel_security_checkpoint"

    if (
        "sec-if-cpt-container" in lower_snippet
        or '"cpr_chlge"' in lower_snippet
        or "triggerinterstitialchallenge" in lower_snippet
        or "bm-verify=" in lower_snippet
    ):
        return "akamai_bot_challenge"

    if (
        "cf-turnstile" in lower_snippet
        or ("just a moment..." in lower_snippet and "_cf_chl_opt" in lower_snippet)
    ):
        return "cloudflare_turnstile"

    if (
        "geo.captcha-delivery.com" in lower_snippet
        or "captcha-delivery.com" in lower_snippet
    ):
        return "datadome_captcha"

    if status_code in (403, 429) and (
        "g-recaptcha" in lower_snippet or "h-captcha" in lower_snippet
    ):
        return "captcha_gate"

    return None


def parse_json_response(response: httpx.Response) -> Any:
    """HTTP yanıtını JSON olarak ayrıştırır; hata halinde status, Content-Type ve ilk 300 karakteri loglar."""
    try:
        return response.json()
    except json.JSONDecodeError as exc:
        status_code = response.status_code
        content_type = response.headers.get("content-type", "")
        raw_text = response.text or ""
        preview = raw_text[:300].replace("\r", " ").replace("\n", " ")
        url_str = str(response.request.url) if response.request is not None else "<unknown>"
        logger.warning(
            "JSON ayrıştırma hatası: status=%s content_type=%r url=%s preview=%r",
            status_code,
            content_type,
            sanitize_url_for_log(url_str),
            preview[:200],
        )
        challenge = detect_antibot_challenge(status_code, response.headers, raw_text)
        if challenge is not None:
            raise AntiBotChallengeError(challenge, url_str, status_code) from exc
        raise JsonDecodeContextError(
            exc,
            status_code=status_code,
            content_type=content_type,
            url=url_str,
            body_preview=preview[:180],
        ) from exc


def is_public_ip_address(ip_text: str) -> bool:
    """IP adresinin yalnızca genel/yönlendirilebilir (global/public) olup olmadığını doğrular."""
    if not isinstance(ip_text, str):
        return False
    cleaned = ip_text.strip()
    if not cleaned or "%" in cleaned:
        return False
    try:
        ip_obj = ipaddress.ip_address(cleaned)
    except ValueError:
        return False

    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return is_public_ip_address(str(ip_obj.ipv4_mapped))

    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
        or not ip_obj.is_global
    ):
        return False
    return True


def _default_dns_resolve(hostname: str) -> tuple[str, ...]:
    """Sistem DNS çözümleyicisi ile alan adının IP adreslerini döndürür."""
    infos = socket.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
    ips: list[str] = []
    seen: set[str] = set()
    for _family, _socktype, _proto, _canonname, sockaddr in infos:
        ip_str = str(sockaddr[0])
        if ip_str not in seen:
            seen.add(ip_str)
            ips.append(ip_str)
    return tuple(ips)


def resolve_and_validate_host(
    hostname: str,
    *,
    resolver: Callable[[str], Iterable[str]] | None = None,
) -> tuple[str, ...]:
    """Alan adını DNS ile çözer ve dönen TÜM IP'lerin global/public olduğunu doğrular."""
    clean_host = (hostname or "").strip().lower().rstrip(".")
    if not clean_host:
        raise SSRFBlockedError("DNS çözümlemesi için alan adı boş olamaz.")

    resolve_fn = resolver or _default_dns_resolve
    try:
        raw_ips = tuple(
            dict.fromkeys(
                str(ip).strip()
                for ip in resolve_fn(clean_host)
                if isinstance(ip, str) and ip.strip()
            )
        )
    except SSRFBlockedError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise SSRFBlockedError(f"DNS çözümlemesi başarısız ({clean_host!r}): {exc}") from exc

    if not raw_ips:
        raise SSRFBlockedError(f"DNS çözümlemesi hiçbir IP döndürmedi: {clean_host!r}")

    for ip_str in raw_ips:
        if not is_public_ip_address(ip_str):
            raise SSRFBlockedError(
                f"Alan adı genel olmayan IP adresine çözüldü: {clean_host!r} -> {ip_str!r}"
            )
    return raw_ips


def _url_origin(url: str) -> tuple[str, str, int]:
    """URL'nin (scheme, hostname, port) origin üçlüsünü döndürür."""
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").strip().lower().rstrip(".")
    port = parts.port if parts.port is not None else (443 if scheme == "https" else 80)
    return (scheme, host, port)


def _merge_query_params(url: str, params: Mapping[str, Any] | None) -> str:
    if not params:
        return url
    parts = urlsplit(url)
    encoded_extra = urlencode(list(params.items()), doseq=True)
    new_query = f"{parts.query}&{encoded_extra}" if parts.query else encoded_extra
    return urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, parts.fragment))


class _PinnedPublicDnsBackend(httpcore.SyncBackend):
    """Bağlantı anında DNS çözümlemesini doğrulayıp yalnızca doğrulanmış public IP'ye bağlanır."""

    def __init__(
        self,
        dns_resolver: Callable[[str], Iterable[str]] | None = None,
    ) -> None:
        super().__init__()
        self._dns_resolver = dns_resolver

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.NetworkStream:
        validated_ips = resolve_and_validate_host(host, resolver=self._dns_resolver)
        last_exc: Exception | None = None
        for ip_addr in validated_ips:
            try:
                return super().connect_tcp(
                    ip_addr,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
                last_exc = exc
        if last_exc is not None:
            raise last_exc
        raise SSRFBlockedError(f"Doğrulanmış genel IP ile bağlantı kurulamadı: {host!r}")


def validate_allowed_url(
    url: str,
    allowed_domains: Iterable[str],
    *,
    resolve_dns: bool = False,
    dns_resolver: Callable[[str], Iterable[str]] | None = None,
) -> str:
    """URL'yi SSRF kurallarına göre doğrular: yalnız `https://` ve birebir `allowed_domains`.

    Reddedilen durumlar:
    - `https://` dışındaki tüm şemalar (`http://`, `file://`, `ftp://`, `data:`, vb.)
    - Boşluk veya kontrol karakteri içeren URL'ler
    - Gömülü kullanıcı/parola (`https://user:pass@host/...`)
    - Standart dışı portlar (yalnızca varsayılan veya `443` kabul edilir)
    - IP adresleri (`127.0.0.1`, `169.254.169.254`, `::1`, vb.) ve `localhost` / `.local`
    - Markanın `allowed_domains` listesinde birebir bulunmayan alan adları
    - `resolve_dns=True` veya `dns_resolver` verildiğinde özel/loopback/link-local/reserved IP'ye çözülen hostlar
    """
    if not isinstance(url, str) or not url.strip():
        raise SSRFBlockedError("Boş URL reddedildi.")

    candidate = url.strip()
    if _CONTROL_OR_SPACE_RE.search(candidate):
        raise SSRFBlockedError("Boşluk veya kontrol karakteri içeren URL reddedildi.")

    try:
        parsed = urlsplit(candidate)
    except ValueError as exc:
        raise SSRFBlockedError(f"Ayrıştırılamayan URL reddedildi: {exc}") from exc

    if parsed.scheme.lower() != "https":
        raise SSRFBlockedError(
            f"Yalnızca https:// şemasına izin verilir (reddedilen şema: {parsed.scheme!r})."
        )

    if parsed.username is not None or parsed.password is not None:
        raise SSRFBlockedError("Kimlik bilgisi gömülü URL reddedildi.")

    try:
        port = parsed.port
    except ValueError as exc:
        raise SSRFBlockedError("Geçersiz port içeren URL reddedildi.") from exc
    if port not in (None, 443):
        raise SSRFBlockedError(f"Standart dışı port reddedildi: {port}")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise SSRFBlockedError("Alan adı olmayan URL reddedildi.")

    if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local"):
        raise SSRFBlockedError(f"Yerel alan adı reddedildi: {hostname!r}")

    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        raise SSRFBlockedError(f"Doğrudan IP adresi reddedildi: {hostname!r}")

    normalized_allowlist = {
        domain.strip().lower().rstrip(".")
        for domain in allowed_domains
        if isinstance(domain, str) and domain.strip()
    }
    if not normalized_allowlist:
        raise SSRFBlockedError("İzinli alan adı listesi (allowed_domains) boş olamaz.")

    if hostname not in normalized_allowlist:
        raise SSRFBlockedError(
            f"Alan adı izin listesinde değil: {hostname!r} "
            f"(izinliler: {sorted(normalized_allowlist)})"
        )

    if resolve_dns or dns_resolver is not None:
        resolve_and_validate_host(hostname, resolver=dns_resolver)

    return candidate


class SafeHttpClient:
    """`config/brands.json` SSRF korumalı, `curl_cffi` TLS taklitli ve opsiyonel Playwright yedekli istemci."""

    def __init__(
        self,
        allowed_domains: Iterable[str],
        *,
        budget: SoftBudgetTimer | None = None,
        timeout: float = 15.0,
        max_retries: int = 2,
        retry_backoff_seconds: float = 1.0,
        max_redirects: int = 5,
        headers: Mapping[str, str] | None = None,
        sleep: Callable[[float], None] | None = None,
        transport: httpx.BaseTransport | None = None,
        http2: bool = True,
        dns_resolver: Callable[[str], Iterable[str]] | None = None,
        verify_dns: bool | None = None,
        use_curl_cffi: bool | None = None,
        impersonate: str = "chrome",
        enable_playwright_fallback: bool = True,
    ) -> None:
        cleaned_domains = tuple(
            dict.fromkeys(
                d.strip().lower().rstrip(".")
                for d in allowed_domains
                if isinstance(d, str) and d.strip()
            )
        )
        if not cleaned_domains:
            raise ValueError("SafeHttpClient için en az bir izinli alan adı gereklidir.")

        self.allowed_domains: tuple[str, ...] = cleaned_domains
        self.budget: SoftBudgetTimer | None = budget
        self.timeout: float = float(timeout)
        self.max_retries: int = max(0, int(max_retries))
        self.retry_backoff_seconds: float = max(0.0, float(retry_backoff_seconds))
        self.max_redirects: int = max(0, int(max_redirects))
        self._sleep: Callable[[float], None] = sleep or time.sleep
        self._dns_resolver: Callable[[str], Iterable[str]] | None = dns_resolver
        self._transport: httpx.BaseTransport | None = transport
        self._impersonate: str = impersonate
        self.enable_playwright_fallback: bool = bool(enable_playwright_fallback)

        if verify_dns is not None:
            self._verify_dns: bool = bool(verify_dns)
        elif dns_resolver is not None:
            self._verify_dns = True
        else:
            # Gerçek ağ isteklerinde DNS doğrulaması zorunludur; çevrimdışı mock transport enjekte edildiğinde isteğe bağlıdır.
            self._verify_dns = transport is None

        if use_curl_cffi is not None:
            self._use_curl_cffi: bool = bool(use_curl_cffi) and _HAS_CURL_CFFI and transport is None
        else:
            self._use_curl_cffi = _HAS_CURL_CFFI and transport is None

        self._extra_headers: dict[str, str] = dict(headers) if headers else {}
        self._warmed_origins: set[tuple[str, str, int]] = set()
        self._referer_by_origin: dict[tuple[str, str, int], str] = {}
        self._cffi_sessions: dict[tuple[str, str], Any] = {}
        self._ca_bundle: str = _resolve_ascii_ca_bundle() if self._use_curl_cffi else ""

        self.last_fetch_method: str = "curl_cffi" if self._use_curl_cffi else "httpx"
        self.used_methods: set[str] = set()

        default_headers: dict[str, str] = {
            **DEFAULT_TR_DOCUMENT_HEADERS,
            "User-Agent": DEFAULT_BROWSER_USER_AGENT,
        }
        if headers:
            default_headers.update(dict(headers))

        effective_transport = transport
        if effective_transport is None:
            http_transport = httpx.HTTPTransport(http2=http2, trust_env=False)
            if self._verify_dns:
                pool = getattr(http_transport, "_pool", None)
                if pool is not None and hasattr(pool, "_network_backend"):
                    pool._network_backend = _PinnedPublicDnsBackend(self._dns_resolver)
            effective_transport = http_transport

        self._client = httpx.Client(
            http2=http2,
            follow_redirects=False,
            trust_env=False,
            timeout=self.timeout,
            headers=default_headers,
            transport=effective_transport,
        )

    def __enter__(self) -> SafeHttpClient:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def close(self) -> None:
        for sess in self._cffi_sessions.values():
            try:
                sess.close()
            except Exception:  # noqa: BLE001
                pass
        self._cffi_sessions.clear()
        self._client.close()

    def validate_url(self, url: str) -> str:
        """URL'yi bu istemcinin izinli alan adlarına (ve aktifse DNS doğrulamasına) göre kontrol eder."""
        return validate_allowed_url(
            url,
            self.allowed_domains,
            resolve_dns=self._verify_dns,
            dns_resolver=self._dns_resolver,
        )

    def _compute_timeout(self) -> float:
        if self.budget is None:
            return self.timeout
        effective = self.budget.effective_timeout(self.timeout)
        if effective is None:
            raise BudgetExhaustedError(
                self.budget.elapsed(),
                self.budget.soft_budget_seconds,
            )
        return effective

    def _get_cffi_session(self, hostname: str, pinned_ip: str | None) -> Any:
        key = (hostname, pinned_ip or "")
        sess = self._cffi_sessions.get(key)
        if sess is not None:
            return sess
        kwargs: dict[str, Any] = {
            "impersonate": self._impersonate,
            "verify": self._ca_bundle or True,
            "proxies": {},
        }
        if pinned_ip and CurlOpt is not None:
            formatted_ip = f"[{pinned_ip}]" if ":" in pinned_ip else pinned_ip
            kwargs["curl_options"] = {
                CurlOpt.RESOLVE: [f"{hostname}:443:{formatted_ip}"],
            }
        sess = cffi_requests.Session(**kwargs)
        self._cffi_sessions[key] = sess
        return sess

    def _build_browser_headers(
        self,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        json_mode: bool = False,
        origin_changed: bool = False,
    ) -> dict[str, str]:
        base = dict(DEFAULT_TR_JSON_HEADERS if json_mode else DEFAULT_TR_DOCUMENT_HEADERS)
        base.update(self._extra_headers)
        origin = _url_origin(url)
        if origin in self._referer_by_origin and "referer" not in {k.lower() for k in base}:
            base["Referer"] = self._referer_by_origin[origin]
        if headers:
            base.update(dict(headers))
        if origin_changed:
            base = {
                k: v
                for k, v in base.items()
                if k.lower() not in _SENSITIVE_REDIRECT_HEADERS
            }
        return base

    def _send_single_cffi(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        json_body: Any = None,
        timeout: float,
        origin_changed: bool = False,
        json_mode: bool = False,
    ) -> httpx.Response:
        target_url = _merge_query_params(url, params)
        parsed = urlsplit(target_url)
        hostname = (parsed.hostname or "").strip().lower().rstrip(".")

        validated_ips: tuple[str, ...] = ()
        if self._verify_dns:
            validated_ips = resolve_and_validate_host(hostname, resolver=self._dns_resolver)

        req_headers = self._build_browser_headers(
            target_url,
            headers=headers,
            json_mode=json_mode,
            origin_changed=origin_changed,
        )

        # Doğrulanmış public IP listesini sırayla dene (DNS rebinding'e karşı pinned).
        ip_candidates: tuple[str | None, ...] = validated_ips if validated_ips else (None,)
        last_exc: Exception | None = None
        for pinned_ip in ip_candidates:
            sess = self._get_cffi_session(hostname, pinned_ip)
            try:
                cffi_resp = sess.request(
                    method=method,
                    url=target_url,
                    headers=req_headers,
                    json=json_body,
                    timeout=timeout,
                    allow_redirects=False,
                    proxies={},
                )
                self.last_fetch_method = "curl_cffi"
                self.used_methods.add("curl_cffi")
                # httpx.Response'a çevir (sıkıştırma curl_cffi tarafından açıldığı için content-encoding temizlenir)
                clean_headers: list[tuple[str, str]] = []
                for k, v in cffi_resp.headers.multi_items():
                    if k.lower() in ("content-encoding", "transfer-encoding", "content-length"):
                        continue
                    clean_headers.append((k, v))
                httpx_req = httpx.Request(method, target_url, headers=req_headers)
                return httpx.Response(
                    status_code=int(cffi_resp.status_code),
                    headers=clean_headers,
                    content=cffi_resp.content,
                    request=httpx_req,
                )
            except CffiRequestException as exc:
                last_exc = exc
                continue

        assert last_exc is not None
        msg = str(last_exc)
        if "timed out" in msg.lower() or "timeout" in msg.lower():
            raise httpx.ReadTimeout(msg) from last_exc
        raise httpx.ConnectError(msg) from last_exc

    def _send_with_redirects(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        json_body: Any = None,
        json_mode: bool = False,
    ) -> httpx.Response:
        current_url = self.validate_url(url)
        current_method = method.upper()
        current_params = params
        current_headers: dict[str, str] | None = dict(headers) if headers else None
        current_json = json_body
        origin_changed = False

        for hop in range(self.max_redirects + 1):
            request_timeout = self._compute_timeout()
            if self._use_curl_cffi:
                response = self._send_single_cffi(
                    current_method,
                    current_url,
                    params=current_params,
                    headers=current_headers,
                    json_body=current_json,
                    timeout=request_timeout,
                    origin_changed=origin_changed,
                    json_mode=json_mode,
                )
            else:
                req_hdrs = current_headers
                if json_mode:
                    merged = dict(DEFAULT_TR_JSON_HEADERS)
                    if current_headers:
                        merged.update(current_headers)
                    req_hdrs = merged
                request = self._client.build_request(
                    current_method,
                    current_url,
                    params=current_params,
                    headers=req_hdrs,
                    json=current_json,
                    timeout=request_timeout,
                )
                if origin_changed:
                    for header_name in list(request.headers.keys()):
                        if header_name.lower() in _SENSITIVE_REDIRECT_HEADERS:
                            del request.headers[header_name]
                response = self._client.send(request)
                self.last_fetch_method = "httpx"
                self.used_methods.add("httpx")

            if response.status_code not in REDIRECT_STATUS_CODES:
                return response

            location = response.headers.get("location")
            if not location:
                return response

            if hop >= self.max_redirects:
                raise httpx.TooManyRedirects(
                    f"Yönlendirme sınırı ({self.max_redirects}) aşıldı: "
                    f"{sanitize_url_for_log(current_url)}",
                    request=response.request,
                )

            prev_origin = _url_origin(current_url)
            next_url = urljoin(current_url, location)
            # Her yönlendirme adımında SSRF ve DNS koruması tekrar doğrulanır.
            current_url = self.validate_url(next_url)
            if _url_origin(current_url) != prev_origin:
                origin_changed = True
                if current_headers is not None:
                    current_headers = {
                        k: v
                        for k, v in current_headers.items()
                        if k.lower() not in _SENSITIVE_REDIRECT_HEADERS
                    }
            if response.status_code == 303:
                current_method = "GET"
                current_json = None
            current_params = None

        raise RuntimeError("Beklenmeyen yönlendirme döngüsü sonu.")

    def warmup(
        self,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> bool:
        """Oturum çerezi ısıtma: hedef origin'e bir kez güvenli GET isteği gönderir."""
        validated = self.validate_url(url)
        origin = _url_origin(validated)
        if origin in self._warmed_origins:
            return True
        # Çevrimdışı birim testlerinde (mock transport) ek beklenmeyen istek üretme.
        if self._transport is not None:
            self._warmed_origins.add(origin)
            self._referer_by_origin[origin] = validated
            return True

        if self.budget is not None and not self.budget.can_start_request(estimated_seconds=3.0):
            return False

        self._warmed_origins.add(origin)
        self._referer_by_origin[origin] = validated
        try:
            resp = self._send_with_redirects("GET", validated, headers=headers, json_mode=False)
            challenge = detect_antibot_challenge(
                resp.status_code,
                resp.headers,
                resp.text if resp.status_code in (200, 403, 429, 503) else "",
            )
            if challenge is not None:
                req_url = str(resp.request.url) if resp.request is not None else validated
                raise AntiBotChallengeError(challenge, req_url, resp.status_code)
            return 200 <= resp.status_code < 400
        except (SSRFBlockedError, BudgetExhaustedError, AntiBotChallengeError):
            raise
        except Exception as exc:  # noqa: BLE001
            logger.debug("Warmup atlandı (%s): %s", sanitize_url_for_log(validated), exc)
            return False

    def fetch_with_playwright(
        self,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        wait_until: str = "domcontentloaded",
        wait_selector: str | None = None,
        wait_selector_timeout_ms: int = 6000,
    ) -> httpx.Response:
        """Yalnızca ihtiyaç olduğunda tetiklenen hafif Playwright (headless Chromium) yedek çekici.

        - Görsel, font, medya ve stil dosyaları hız ve bant genişliği için engellenir.
        - Her ağ isteği SSRF koruması (`validate_allowed_url`) ile denetlenir.
        - Anti-bot / CAPTCHA doğrulama geçidi algılanırsa ASLA beklemez veya çözmeye çalışmaz;
          doğrudan `AntiBotChallengeError` yükseltir.
        """
        validated_url = self.validate_url(url)
        if self.budget is not None:
            self.budget.ensure_budget()
        timeout_ms = int(min(self._compute_timeout(), 25.0) * 1000)

        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError(
                "Playwright yedek çekici yüklü değil (`playwright` paketini kurun)."
            ) from exc

        extra_headers: dict[str, str] = {
            "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
        }
        if headers:
            for k, v in headers.items():
                if k.lower() not in ("host", "content-length", "user-agent"):
                    extra_headers[k] = v

        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            try:
                context = browser.new_context(
                    locale="tr-TR",
                    timezone_id="Europe/Istanbul",
                    extra_http_headers=extra_headers,
                    viewport={"width": 1366, "height": 768},
                )
                page = context.new_page()

                def _route_handler(route: Any) -> None:
                    req = route.request
                    if req.resource_type in _PLAYWRIGHT_BLOCKED_RESOURCE_TYPES:
                        route.abort()
                        return
                    try:
                        validate_allowed_url(
                            req.url,
                            self.allowed_domains,
                            resolve_dns=self._verify_dns,
                            dns_resolver=self._dns_resolver,
                        )
                    except SSRFBlockedError:
                        route.abort()
                        return
                    route.continue_()

                page.route("**/*", _route_handler)
                pw_resp = page.goto(validated_url, wait_until=wait_until, timeout=timeout_ms)
                final_url = page.url or validated_url
                self.validate_url(final_url)

                status_code = pw_resp.status if pw_resp is not None else 200
                resp_headers = dict(pw_resp.headers) if pw_resp is not None else {}

                # CAPTCHA / anti-bot engeli varsa seçici beklemeden anında çık.
                initial_content = page.content()
                challenge = detect_antibot_challenge(status_code, resp_headers, initial_content)
                if challenge is not None:
                    raise AntiBotChallengeError(challenge, final_url, status_code)

                if wait_selector and 200 <= status_code < 400:
                    try:
                        effective_sel_ms = max(
                            500,
                            min(
                                int(wait_selector_timeout_ms),
                                int(self._compute_timeout() * 1000) - 1000,
                            ),
                        )
                        page.wait_for_selector(wait_selector, timeout=effective_sel_ms)
                    except Exception:  # noqa: BLE001
                        pass

                final_url = page.url or validated_url
                self.validate_url(final_url)
                content_text = page.content()

                challenge = detect_antibot_challenge(status_code, resp_headers, content_text)
                if challenge is not None:
                    raise AntiBotChallengeError(challenge, final_url, status_code)

                self.last_fetch_method = "playwright"
                self.used_methods.add("playwright")

                clean_headers = [
                    (k, v)
                    for k, v in resp_headers.items()
                    if k.lower() not in ("content-encoding", "transfer-encoding", "content-length")
                ]
                return httpx.Response(
                    status_code=status_code,
                    headers=clean_headers,
                    content=content_text.encode("utf-8"),
                    request=httpx.Request("GET", final_url),
                )
            finally:
                browser.close()

    def request(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        json_body: Any = None,
        json_mode: bool = False,
        allow_playwright_fallback: bool = False,
    ) -> httpx.Response:
        """Bütçe ve SSRF koruması altında HTTP isteği gönderir."""
        self.validate_url(url)

        attempt = 0
        while True:
            if self.budget is not None:
                self.budget.ensure_budget()

            try:
                response = self._send_with_redirects(
                    method,
                    url,
                    params=params,
                    headers=headers,
                    json_body=json_body,
                    json_mode=json_mode,
                )
            except (SSRFBlockedError, BudgetExhaustedError, AntiBotChallengeError):
                raise
            except httpx.TransportError:
                if attempt >= self.max_retries:
                    raise
                backoff = self.retry_backoff_seconds * (2**attempt)
                if self.budget is not None and not self.budget.can_start_request(
                    estimated_seconds=backoff
                ):
                    raise BudgetExhaustedError(
                        self.budget.elapsed(),
                        self.budget.soft_budget_seconds,
                    )
                if backoff > 0:
                    self._sleep(backoff)
                attempt += 1
                continue

            # Anti-bot / CAPTCHA geçidi algılanırsa yeniden deneme veya atlatma yapmadan açıkça bildir.
            if self._transport is None:
                challenge = detect_antibot_challenge(
                    response.status_code,
                    response.headers,
                    response.text if response.status_code in (200, 403, 429, 503) else "",
                )
                if challenge is not None:
                    req_url = str(response.request.url) if response.request is not None else url
                    raise AntiBotChallengeError(challenge, req_url, response.status_code)

            if response.status_code in RETRYABLE_STATUS_CODES and attempt < self.max_retries:
                backoff = self.retry_backoff_seconds * (2**attempt)
                retry_after_sec = _parse_retry_after_seconds(response.headers.get("retry-after"))
                if retry_after_sec is not None:
                    max_cap = 20.0 if response.status_code == 429 else 10.0
                    backoff = max(backoff, min(retry_after_sec, max_cap))
                if self._transport is None and backoff > 0:
                    backoff += random.uniform(0.15, 0.75)
                if self.budget is not None and not self.budget.can_start_request(
                    estimated_seconds=backoff
                ):
                    raise BudgetExhaustedError(
                        self.budget.elapsed(),
                        self.budget.soft_budget_seconds,
                    )
                if backoff > 0:
                    self._sleep(backoff)
                attempt += 1
                continue

            # Yalnızca anti-bot CAPTCHA olmayan 403 yanıtlarında hafif Playwright yedeğini dene.
            if (
                allow_playwright_fallback
                and self.enable_playwright_fallback
                and self._transport is None
                and method.upper() == "GET"
                and response.status_code == 403
            ):
                target_url = _merge_query_params(url, params)
                return self.fetch_with_playwright(target_url, headers=headers)

            return response

    def get(
        self,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        allow_playwright_fallback: bool = False,
    ) -> httpx.Response:
        return self.request(
            "GET",
            url,
            params=params,
            headers=headers,
            json_mode=False,
            allow_playwright_fallback=allow_playwright_fallback,
        )

    def get_json(
        self,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> Any:
        response = self.request(
            "GET",
            url,
            params=params,
            headers=headers,
            json_mode=True,
        )
        response.raise_for_status()
        return parse_json_response(response)

"""SSRF korumalı, yalnızca `allowed_domains` ve `https://` izinli `httpx` istemcisi."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import ipaddress
import re
import socket
import time
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpcore
import httpx

from scraper.budget import BudgetExhaustedError, SoftBudgetTimer

RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 500, 502, 503, 504})
REDIRECT_STATUS_CODES: frozenset[int] = frozenset({301, 302, 303, 307, 308})
_SENSITIVE_REDIRECT_HEADERS: frozenset[str] = frozenset(
    {"authorization", "proxy-authorization", "cookie"}
)
_CONTROL_OR_SPACE_RE = re.compile(r"[\s\x00-\x1f\x7f]")


class SSRFBlockedError(ValueError):
    """URL izinli alan adları veya `https://` şema politikasını ihlal ettiğinde yükseltilir."""


def sanitize_url_for_log(url: str) -> str:
    """Log veya hata mesajlarında sorgu dizgesindeki olası belirteçleri gizler."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "<invalid-url>"
    host = parts.hostname or "<no-host>"
    path = parts.path or "/"
    return f"{parts.scheme}://{host}{path}"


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
    """`config/brands.json` alan adı politikası ve 210 sn bütçe koruyuculu `httpx` sarmalayıcısı."""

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
        if verify_dns is not None:
            self._verify_dns: bool = bool(verify_dns)
        elif dns_resolver is not None:
            self._verify_dns = True
        else:
            # Gerçek ağ isteklerinde DNS doğrulaması zorunludur; çevrimdışı mock transport enjekte edildiğinde isteğe bağlıdır.
            self._verify_dns = transport is None

        default_headers: dict[str, str] = {
            "Accept": "application/json, text/html;q=0.9,*/*;q=0.8",
            "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
            "User-Agent": "IndirimRadariBot/1.0 (+https://github.com/maptais/indirim-radari)",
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

    def _send_with_redirects(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        json_body: Any = None,
    ) -> httpx.Response:
        current_url = self.validate_url(url)
        current_method = method.upper()
        current_params = params
        current_headers: dict[str, str] | None = dict(headers) if headers else None
        current_json = json_body
        origin_changed = False

        for hop in range(self.max_redirects + 1):
            request_timeout = self._compute_timeout()
            request = self._client.build_request(
                current_method,
                current_url,
                params=current_params,
                headers=current_headers,
                json=current_json,
                timeout=request_timeout,
            )
            if origin_changed:
                for header_name in list(request.headers.keys()):
                    if header_name.lower() in _SENSITIVE_REDIRECT_HEADERS:
                        del request.headers[header_name]

            response = self._client.send(request)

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

    def request(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        json_body: Any = None,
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
                )
            except (SSRFBlockedError, BudgetExhaustedError):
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

            if response.status_code in RETRYABLE_STATUS_CODES and attempt < self.max_retries:
                backoff = self.retry_backoff_seconds * (2**attempt)
                retry_after = response.headers.get("retry-after")
                if retry_after:
                    try:
                        backoff = max(backoff, min(float(retry_after), 10.0))
                    except ValueError:
                        pass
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

            return response

    def get(
        self,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> httpx.Response:
        return self.request("GET", url, params=params, headers=headers)

    def get_json(
        self,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> Any:
        response = self.get(url, params=params, headers=headers)
        response.raise_for_status()
        return response.json()

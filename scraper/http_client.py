"""SSRF korumalı, yalnızca `allowed_domains` ve `https://` izinli `httpx` istemcisi."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
import ipaddress
import re
import time
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from scraper.budget import BudgetExhaustedError, SoftBudgetTimer

RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 500, 502, 503, 504})
REDIRECT_STATUS_CODES: frozenset[int] = frozenset({301, 302, 303, 307, 308})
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


def validate_allowed_url(url: str, allowed_domains: Iterable[str]) -> str:
    """URL'yi SSRF kurallarına göre doğrular: yalnız `https://` ve birebir `allowed_domains`.

    Reddedilen durumlar:
    - `https://` dışındaki tüm şemalar (`http://`, `file://`, `ftp://`, `data:`, vb.)
    - Boşluk veya kontrol karakteri içeren URL'ler
    - Gömülü kullanıcı/parola (`https://user:pass@host/...`)
    - Standart dışı portlar (yalnızca varsayılan veya `443` kabul edilir)
    - IP adresleri (`127.0.0.1`, `169.254.169.254`, `::1`, vb.) ve `localhost` / `.local`
    - Markanın `allowed_domains` listesinde birebir bulunmayan alan adları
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

        default_headers: dict[str, str] = {
            "Accept": "application/json, text/html;q=0.9,*/*;q=0.8",
            "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
            "User-Agent": "IndirimRadariBot/1.0 (+https://github.com/maptais/indirim-radari)",
        }
        if headers:
            default_headers.update(dict(headers))

        self._client = httpx.Client(
            http2=http2,
            follow_redirects=False,
            timeout=self.timeout,
            headers=default_headers,
            transport=transport,
        )

    def __enter__(self) -> SafeHttpClient:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def validate_url(self, url: str) -> str:
        """URL'yi bu istemcinin izinli alan adlarına göre doğrular."""
        return validate_allowed_url(url, self.allowed_domains)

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
        current_json = json_body

        for hop in range(self.max_redirects + 1):
            request_timeout = self._compute_timeout()
            response = self._client.request(
                current_method,
                current_url,
                params=current_params,
                headers=headers,
                json=current_json,
                timeout=request_timeout,
            )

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

            next_url = urljoin(current_url, location)
            # Her yönlendirme adımında SSRF koruması tekrar doğrulanır.
            current_url = self.validate_url(next_url)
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

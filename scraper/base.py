"""Ortak `BaseScraper` çekirdeği: 210 sn bütçe, çocuk filtresi, dengeli detay sırası ve toplu yazım."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from decimal import Decimal
import json
import re
import time
import uuid

import httpx

from scraper.budget import BudgetExhaustedError, SoftBudgetTimer
from scraper.config import BrandConfig
from scraper.http_client import (
    AntiBotChallengeError,
    SSRFBlockedError,
    SafeHttpClient,
    sanitize_url_for_log,
)
from scraper.models import (
    ADULT_GENDERS,
    NormalizedProduct,
    ProductCandidate,
    ProductEventRecord,
    ProductUpsertRecord,
    ScrapeExecutionResult,
    ScrapeRunRecord,
)
from scraper.normalization import (
    canonicalize_dedupe_title,
    canonicalize_product_url,
    infer_brand_locked_gender,
    interleave_by_gender,
    is_excluded_hosiery_or_socks,
    is_kids_product,
    normalize_candidate,
    normalize_gender,
)
from scraper.rules import (
    MIN_STORE_DISCOUNT_PERCENT,
    evaluate_product_rules,
    has_qualifying_store_discount,
)
from scraper.storage import (
    DeactivationGuardTriggeredError,
    DeactivationPartialError,
    StorageProtocol,
    is_confirmed_catalog_drop_from_runs,
    is_confirmed_no_discounts_from_runs,
)

_ERROR_CODE_SANITIZE_RE = re.compile(r"[^A-Z0-9_]+")
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s'\"<>]+", re.IGNORECASE)
_BEARER_TOKEN_RE = re.compile(r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*")
_VAPID_HEADER_RE = re.compile(r"(?i)\bvapid\s+[^\n\r;'\"}]+")
_JWT_TOKEN_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]+)?\b")
_SECRET_KV_RE = re.compile(
    r"""(?i)(['"]?\b(?:api[_-]?key|authorization|proxy-authorization|access[_-]?token|refresh[_-]?token|token|secret(?:[_-]?key)?|vapid(?:[_-]?(?:private[_-]?key|public[_-]?key|claims|key))?|service[_-]?role[_-]?key|password|passwd|p256dh)\b['"]?\s*[:=]\s*)(['"]?)([^\s,;'"\}\]]+)\2"""
)


def sanitize_error_code(exc: Exception) -> str:
    """İstisna tipinden `scrape_runs.error_code` (`^[A-Z0-9_]{1,64}$`) üretir."""
    if isinstance(exc, BudgetExhaustedError):
        return "SOFT_BUDGET_EXHAUSTED"
    if isinstance(exc, SSRFBlockedError):
        return "SSRF_BLOCKED"
    if isinstance(exc, AntiBotChallengeError):
        return "ANTI_BOT_CHALLENGE"
    if isinstance(exc, httpx.TimeoutException):
        return "HTTP_TIMEOUT"
    if isinstance(exc, httpx.HTTPStatusError):
        return f"HTTP_{exc.response.status_code}"
    if isinstance(exc, httpx.TransportError):
        return "HTTP_TRANSPORT_ERROR"
    if isinstance(exc, json.JSONDecodeError):
        return "JSON_DECODE_ERROR"

    raw = re.sub(r"(?<!^)(?=[A-Z])", "_", type(exc).__name__).upper()
    cleaned = _ERROR_CODE_SANITIZE_RE.sub("_", raw).strip("_")
    return (cleaned or "SCRAPE_ERROR")[:64]


def sanitize_error_detail(exc: Exception) -> str:
    """Hata detayından olası sorgu dizgelerini, JWT/Bearer ve gizli anahtarları temizler."""
    raw = str(exc).strip()
    if not raw:
        return type(exc).__name__
    redacted = _URL_IN_TEXT_RE.sub(lambda m: sanitize_url_for_log(m.group(0)), raw)
    redacted = _VAPID_HEADER_RE.sub("vapid [REDACTED]", redacted)
    redacted = _BEARER_TOKEN_RE.sub(r"\1 [REDACTED]", redacted)
    redacted = _JWT_TOKEN_RE.sub("[REDACTED_JWT]", redacted)
    redacted = _SECRET_KV_RE.sub(r"\1\2[REDACTED]\2", redacted)
    return redacted[:500]


class BaseScraper(ABC):
    """Tüm marka adaptörlerinin miras aldığı çekirdek tarayıcı sınıfı.

    Sorumlulukları:
    1. Marka başında 210 sn (`brand_config.soft_budget_seconds`) yumuşak bütçe sayacını başlatır.
    2. Yalnızca `brand_config.allowed_domains` ve `https://` izinli `SafeHttpClient` sağlar.
    3. Çocuk/bebek/junior ürünlerini `is_kids_product()` ile %100 eler ve yetişkin
       (`men|women|unisex`) normalizasyonu yapar.
    4. Detay isteklerini `interleave_by_gender()` ile cinsiyetler arasında dengeler.
    5. Bütçe dolduğunda yeni istek/retry başlatmadan eldeki ürünleri kaydedip `partial` döner.
    6. Gerçek indirim / ilk kritik stok olaylarını üretip toplu Supabase upsert + `scrape_runs`
       kaydı yapar.
    """

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        http_client: SafeHttpClient | None = None,
        budget: SoftBudgetTimer | None = None,
        clock: Callable[[], float] | None = None,
        now_provider: Callable[[], datetime] | None = None,
        safety_margin_seconds: float = 0.0,
        detail_request_limit: int | None = None,
        critical_stock_threshold: int = 3,
        require_store_discount: bool = True,
        min_store_discount_percent: Decimal = MIN_STORE_DISCOUNT_PERCENT,
    ) -> None:
        self.brand_config: BrandConfig = brand_config
        self._clock: Callable[[], float] = clock or time.monotonic
        self._now_provider: Callable[[], datetime] = now_provider or (
            lambda: datetime.now(timezone.utc)
        )
        self.detail_request_limit: int | None = detail_request_limit
        self.critical_stock_threshold: int = max(1, int(critical_stock_threshold))
        self.require_store_discount: bool = bool(require_store_discount)
        self.min_store_discount_percent: Decimal = Decimal(str(min_store_discount_percent))
        self._listing_truncated: bool = False
        self._truncation_reasons: list[str] = []
        self._no_active_discounts_signal: bool = False

        self.budget: SoftBudgetTimer = budget or SoftBudgetTimer(
            soft_budget_seconds=float(brand_config.soft_budget_seconds),
            safety_margin_seconds=safety_margin_seconds,
            clock=self._clock,
        )

        if http_client is not None:
            self.http: SafeHttpClient = http_client
            if self.http.budget is None:
                self.http.budget = self.budget
            self._owns_http: bool = False
        else:
            self.http = SafeHttpClient(
                allowed_domains=brand_config.allowed_domains,
                budget=self.budget,
            )
            self._owns_http = True

    def close(self) -> None:
        if self._owns_http:
            self.http.close()

    def mark_truncated(self, reason: str = "limit_reached") -> None:
        """Sayfalama/kategori/detay kırpması oluştuğunu işaretler (pasifleştirme engellenir)."""
        self._listing_truncated = True
        if reason and reason not in self._truncation_reasons:
            self._truncation_reasons.append(reason)

    def mark_no_active_discounts(self) -> None:
        """Markada o an aktif indirim bulunmadığını işaretler (hata değil, exit code 0)."""
        self._no_active_discounts_signal = True

    def is_qualifying_discounted_candidate(self, candidate: ProductCandidate) -> bool:
        """Adayın en az `min_store_discount_percent` mağaza indirimine sahip olup olmadığını denetler."""
        if not self.require_store_discount:
            return True
        from scraper.normalization import parse_price

        cur = parse_price(candidate.current_price)
        lst = parse_price(candidate.list_price)
        return has_qualifying_store_discount(
            lst,
            cur,
            min_discount_percent=self.min_store_discount_percent,
        )

    @property
    def is_truncated(self) -> bool:
        return self._listing_truncated

    @abstractmethod
    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        """Yetişkin kategorilerinden ham ürün adaylarını döndürür (generator desteklenir)."""

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        """Opsiyonel detay isteği kancası; alt sınıflar beden/stok detayı için ezer."""
        return candidate

    def _prepare_adult_candidates(
        self,
        raw_candidates: Iterable[ProductCandidate],
    ) -> tuple[list[ProductCandidate], int, bool]:
        """Liste adaylarını toplar, çocuk ürünlerini eler; bütçe dolarsa kısmi listeyi korur."""
        adult_candidates: list[ProductCandidate] = []
        skipped_kids = 0
        budget_exhausted = False

        try:
            for candidate in raw_candidates:
                effective_cat_type = candidate.category_type or self.brand_config.category_type
                if is_kids_product(
                    candidate.title,
                    category=candidate.category,
                    url=candidate.product_url,
                    detail_url=candidate.detail_url,
                    gender=candidate.gender,
                    tags=candidate.tags,
                    sizes=candidate.sizes,
                    category_type=effective_cat_type,
                ):
                    skipped_kids += 1
                    continue

                if is_excluded_hosiery_or_socks(
                    candidate.title,
                    category=candidate.category,
                    url=candidate.product_url,
                    detail_url=candidate.detail_url,
                    tags=candidate.tags,
                ):
                    continue

                locked_gender = infer_brand_locked_gender(
                    candidate.title,
                    url=candidate.product_url,
                    tags=candidate.tags,
                )
                resolved_gender = locked_gender or normalize_gender(
                    candidate.gender,
                    category=candidate.category,
                    url=candidate.product_url,
                    detail_url=candidate.detail_url,
                )
                if resolved_gender not in ADULT_GENDERS:
                    skipped_kids += 1
                    continue

                candidate.gender = resolved_gender
                if not candidate.brand:
                    candidate.brand = self.brand_config.slug
                adult_candidates.append(candidate)
        except BudgetExhaustedError:
            budget_exhausted = True
            self.budget.mark_exhausted()

        return adult_candidates, skipped_kids, budget_exhausted

    def run(
        self,
        storage: StorageProtocol,
        *,
        section: str = "all",
        run_id: str | None = None,
    ) -> ScrapeExecutionResult:
        """Tek bir markanın uçtan uca tarama, normalizasyon, kural ve kayıt akışını yürütür."""
        if section != "all":
            raise ValueError(f"Desteklenmeyen --section değeri: {section!r} (beklenen: 'all')")

        effective_run_id = run_id or str(uuid.uuid4())
        started_at = self._now_provider()
        self.budget.start()
        self._listing_truncated = False
        self._truncation_reasons = []
        self._no_active_discounts_signal = False

        skipped_kids = 0
        skipped_non_discounted = 0
        budget_exhausted = False
        truncated = False
        detail_order_genders: list[str] = []
        normalized_products: list[NormalizedProduct] = []
        seen_external_ids: set[str] = set()
        seen_canonical_urls: set[str] = set()
        seen_title_images: set[tuple[str, str]] = set()
        upserts: list[ProductUpsertRecord] = []
        emitted_events: list[ProductEventRecord] = []
        deactivated_count = 0
        status = "complete"
        error_code: str | None = None
        error_detail: str | None = None

        def _persist_verified_products() -> None:
            nonlocal emitted_events
            if not normalized_products or upserts:
                return
            observed_at = self._now_provider()
            existing_map = storage.fetch_existing_products(
                self.brand_config.slug,
                [p.external_id for p in normalized_products],
            )
            for product in normalized_products:
                eval_result = evaluate_product_rules(
                    product,
                    existing_map.get(product.external_id),
                    run_id=effective_run_id,
                    observed_at=observed_at,
                )
                upserts.append(eval_result.upsert)
                emitted_events.extend(eval_result.events)

            id_map = storage.upsert_products(upserts)

            resolved_events: list[ProductEventRecord] = []
            for ev in emitted_events:
                prod_id = ev.product_id or id_map.get(ev.external_id)
                if prod_id:
                    resolved_events.append(ev.with_product_id(prod_id))
            emitted_events = resolved_events

            if emitted_events:
                storage.insert_product_events(emitted_events)

        try:
            # 1. Liste aşaması (bütçe eşiği dolarsa o ana kadar üretilen adaylar korunur)
            if not self.budget.can_start_request():
                budget_exhausted = True
                adult_candidates: list[ProductCandidate] = []
            else:
                raw_iter = self.fetch_listing_candidates(section=section)
                adult_candidates, skipped_kids, listing_budget_hit = (
                    self._prepare_adult_candidates(raw_iter)
                )
                if listing_budget_hit:
                    budget_exhausted = True

            if self._listing_truncated:
                truncated = True

            # 2. Cinsiyetler arası dengeli detay sırası (`interleave_by_gender`)
            interleaved = interleave_by_gender(
                adult_candidates,
                limit=self.detail_request_limit,
            )
            if self.detail_request_limit is not None and len(interleaved) < len(adult_candidates):
                self.mark_truncated("detail_request_limit")
                truncated = True

            # 3. Detay zenginleştirme ve normalizasyon (bütçe kontrolü her istekten önce)
            for candidate in interleaved:
                if budget_exhausted or not self.budget.can_start_request():
                    budget_exhausted = True
                    break

                try:
                    enriched = self.enrich_product_detail(candidate)
                except BudgetExhaustedError:
                    budget_exhausted = True
                    self.budget.mark_exhausted()
                    break

                detail_order_genders.append(candidate.gender or "")

                # Detay yanıtından çocuk sinyali gelirse tekrar doğrula.
                enriched_cat_type = enriched.category_type or self.brand_config.category_type
                if is_kids_product(
                    enriched.title,
                    category=enriched.category,
                    url=enriched.product_url,
                    detail_url=enriched.detail_url,
                    gender=enriched.gender,
                    tags=enriched.tags,
                    sizes=enriched.sizes,
                    category_type=enriched_cat_type,
                ):
                    skipped_kids += 1
                    continue

                if is_excluded_hosiery_or_socks(
                    enriched.title,
                    category=enriched.category,
                    url=enriched.product_url,
                    detail_url=enriched.detail_url,
                    tags=enriched.tags,
                ):
                    continue

                normalized = normalize_candidate(
                    enriched,
                    default_category_type=self.brand_config.category_type,
                    critical_threshold=self.critical_stock_threshold,
                )
                if normalized is None:
                    continue

                if self.require_store_discount and not has_qualifying_store_discount(
                    normalized.list_price,
                    normalized.current_price,
                    min_discount_percent=self.min_store_discount_percent,
                ):
                    skipped_non_discounted += 1
                    continue

                if normalized.external_id in seen_external_ids:
                    continue
                canon_url = canonicalize_product_url(normalized.product_url)
                if canon_url and canon_url in seen_canonical_urls:
                    continue
                title_key = canonicalize_dedupe_title(normalized.title)
                img_key = (normalized.image_url or "").strip()
                if title_key and img_key and (title_key, img_key) in seen_title_images:
                    continue
                seen_external_ids.add(normalized.external_id)
                if canon_url:
                    seen_canonical_urls.add(canon_url)
                if title_key and img_key:
                    seen_title_images.add((title_key, img_key))
                normalized_products.append(normalized)

            # 4. Kural motoru + toplu Supabase yazımı (partial durumda da toplanan veri kaydedilir)
            _persist_verified_products()

            # 5. Güvenli pasifleştirme: YALNIZCA eksiksiz, kırpılmamış, boş olmayan ve
            #    ani düşüş korumasına takılmayan `complete` taramalarda çalışır.
            if budget_exhausted:
                status = "partial"
                error_code = "SOFT_BUDGET_EXHAUSTED"
                deactivated_count = 0
            elif truncated:
                status = "partial"
                error_code = "SCRAPE_TRUNCATED"
                deactivated_count = 0
            elif not seen_external_ids:
                is_no_active_discounts = skipped_non_discounted > 0 or self._no_active_discounts_signal
                recent_runs = (
                    storage.fetch_recent_scrape_runs(self.brand_config.slug, limit=3)
                    if is_no_active_discounts and hasattr(storage, "fetch_recent_scrape_runs")
                    else []
                )
                if is_no_active_discounts and is_confirmed_no_discounts_from_runs(recent_runs):
                    try:
                        status = "complete"
                        error_code = "NO_ACTIVE_DISCOUNTS"
                        deactivated_count = storage.deactivate_unseen_products(
                            self.brand_config.slug,
                            effective_run_id,
                            (),
                            allow_empty_confirmed=True,
                        )
                    except DeactivationGuardTriggeredError as guard_exc:
                        status = "partial"
                        deactivated_count = 0
                        error_code = guard_exc.reason_code
                        error_detail = sanitize_error_detail(guard_exc)
                    except DeactivationPartialError as partial_exc:
                        status = "failed"
                        deactivated_count = partial_exc.deactivated_so_far
                        error_code = "DEACTIVATION_PARTIAL_ERROR"
                        error_detail = sanitize_error_detail(partial_exc)
                else:
                    status = "partial"
                    error_code = (
                        "NO_ACTIVE_DISCOUNTS"
                        if is_no_active_discounts
                        else "EMPTY_SCRAPE_RESULT"
                    )
                    deactivated_count = 0
            else:
                try:
                    status = "complete"
                    deactivated_count = storage.deactivate_unseen_products(
                        self.brand_config.slug,
                        effective_run_id,
                        tuple(seen_external_ids),
                    )
                except DeactivationGuardTriggeredError as guard_exc:
                    if (
                        guard_exc.reason_code == "EXCESSIVE_DEACTIVATION_DROP"
                        and hasattr(storage, "fetch_recent_scrape_runs")
                    ):
                        recent_runs = storage.fetch_recent_scrape_runs(
                            self.brand_config.slug,
                            limit=3,
                        )
                        if is_confirmed_catalog_drop_from_runs(
                            recent_runs,
                            len(seen_external_ids),
                        ):
                            try:
                                status = "complete"
                                deactivated_count = storage.deactivate_unseen_products(
                                    self.brand_config.slug,
                                    effective_run_id,
                                    tuple(seen_external_ids),
                                    allow_confirmed_drop=True,
                                )
                            except DeactivationPartialError as partial_exc:
                                status = "failed"
                                deactivated_count = partial_exc.deactivated_so_far
                                error_code = "DEACTIVATION_PARTIAL_ERROR"
                                error_detail = sanitize_error_detail(partial_exc)
                        else:
                            status = "partial"
                            deactivated_count = 0
                            error_code = guard_exc.reason_code
                            error_detail = sanitize_error_detail(guard_exc)
                    else:
                        status = "partial"
                        deactivated_count = 0
                        error_code = guard_exc.reason_code
                        error_detail = sanitize_error_detail(guard_exc)
                except DeactivationPartialError as partial_exc:
                    status = "failed"
                    deactivated_count = partial_exc.deactivated_so_far
                    error_code = "DEACTIVATION_PARTIAL_ERROR"
                    error_detail = sanitize_error_detail(partial_exc)

        except Exception as exc:
            status = "failed"
            deactivated_count = 0
            error_code = sanitize_error_code(exc)
            error_detail = sanitize_error_detail(exc)
            # Hata öncesinde doğrulanmış ürünler varsa onları koruyarak yaz;
            # görülmeyen mevcut aktif ürünleri ASLA pasifleştirme.
            if normalized_products and not upserts:
                try:
                    _persist_verified_products()
                except Exception:
                    pass

        finished_at = self._now_provider()
        if finished_at < started_at:
            finished_at = started_at
        duration_ms = max(0, int(round(self.budget.elapsed() * 1000)))

        run_record = ScrapeRunRecord(
            run_id=effective_run_id,
            group_name=self.brand_config.group,
            brand=self.brand_config.slug,
            status=status,
            started_at=started_at,
            finished_at=finished_at,
            duration_ms=duration_ms,
            scraped_count=len(normalized_products),
            upserted_count=len(upserts),
            deactivated_count=deactivated_count,
            events_created_count=len(emitted_events),
            skipped_kids_count=skipped_kids,
            budget_exhausted=budget_exhausted,
            error_code=error_code,
            error_detail=error_detail,
        )
        storage.record_scrape_run(run_record)

        return ScrapeExecutionResult(
            run=run_record,
            upserts=tuple(upserts),
            events=tuple(emitted_events),
            detail_order_genders=tuple(detail_order_genders),
            dry_run=storage.is_dry_run,
        )

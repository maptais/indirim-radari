"""Sahte saatli 210 sn bütçe kesintisi ve httpx.MockTransport HTTP dayanıklılık testleri."""

from __future__ import annotations

from collections.abc import Iterable
import json
import unittest

import httpx

from scraper.base import BaseScraper
from scraper.budget import BudgetExhaustedError, SoftBudgetTimer
from scraper.config import load_brand_registry
from scraper.http_client import SSRFBlockedError, SafeHttpClient
from scraper.models import ProductCandidate
from scraper.storage import DryRunStorage
from scraper.tests.test_rules_and_budget import FakeClock


class _ListingBudgetScraper(BaseScraper):
    """Liste aşamasında sahte saati ilerleterek bütçe kesintisini simüle eden tarayıcı."""

    def __init__(
        self,
        brand_config,
        *,
        fake_clock: FakeClock,
        advance_per_listing_item: float,
        total_items: int = 4,
        **kwargs,
    ) -> None:
        super().__init__(brand_config, clock=fake_clock, **kwargs)
        self.fake_clock = fake_clock
        self.advance_per_listing_item = advance_per_listing_item
        self.total_items = total_items
        self.listing_calls = 0
        self.detail_calls = 0

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        domain = self.brand_config.allowed_domains[0]
        genders = ("men", "women", "unisex")
        for idx in range(self.total_items):
            self.budget.ensure_budget()
            self.listing_calls += 1
            self.fake_clock.advance(self.advance_per_listing_item)
            yield ProductCandidate(
                brand=self.brand_config.slug,
                external_id=f"LST-{idx}",
                title=f"Liste Ürünü {idx}",
                gender=genders[idx % 3],
                product_url=f"https://{domain}/tr/p/lst-{idx}",
                list_price="1000.00",
                current_price="750.00",
                sizes=[{"size": "M", "status": "in_stock", "qty": 4}],
            )

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        self.budget.ensure_budget()
        self.detail_calls += 1
        return candidate


class _HttpJsonTestScraper(BaseScraper):
    """SafeHttpClient üzerinden liste ve detay JSON istekleri yapan hafif test tarayıcısı."""

    def __init__(
        self,
        brand_config,
        *,
        http_client: SafeHttpClient,
        clock: FakeClock | None = None,
        detail_paths: tuple[str, ...] = ("/api/detail/1", "/api/detail/2", "/api/detail/3"),
    ) -> None:
        super().__init__(brand_config, http_client=http_client, clock=clock)
        self.detail_paths = detail_paths

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        domain = self.brand_config.allowed_domains[0]
        payload = self.http.get_json(f"https://{domain}/api/listing")
        genders = ("men", "women", "unisex")
        for idx, item in enumerate(payload.get("items", [])):
            yield ProductCandidate(
                brand=self.brand_config.slug,
                external_id=str(item["id"]),
                title=str(item["title"]),
                gender=item.get("gender", genders[idx % 3]),
                product_url=f"https://{domain}/tr/p/{item['id']}",
                list_price=str(item.get("list_price", "1500.00")),
                current_price=str(item["price"]),
                detail_url=f"https://{domain}{item['detail_path']}",
                sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
            )

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        assert candidate.detail_url is not None
        detail = self.http.get_json(candidate.detail_url)
        if "sizes" in detail:
            candidate.sizes = detail["sizes"]
        return candidate


def _seed_existing_zara(storage: DryRunStorage) -> None:
    storage.seed_existing_rows(
        "zara",
        [
            {
                "id": "90000000-0000-4000-8000-000000000001",
                "brand": "zara",
                "external_id": "EXISTING-KEEP-1",
                "current_price": "999.00",
                "is_active": True,
                "last_seen_run_id": "prev-run-001",
            }
        ],
    )


class TestFakeClockBudgetAndHttpResilience(unittest.TestCase):
    def setUp(self) -> None:
        self.registry = load_brand_registry()
        self.zara_cfg = self.registry.get_brand("zara")

    def test_210s_budget_exhausted_during_listing_stage_saves_partial_and_stops_detail(self) -> None:
        fake_clock = FakeClock(start=100.0)
        storage = DryRunStorage()
        _seed_existing_zara(storage)

        # Her liste öğesi 110 sn sürer: 2. öğeden sonra 220 sn >= 210 sn olur;
        # 3. liste öğesi ve hiçbir detay isteği başlatılmaz, status='partial', deactivated_count=0.
        scraper = _ListingBudgetScraper(
            self.zara_cfg,
            fake_clock=fake_clock,
            advance_per_listing_item=110.0,
            total_items=4,
        )
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()

        self.assertEqual(scraper.listing_calls, 2)
        self.assertEqual(scraper.detail_calls, 0)
        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.deactivated_count, 0)
        self.assertEqual(storage.planned_deactivations, {})

    def test_210s_budget_exhausted_before_listing_starts_makes_zero_requests(self) -> None:
        fake_clock = FakeClock(start=500.0)
        budget = SoftBudgetTimer(soft_budget_seconds=210.0, clock=fake_clock)
        # Bütçe tarama başında safety margin ile hemen tükenmiş olsun
        calls = 0

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            return httpx.Response(200, json={"items": []})

        http = SafeHttpClient(
            self.zara_cfg.allowed_domains,
            budget=budget,
            transport=httpx.MockTransport(handler),
            http2=False,
        )
        storage = DryRunStorage()
        _seed_existing_zara(storage)

        class _PreExhaustedScraper(_HttpJsonTestScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                fake_clock.advance(210.0)
                return super().fetch_listing_candidates(section=section)

        scraper = _PreExhaustedScraper(self.zara_cfg, http_client=http, clock=fake_clock)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(calls, 0)
        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.deactivated_count, 0)

    def test_210s_budget_exhausted_during_detail_stage_stops_new_http_requests(self) -> None:
        fake_clock = FakeClock(start=0.0)
        requested_paths: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            requested_paths.append(path)
            if path == "/api/listing":
                fake_clock.advance(10.0)
                return httpx.Response(
                    200,
                    json={
                        "items": [
                            {"id": "P1", "title": "Ceket", "gender": "men", "price": "900.00", "detail_path": "/api/detail/1"},
                            {"id": "P2", "title": "Elbise", "gender": "women", "price": "850.00", "detail_path": "/api/detail/2"},
                            {"id": "P3", "title": "Şapka", "gender": "unisex", "price": "300.00", "detail_path": "/api/detail/3"},
                        ]
                    },
                )
            # Her detay isteği 105 sn: 10 + 105 + 105 = 220 >= 210 -> 3. detay isteği hiç atılmaz
            fake_clock.advance(105.0)
            return httpx.Response(
                200,
                json={"sizes": [{"size": "M", "status": "in_stock", "qty": 4}]},
            )

        http = SafeHttpClient(
            self.zara_cfg.allowed_domains,
            transport=httpx.MockTransport(handler),
            http2=False,
            retry_backoff_seconds=0.0,
        )
        storage = DryRunStorage()
        _seed_existing_zara(storage)
        scraper = _HttpJsonTestScraper(self.zara_cfg, http_client=http, clock=fake_clock)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(requested_paths, ["/api/listing", "/api/detail/1", "/api/detail/2"])
        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.scraped_count, 2)
        self.assertEqual(result.run.upserted_count, 2)
        self.assertEqual(result.run.deactivated_count, 0)
        self.assertEqual(storage.planned_deactivations, {})

    def test_http_429_with_retry_after_succeeds_after_backoff(self) -> None:
        fake_clock = FakeClock(start=0.0)
        budget = SoftBudgetTimer(soft_budget_seconds=210.0, clock=fake_clock)
        sleeps: list[float] = []
        attempts = 0

        def _fake_sleep(sec: float) -> None:
            sleeps.append(sec)
            fake_clock.advance(sec)

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                return httpx.Response(429, headers={"Retry-After": "3"})
            return httpx.Response(200, json={"ok": True, "attempt": attempts})

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            budget=budget,
            max_retries=2,
            retry_backoff_seconds=1.0,
            sleep=_fake_sleep,
            transport=httpx.MockTransport(handler),
            http2=False,
        ) as client:
            data = client.get_json("https://www.zara.com/tr/api/test")

        self.assertEqual(attempts, 2)
        self.assertEqual(sleeps, [3.0])
        self.assertEqual(data, {"ok": True, "attempt": 2})

    def test_http_429_retry_after_blocked_when_remaining_budget_insufficient(self) -> None:
        fake_clock = FakeClock(start=0.0)
        budget = SoftBudgetTimer(soft_budget_seconds=210.0, clock=fake_clock)
        sleeps: list[float] = []
        attempts = 0

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            # 207 sn harcandı -> yalnızca 3 sn kaldı; Retry-After: 5 sn bütçeyi aşar.
            fake_clock.advance(207.0)
            return httpx.Response(429, headers={"Retry-After": "5"})

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            budget=budget,
            max_retries=2,
            retry_backoff_seconds=1.0,
            sleep=sleeps.append,
            transport=httpx.MockTransport(handler),
            http2=False,
        ) as client:
            with self.assertRaises(BudgetExhaustedError):
                client.get("https://www.zara.com/tr/api/test")

        self.assertEqual(attempts, 1)
        self.assertEqual(sleeps, [])
        self.assertTrue(budget.is_exhausted())

    def test_http_500_502_503_transient_recovery_and_persistent_failure(self) -> None:
        # 1. Geçici 502 + 503 sonrası 3. denemede 200 OK
        transient_attempts = 0
        sleeps: list[float] = []

        def transient_handler(request: httpx.Request) -> httpx.Response:
            nonlocal transient_attempts
            transient_attempts += 1
            if transient_attempts == 1:
                return httpx.Response(502)
            if transient_attempts == 2:
                return httpx.Response(503)
            return httpx.Response(200, json={"recovered": True})

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            max_retries=2,
            retry_backoff_seconds=0.5,
            sleep=sleeps.append,
            transport=httpx.MockTransport(transient_handler),
            http2=False,
        ) as client:
            res = client.get_json("https://www.zara.com/tr/api/transient")
        self.assertEqual(res, {"recovered": True})
        self.assertEqual(transient_attempts, 3)
        self.assertEqual(sleeps, [0.5, 1.0])

        # 2. Kalıcı 500, 502 ve 503 hataları BaseScraper'da failed + HTTP_5xx üretir, pasifleştirme 0 kalır
        for status_code in (500, 502, 503):
            with self.subTest(status_code=status_code):
                call_count = 0

                def fail_handler(request: httpx.Request, code: int = status_code) -> httpx.Response:
                    nonlocal call_count
                    call_count += 1
                    return httpx.Response(code, json={"error": "upstream down"})

                http = SafeHttpClient(
                    self.zara_cfg.allowed_domains,
                    max_retries=1,
                    retry_backoff_seconds=0.0,
                    transport=httpx.MockTransport(fail_handler),
                    http2=False,
                )
                storage = DryRunStorage()
                _seed_existing_zara(storage)
                scraper = _HttpJsonTestScraper(self.zara_cfg, http_client=http)
                try:
                    run_res = scraper.run(storage, section="all")
                finally:
                    scraper.close()
                    http.close()

                self.assertEqual(call_count, 2)  # 1 ilk istek + 1 retry
                self.assertEqual(run_res.run.status, "failed")
                self.assertEqual(run_res.run.error_code, f"HTTP_{status_code}")
                self.assertEqual(run_res.run.deactivated_count, 0)
                self.assertEqual(storage.planned_deactivations, {})

    def test_http_read_timeout_and_connect_timeout_resilience(self) -> None:
        # 1. ReadTimeout ilk denemede olur, 2. denemede başarılı döner
        read_attempts = 0
        sleeps: list[float] = []

        def read_timeout_handler(request: httpx.Request) -> httpx.Response:
            nonlocal read_attempts
            read_attempts += 1
            if read_attempts == 1:
                raise httpx.ReadTimeout("read timed out", request=request)
            return httpx.Response(200, json={"ok": "after-timeout"})

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            max_retries=2,
            retry_backoff_seconds=0.25,
            sleep=sleeps.append,
            transport=httpx.MockTransport(read_timeout_handler),
            http2=False,
        ) as client:
            payload = client.get_json("https://www.zara.com/tr/api/read")
        self.assertEqual(payload, {"ok": "after-timeout"})
        self.assertEqual(read_attempts, 2)
        self.assertEqual(sleeps, [0.25])

        # 2. Kalıcı ConnectTimeout -> BaseScraper status='failed', error_code='HTTP_TIMEOUT', 0 pasifleştirme
        connect_attempts = 0

        def connect_timeout_handler(request: httpx.Request) -> httpx.Response:
            nonlocal connect_attempts
            connect_attempts += 1
            raise httpx.ConnectTimeout("connect timed out", request=request)

        http = SafeHttpClient(
            self.zara_cfg.allowed_domains,
            max_retries=1,
            retry_backoff_seconds=0.0,
            transport=httpx.MockTransport(connect_timeout_handler),
            http2=False,
        )
        storage = DryRunStorage()
        _seed_existing_zara(storage)
        scraper = _HttpJsonTestScraper(self.zara_cfg, http_client=http)
        try:
            run_res = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(connect_attempts, 2)
        self.assertEqual(run_res.run.status, "failed")
        self.assertEqual(run_res.run.error_code, "HTTP_TIMEOUT")
        self.assertEqual(run_res.run.deactivated_count, 0)

        # 3. Zaman aşımı sonrası kalan bütçe retry backoff'a yetmezse BudgetExhaustedError yükselir
        fake_clock = FakeClock(start=0.0)
        budget = SoftBudgetTimer(soft_budget_seconds=210.0, clock=fake_clock)
        retry_sleeps: list[float] = []

        def late_timeout_handler(request: httpx.Request) -> httpx.Response:
            fake_clock.advance(209.5)
            raise httpx.ReadTimeout("late read timeout", request=request)

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            budget=budget,
            max_retries=2,
            retry_backoff_seconds=1.0,
            sleep=retry_sleeps.append,
            transport=httpx.MockTransport(late_timeout_handler),
            http2=False,
        ) as client:
            with self.assertRaises(BudgetExhaustedError):
                client.get("https://www.zara.com/tr/api/late-timeout")
        self.assertEqual(retry_sleeps, [])

    def test_malformed_json_response_fails_gracefully_with_json_decode_error(self) -> None:
        malformed_bodies = [
            b"{broken json: [1, 2",
            b"<html><body>502 Bad Gateway</body></html>",
            b"",
        ]
        for body in malformed_bodies:
            with self.subTest(body=body):
                def bad_json_handler(request: httpx.Request, raw: bytes = body) -> httpx.Response:
                    return httpx.Response(
                        200,
                        content=raw,
                        headers={"content-type": "application/json"},
                    )

                # SafeHttpClient.get_json doğrudan json.JSONDecodeError yükseltir
                with SafeHttpClient(
                    self.zara_cfg.allowed_domains,
                    transport=httpx.MockTransport(bad_json_handler),
                    http2=False,
                ) as client:
                    with self.assertRaises(json.JSONDecodeError):
                        client.get_json("https://www.zara.com/tr/api/listing")

                # BaseScraper.run kontrollü şekilde failed + JSON_DECODE_ERROR kaydeder
                http = SafeHttpClient(
                    self.zara_cfg.allowed_domains,
                    transport=httpx.MockTransport(bad_json_handler),
                    http2=False,
                )
                storage = DryRunStorage()
                _seed_existing_zara(storage)
                scraper = _HttpJsonTestScraper(self.zara_cfg, http_client=http)
                try:
                    run_res = scraper.run(storage, section="all")
                finally:
                    scraper.close()
                    http.close()

                self.assertEqual(run_res.run.status, "failed")
                self.assertEqual(run_res.run.error_code, "JSON_DECODE_ERROR")
                self.assertEqual(run_res.run.deactivated_count, 0)
                self.assertEqual(storage.planned_deactivations, {})

    def test_ssrf_redirect_blocks_external_domain_http_downgrade_and_ip(self) -> None:
        redirect_targets = [
            "https://evil.example.com/exfiltrate",
            "http://www.zara.com/tr/insecure-downgrade",
            "https://127.0.0.1/admin",
            "https://169.254.169.254/latest/meta-data/",
            "https://[::1]/internal",
        ]
        for target in redirect_targets:
            with self.subTest(redirect_target=target):
                requested: list[str] = []

                def redirect_handler(
                    request: httpx.Request,
                    loc: str = target,
                ) -> httpx.Response:
                    requested.append(str(request.url))
                    return httpx.Response(302, headers={"location": loc})

                # 1. SafeHttpClient yönlendirme hedefini asla takip etmeden SSRFBlockedError verir
                with SafeHttpClient(
                    self.zara_cfg.allowed_domains,
                    transport=httpx.MockTransport(redirect_handler),
                    http2=False,
                ) as client:
                    with self.assertRaises(SSRFBlockedError):
                        client.get("https://www.zara.com/api/listing")
                self.assertEqual(requested, ["https://www.zara.com/api/listing"])

                # 2. BaseScraper.run SSRF_BLOCKED ile güvenli şekilde failed döner, pasifleştirme yapmaz
                scraper_requested: list[str] = []

                def scraper_redirect_handler(
                    request: httpx.Request,
                    loc: str = target,
                ) -> httpx.Response:
                    scraper_requested.append(str(request.url))
                    return httpx.Response(302, headers={"location": loc})

                http = SafeHttpClient(
                    self.zara_cfg.allowed_domains,
                    transport=httpx.MockTransport(scraper_redirect_handler),
                    http2=False,
                )
                storage = DryRunStorage()
                _seed_existing_zara(storage)
                scraper = _HttpJsonTestScraper(self.zara_cfg, http_client=http)
                try:
                    run_res = scraper.run(storage, section="all")
                finally:
                    scraper.close()
                    http.close()

                self.assertEqual(scraper_requested, ["https://www.zara.com/api/listing"])
                self.assertEqual(run_res.run.status, "failed")
                self.assertEqual(run_res.run.error_code, "SSRF_BLOCKED")
                self.assertEqual(run_res.run.deactivated_count, 0)

    def test_too_many_redirects_on_allowed_domain_fails_cleanly(self) -> None:
        hop_count = 0

        def loop_handler(request: httpx.Request) -> httpx.Response:
            nonlocal hop_count
            hop_count += 1
            return httpx.Response(
                302,
                headers={"location": f"https://www.zara.com/api/listing?hop={hop_count}"},
            )

        with SafeHttpClient(
            self.zara_cfg.allowed_domains,
            max_redirects=2,
            transport=httpx.MockTransport(loop_handler),
            http2=False,
        ) as client:
            with self.assertRaises(httpx.TooManyRedirects):
                client.get("https://www.zara.com/api/listing")

        self.assertEqual(hop_count, 3)  # ilk istek + 2 izinli hop, 3. hop reddedilir


if __name__ == "__main__":
    unittest.main()

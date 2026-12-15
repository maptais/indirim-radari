"""config/brands.json kayıt defteri ve SSRF alan adı koruması testleri."""

from __future__ import annotations

import unittest

import httpx

from scraper.config import load_brand_registry
from scraper.http_client import SSRFBlockedError, SafeHttpClient, validate_allowed_url


class TestBrandRegistry(unittest.TestCase):
    def test_loads_single_source_brands_json(self) -> None:
        registry = load_brand_registry()
        self.assertEqual(registry.schema_version, "1.0.0")
        self.assertEqual(registry.soft_budget_seconds, 210)
        self.assertEqual(registry.adult_genders, ("men", "women", "unisex"))
        self.assertEqual(len(registry.groups), 5)
        self.assertEqual(len(registry.brands), 20)
        self.assertEqual(
            registry.list_group_ids(),
            ("inditex", "eren", "mango/trendyol", "independent_clothing", "independent_shoes"),
        )

    def test_resolve_by_group_and_brand(self) -> None:
        registry = load_brand_registry()
        inditex = registry.resolve_brands(group="inditex")
        self.assertEqual(
            [b.slug for b in inditex],
            ["zara", "pullandbear", "bershka", "lefties", "massimodutti"],
        )

        fashfed = registry.resolve_brands(brand="fashfed")
        self.assertEqual([b.slug for b in fashfed], ["fashfed"])

        with self.assertRaises(ValueError):
            registry.resolve_brands(group="eren", brand="zara")

        with self.assertRaises(KeyError):
            registry.resolve_brands(brand="nonexistent_brand")


class TestSSRFProtection(unittest.TestCase):
    def setUp(self) -> None:
        self.allowed = ("www.zara.com", "static.zara.net")

    def test_allows_https_on_exact_allowed_domain(self) -> None:
        url = "https://www.zara.com/tr/tr/categories?ajax=true"
        self.assertEqual(validate_allowed_url(url, self.allowed), url)
        self.assertEqual(
            validate_allowed_url("https://static.zara.net:443/img/a.jpg", self.allowed),
            "https://static.zara.net:443/img/a.jpg",
        )

    def test_blocks_non_https_schemes(self) -> None:
        for bad_url in (
            "http://www.zara.com/tr/",
            "ftp://www.zara.com/file",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
        ):
            with self.subTest(url=bad_url):
                with self.assertRaises(SSRFBlockedError):
                    validate_allowed_url(bad_url, self.allowed)

    def test_blocks_unlisted_domains_and_spoofing(self) -> None:
        for bad_url in (
            "https://evil.example.com/tr/",
            "https://www.zara.com.evil.com/tr/",
            "https://evilwww.zara.com/tr/",
            "https://zara.com/tr/",
            "https://sub.www.zara.com/tr/",
        ):
            with self.subTest(url=bad_url):
                with self.assertRaises(SSRFBlockedError):
                    validate_allowed_url(bad_url, self.allowed)

    def test_blocks_ip_localhost_credentials_and_non_443_ports(self) -> None:
        for bad_url in (
            "https://127.0.0.1/admin",
            "https://169.254.169.254/latest/meta-data/",
            "https://[::1]/",
            "https://localhost/secret",
            "https://service.local/secret",
            "https://user:pass@www.zara.com/tr/",
            "https://www.zara.com:8443/tr/",
            "https://www.zara.com/tr/ bad space",
        ):
            with self.subTest(url=bad_url):
                with self.assertRaises(SSRFBlockedError):
                    validate_allowed_url(bad_url, self.allowed)

    def test_safe_http_client_blocks_disallowed_redirect_without_following(self) -> None:
        requested_urls: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requested_urls.append(str(request.url))
            if str(request.url) == "https://www.zara.com/redirect-evil":
                return httpx.Response(
                    302,
                    headers={"location": "https://169.254.169.254/latest/meta-data/"},
                )
            if str(request.url) == "https://www.zara.com/redirect-http":
                return httpx.Response(
                    301,
                    headers={"location": "http://www.zara.com/tr/"},
                )
            if str(request.url) == "https://www.zara.com/redirect-ok":
                return httpx.Response(
                    302,
                    headers={"location": "https://static.zara.net/ok.json"},
                )
            return httpx.Response(200, json={"ok": True})

        transport = httpx.MockTransport(handler)
        with SafeHttpClient(self.allowed, transport=transport, http2=False) as client:
            with self.assertRaises(SSRFBlockedError):
                client.get("https://www.zara.com/redirect-evil")
            self.assertEqual(requested_urls, ["https://www.zara.com/redirect-evil"])

            with self.assertRaises(SSRFBlockedError):
                client.get("https://www.zara.com/redirect-http")

            resp = client.get("https://www.zara.com/redirect-ok")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json(), {"ok": True})


if __name__ == "__main__":
    unittest.main()

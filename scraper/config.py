"""Tek kaynak marka kayıt defteri (`config/brands.json`) yükleyicisi ve doğrulayıcısı."""

from __future__ import annotations

from dataclasses import dataclass
import ipaddress
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from scraper.models import ADULT_GENDERS, VALID_CATEGORY_TYPES

DEFAULT_BRANDS_CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "brands.json"
_HOSTNAME_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")


def _validate_domain_name(domain: str) -> str:
    if not isinstance(domain, str):
        raise ValueError(f"Alan adı metin olmalıdır: {domain!r}")
    normalized = domain.strip().lower().rstrip(".")
    if not normalized or "/" in normalized or ":" in normalized or "*" in normalized:
        raise ValueError(f"Geçersiz izinli alan adı: {domain!r}")
    if normalized == "localhost" or normalized.endswith(".localhost") or normalized.endswith(".local"):
        raise ValueError(f"Yerel alan adı izin listesinde olamaz: {domain!r}")
    try:
        ipaddress.ip_address(normalized)
    except ValueError:
        pass
    else:
        raise ValueError(f"IP adresi izin listesinde olamaz: {domain!r}")
    if not _HOSTNAME_RE.match(normalized):
        raise ValueError(f"Geçersiz alan adı biçimi: {domain!r}")
    return normalized


@dataclass(frozen=True)
class GroupConfig:
    """`config/brands.json` içindeki paralel tarama grubu tanımı."""

    id: str
    label: str
    brands: tuple[str, ...]


@dataclass(frozen=True)
class BrandConfig:
    """`config/brands.json` içindeki tek marka tanımı."""

    slug: str
    name: str
    group: str
    category_type: str
    base_url: str
    allowed_domains: tuple[str, ...]
    soft_budget_seconds: int
    enabled: bool = True


@dataclass(frozen=True)
class BrandRegistry:
    """Doğrulanmış tek kaynak marka ve grup kayıt defteri."""

    schema_version: str
    soft_budget_seconds: int
    adult_genders: tuple[str, ...]
    groups: tuple[GroupConfig, ...]
    brands: tuple[BrandConfig, ...]
    _brands_by_slug: dict[str, BrandConfig]
    _groups_by_id: dict[str, GroupConfig]

    def get_brand(self, slug: str) -> BrandConfig:
        key = slug.strip().lower()
        if key not in self._brands_by_slug:
            raise KeyError(f"Bilinmeyen marka slug'ı: {slug!r}")
        return self._brands_by_slug[key]

    def get_group(self, group_id: str) -> GroupConfig:
        key = group_id.strip()
        if key not in self._groups_by_id:
            raise KeyError(f"Bilinmeyen grup kimliği: {group_id!r}")
        return self._groups_by_id[key]

    def list_group_ids(self) -> tuple[str, ...]:
        return tuple(group.id for group in self.groups)

    def list_brand_slugs(self, *, enabled_only: bool = True) -> tuple[str, ...]:
        return tuple(
            brand.slug
            for brand in self.brands
            if (not enabled_only or brand.enabled)
        )

    def resolve_brands(
        self,
        *,
        group: str | None = None,
        brand: str | None = None,
        enabled_only: bool = True,
    ) -> list[BrandConfig]:
        """CLI `--group` / `--brand` filtrelerine göre hedef marka listesini çözer."""
        if brand is not None:
            resolved = self.get_brand(brand)
            if group is not None:
                self.get_group(group)
                if resolved.group != group:
                    raise ValueError(
                        f"Marka {resolved.slug!r}, {group!r} grubuna ait değil "
                        f"(kayıtlı grup: {resolved.group!r})."
                    )
            if enabled_only and not resolved.enabled:
                return []
            return [resolved]

        if group is not None:
            group_cfg = self.get_group(group)
            selected = [self.get_brand(slug) for slug in group_cfg.brands]
        else:
            selected = list(self.brands)

        if enabled_only:
            selected = [item for item in selected if item.enabled]
        return selected


def load_brand_registry(config_path: str | Path | None = None) -> BrandRegistry:
    """`config/brands.json` dosyasını okur ve tüm sözleşme kurallarına göre doğrular."""
    path = Path(config_path) if config_path is not None else DEFAULT_BRANDS_CONFIG_PATH
    with path.open("r", encoding="utf-8") as fh:
        raw = json.load(fh)

    if not isinstance(raw, dict):
        raise ValueError("brands.json kök nesnesi sözlük olmalıdır.")

    schema_version = str(raw.get("schema_version", "")).strip()
    if not schema_version:
        raise ValueError("brands.json içinde schema_version zorunludur.")

    default_budget = raw.get("soft_budget_seconds")
    if isinstance(default_budget, bool) or not isinstance(default_budget, int) or default_budget <= 0:
        raise ValueError(f"Geçersiz soft_budget_seconds: {default_budget!r}")

    raw_genders = raw.get("adult_genders")
    if not isinstance(raw_genders, list) or tuple(raw_genders) != ADULT_GENDERS:
        raise ValueError(f"adult_genders mutlaka {list(ADULT_GENDERS)} olmalıdır.")

    raw_groups = raw.get("groups")
    raw_brands = raw.get("brands")
    if not isinstance(raw_groups, list) or not raw_groups:
        raise ValueError("brands.json içinde en az bir grup tanımlı olmalıdır.")
    if not isinstance(raw_brands, list) or not raw_brands:
        raise ValueError("brands.json içinde en az bir marka tanımlı olmalıdır.")

    groups: list[GroupConfig] = []
    groups_by_id: dict[str, GroupConfig] = {}
    for entry in raw_groups:
        if not isinstance(entry, dict):
            raise ValueError("Grup tanımı sözlük olmalıdır.")
        gid = str(entry.get("id", "")).strip()
        label = str(entry.get("label", "")).strip()
        g_brands = entry.get("brands")
        if not gid or not label or not isinstance(g_brands, list) or not g_brands:
            raise ValueError(f"Eksik grup tanımı: {entry!r}")
        if gid in groups_by_id:
            raise ValueError(f"Mükerrer grup kimliği: {gid!r}")
        group_cfg = GroupConfig(
            id=gid,
            label=label,
            brands=tuple(str(b).strip().lower() for b in g_brands),
        )
        groups.append(group_cfg)
        groups_by_id[gid] = group_cfg

    brands: list[BrandConfig] = []
    brands_by_slug: dict[str, BrandConfig] = {}
    for entry in raw_brands:
        if not isinstance(entry, dict):
            raise ValueError("Marka tanımı sözlük olmalıdır.")
        slug = str(entry.get("slug", "")).strip().lower()
        name = str(entry.get("name", "")).strip()
        group_id = str(entry.get("group", "")).strip()
        category_type = str(entry.get("category_type", "")).strip()
        base_url = str(entry.get("base_url", "")).strip()
        raw_domains = entry.get("allowed_domains")
        budget = entry.get("soft_budget_seconds", default_budget)
        enabled = bool(entry.get("enabled", True))

        if not slug or not name:
            raise ValueError(f"Marka slug/name eksik: {entry!r}")
        if slug in brands_by_slug:
            raise ValueError(f"Mükerrer marka slug'ı: {slug!r}")
        if group_id not in groups_by_id:
            raise ValueError(f"{slug!r} markasının grubu bulunamadı: {group_id!r}")
        if category_type not in VALID_CATEGORY_TYPES:
            raise ValueError(f"{slug!r} için geçersiz category_type: {category_type!r}")
        if isinstance(budget, bool) or not isinstance(budget, int) or budget <= 0:
            raise ValueError(f"{slug!r} için geçersiz soft_budget_seconds: {budget!r}")
        if not isinstance(raw_domains, list) or not raw_domains:
            raise ValueError(f"{slug!r} için allowed_domains boş olamaz.")

        allowed_domains = tuple(dict.fromkeys(_validate_domain_name(d) for d in raw_domains))

        parsed_base = urlsplit(base_url)
        if parsed_base.scheme.lower() != "https" or not parsed_base.hostname:
            raise ValueError(f"{slug!r} base_url yalnızca https:// olmalıdır: {base_url!r}")
        base_host = parsed_base.hostname.lower().rstrip(".")
        if base_host not in allowed_domains:
            raise ValueError(
                f"{slug!r} base_url alan adı ({base_host!r}) allowed_domains içinde olmalıdır."
            )

        brand_cfg = BrandConfig(
            slug=slug,
            name=name,
            group=group_id,
            category_type=category_type,
            base_url=base_url,
            allowed_domains=allowed_domains,
            soft_budget_seconds=budget,
            enabled=enabled,
        )
        brands.append(brand_cfg)
        brands_by_slug[slug] = brand_cfg

    for group_cfg in groups:
        for slug in group_cfg.brands:
            if slug not in brands_by_slug:
                raise ValueError(
                    f"{group_cfg.id!r} grubundaki {slug!r} markası brands listesinde yok."
                )
            if brands_by_slug[slug].group != group_cfg.id:
                raise ValueError(
                    f"{slug!r} marka grubu uyuşmuyor: {brands_by_slug[slug].group!r} != {group_cfg.id!r}"
                )

    return BrandRegistry(
        schema_version=schema_version,
        soft_budget_seconds=default_budget,
        adult_genders=tuple(raw_genders),
        groups=tuple(groups),
        brands=tuple(brands),
        _brands_by_slug=brands_by_slug,
        _groups_by_id=groups_by_id,
    )

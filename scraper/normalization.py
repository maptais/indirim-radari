"""Yetişkin normalizasyonu, çocuk ürün filtresi, beden/stok dönüşümü ve dengeli cinsiyet sıralaması."""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Iterable, Mapping, Sequence
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import re
from typing import Any, TypeVar
import unicodedata
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

from scraper.models import (
    ADULT_GENDERS,
    VALID_CATEGORY_TYPES,
    NormalizedProduct,
    ProductCandidate,
    SizeStock,
)

T = TypeVar("T")

_TR_LOWER_TABLE = str.maketrans({
    "I": "ı",
    "İ": "i",
    "Ş": "ş",
    "Ğ": "ğ",
    "Ü": "ü",
    "Ö": "ö",
    "Ç": "ç",
})

_ASCII_FOLD_TABLE = str.maketrans({
    "ı": "i",
    "ş": "s",
    "ğ": "g",
    "ü": "u",
    "ö": "o",
    "ç": "c",
})

# Yetişkin ürünlerde sık geçen yanlış-pozitif ifadeler (eşleşmeden önce temizlenir)
_ADULT_SAFE_PHRASES_RE = re.compile(
    r"\b(?:"
    r"bebek\s+mavisi|bebek\s+pembesi|bebek\s+sarisi|bebek\s+yesili|"
    r"baby\s+blue|baby\s+pink|baby\s+yellow|baby\s+doll|babydoll|"
    r"boyfriend|girlfriend|tomboy|cowboy|playboy|bellboy|"
    r"uzun\s+boy|kisa\s+boy|midi\s+boy|maxi\s+boy|mini\s+boy|tam\s+boy|"
    r"bilek\s+boy|diz\s+boy|orta\s+boy|buyuk\s+boy|kucuk\s+boy|tek\s+boy|"
    r"standart\s+boy|normal\s+boy|crop\s+boy|galatasaray\s+gs"
    r")\b"
)

# Başlık, kategori veya etiketlerde çocuk/bebek/junior belirten kesin kalıplar
_KIDS_TEXT_RE = re.compile(
    r"(?:"
    r"\b(?:cocuk\w*|cocug\w*|bebek\w*|yenidogan\w*|ilkokul\w*|kres|okul\s+oncesi)\b|"
    r"\b(?:kiz\s+cocuk\w*|erkek\s+cocuk\w*|kiz\s+bebek\w*|erkek\s+bebek\w*|genc\s+kiz\w*|genc\s+erkek\w*)\b|"
    r"\b(?:ninos?|ninas?|bebes?|infantil(?:es)?)\b|"
    r"\b(?:kids?|child(?:ren)?|bab(?:y|ies)|infant|toddler|newborn|junior|juniors|jr|youth|preteen|tween|teen|teens)\b|"
    r"\b(?:boys|boy['’]s|little\s+boy|big\s+boy|girls|girl['’]s|little\s+girl|big\s+girl)\b|"
    r"\b(?:little\s+kids?|big\s+kids?|preschool|pre-school|grade\s+school)\b|"
    r"\b(?:zara\s+mini|mango\s+mini|baby\s+mini|kids\s+mini)\b|"
    r"\((?:gs|ps|td|bg|gg|jr)\)|"
    r"\b(?:gs|ps|td)\b"
    r")"
)

# Kategori/etiket/URL bağlamında tekil "kız" belirteci
_KIDS_CATEGORY_ONLY_RE = re.compile(r"\b(?:kiz|kizlar)\b")

# Yaş / ay aralığı kalıpları (örn: "2-3 yaş", "6-12 ay", "8 yaş", "3-6m", "10-12 yrs")
_KIDS_AGE_PATTERN_RE = re.compile(
    r"\b(?:"
    r"\d{1,2}\s*[-–/]\s*\d{1,2}\s*(?:yas|ay|months?|mos?|years?|yrs?)\b|"
    r"(?:0|1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16)\s*yas\b|"
    r"(?:0|3|6|9|12|18|24|36)\s*[-–/]\s*(?:3|6|9|12|18|24|36)\s*(?:m|ay)\b"
    r")"
)

# URL yol/sorgu segmentlerinde çocuk bölümü kalıpları
_KIDS_URL_SEGMENT_RE = re.compile(
    r"(?:^|[-_/])(?:"
    r"kids?|cocuk\w*|cocug\w*|bebek\w*|baby|babies|junior|juniors|jr|infant|toddler|newborn|"
    r"boys?|girls?|kiz|kizlar|ninos?|ninas?|bebes?|infantil(?:es)?|"
    r"youth|teen|teens|kiz-cocuk\w*|erkek-cocuk\w*|kiz-bebek\w*|erkek-bebek\w*|"
    r"genc-kiz\w*|genc-erkek\w*|yenidogan\w*|mini-kids"
    r")(?:$|[-_/])"
)

# Açık yaş/ay/cm çocuk beden etiketi (beden listesinde tek bir eşleşme bile çocuk ürünüdür)
_KIDS_EXPLICIT_AGE_SIZE_RE = re.compile(
    r"^(?:"
    r"\d{1,2}\s*[-–/]\s*\d{1,2}\s*(?:y|yr|yrs|yas|m|mo|mos|ay)$|"
    r"\d{1,2}\s*(?:yas|ay|yr|yrs|mo|mos)$|"
    r"(?:0|3|6|9|12|18|24|36)\s*m$|"
    r"(?:2|3|4|5|6|7|8|9|10|11|12|13|14|15|16)\s*y$|"
    r"(?:50|56|62|68|74|80|86|92|98|104|110|116|122|128|134|140|146|152|158|164)"
    r"(?:\s*[-–/]\s*(?:56|62|68|74|80|86|92|98|104|110|116|122|128|134|140|146|152|158|164|170))?\s*cm$"
    r")"
)

# Çocuk beden etiketleri (örn: "3-4 yaş", "4-5Y", "6-9M", "98-104 cm", "110/116")
_KIDS_SIZE_LABEL_RE = re.compile(
    r"^(?:"
    r"\d{1,2}\s*[-–/]\s*\d{1,2}\s*(?:y|yr|yrs|yas|m|mo|mos|ay)$|"
    r"\d{1,2}\s*(?:yas|ay)$|"
    r"(?:50|56|62|68|74|80|86|92|98|104|110|116|122|128|134|140|146|152|158|164)"
    r"(?:\s*[-–/]\s*(?:56|62|68|74|80|86|92|98|104|110|116|122|128|134|140|146|152|158|164|170))?\s*(?:cm)?$"
    r")"
)

_SHOE_CONTEXT_RE = re.compile(
    r"\b(?:"
    r"ayakkabi|sneaker|sneakers|bot|cizme|terlik|sandalet|loafer|espadril|krampon|"
    r"shoe|shoes|footwear|boot|boots|trainer|trainers|slipper|sandal|runner"
    r")\b"
)
_SHOE_EU_NUM_RE = re.compile(
    r"^(?:(?:eur|eu|tr|fr)\s*[:\-]?\s*)?(\d{2})(?:[.,]\d{1,2}|\s*[\-\s]\s*[12]/[23])?(?:\s*(?:eur|eu|tr|fr))?$"
)
_SHOE_EU_RANGE_NUM_RE = re.compile(
    r"^(?:(?:eur|eu|tr|fr)\s*[:\-]?\s*)?(\d{2})\s*[-/]\s*(\d{2})(?:\s*(?:eur|eu|tr|fr))?$"
)

_WOMEN_TOKENS: frozenset[str] = frozenset({
    "women",
    "woman",
    "womens",
    "women's",
    "female",
    "kadin",
    "kadinlar",
    "bayan",
    "lady",
    "ladies",
    "w",
    "f",
})

_MEN_TOKENS: frozenset[str] = frozenset({
    "men",
    "man",
    "mens",
    "men's",
    "male",
    "erkek",
    "erkekler",
    "bay",
    "m",
})

_UNISEX_TOKENS: frozenset[str] = frozenset({
    "unisex",
    "both",
    "all",
    "neutral",
    "her ikisi",
    "kadin/erkek",
    "erkek/kadin",
    "kadin-erkek",
    "erkek-kadin",
    "u",
})

_KIDS_GENDER_TOKENS: frozenset[str] = frozenset({
    "kids",
    "kid",
    "child",
    "children",
    "cocuk",
    "cocuklar",
    "bebek",
    "bebekler",
    "baby",
    "bebe",
    "bebes",
    "infant",
    "infantil",
    "infantiles",
    "toddler",
    "junior",
    "juniors",
    "jr",
    "boy",
    "boys",
    "girl",
    "girls",
    "nino",
    "ninos",
    "nina",
    "ninas",
    "kiz",
    "kizlar",
    "kiz cocuk",
    "erkek cocuk",
    "kiz bebek",
    "erkek bebek",
    "genc kiz",
    "genc erkek",
    "youth",
    "teen",
    "teens",
    "newborn",
    "yenidogan",
})

_SIZE_STATUS_ALIASES: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "ok": "in_stock",
    "stock": "in_stock",
    "critical": "critical",
    "low": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "few_left": "critical",
    "last_items": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "out": "out_of_stock",
    "oos": "out_of_stock",
    "sold_out": "out_of_stock",
    "soldout": "out_of_stock",
    "unavailable": "out_of_stock",
    "none": "out_of_stock",
    "unknown": "unknown",
}

_STATUS_PRIORITY: dict[str, int] = {
    "in_stock": 3,
    "critical": 2,
    "out_of_stock": 1,
    "unknown": 0,
}

_STANDARD_SIZE_ALIASES: dict[str, str] = {
    "3XS": "XXXS",
    "XXXS": "XXXS",
    "XXX-S": "XXXS",
    "XXXSMALL": "XXXS",
    "XXX-SMALL": "XXXS",
    "2XS": "XXS",
    "XXS": "XXS",
    "XX-S": "XXS",
    "XXSMALL": "XXS",
    "XX-SMALL": "XXS",
    "XS": "XS",
    "X-S": "XS",
    "XSMALL": "XS",
    "X-SMALL": "XS",
    "EXTRA SMALL": "XS",
    "EXTRASMALL": "XS",
    "S": "S",
    "SMALL": "S",
    "M": "M",
    "MED": "M",
    "MEDIUM": "M",
    "L": "L",
    "LRG": "L",
    "LARGE": "L",
    "XL": "XL",
    "X-L": "XL",
    "XLARGE": "XL",
    "X-LARGE": "XL",
    "EXTRA LARGE": "XL",
    "EXTRALARGE": "XL",
    "2XL": "XXL",
    "2X": "XXL",
    "XXL": "XXL",
    "XX-L": "XXL",
    "XXLARGE": "XXL",
    "XX-LARGE": "XXL",
    "3XL": "XXXL",
    "3X": "XXXL",
    "XXXL": "XXXL",
    "XXX-L": "XXXL",
    "XXXLARGE": "XXXL",
    "XXX-LARGE": "XXXL",
    "4XL": "XXXXL",
    "4X": "XXXXL",
    "XXXXL": "XXXXL",
    "XXXX-L": "XXXXL",
    "XXXXLARGE": "XXXXL",
    "XXXX-LARGE": "XXXXL",
    "5XL": "XXXXXL",
    "5X": "XXXXXL",
    "XXXXXL": "XXXXXL",
    "STD": "ONE SIZE",
    "STANDART": "ONE SIZE",
    "STANDARD": "ONE SIZE",
    "TEK BEDEN": "ONE SIZE",
    "TEKBEDEN": "ONE SIZE",
    "TEK": "ONE SIZE",
    "ONESIZE": "ONE SIZE",
    "ONE SIZE": "ONE SIZE",
    "ONE-SIZE": "ONE SIZE",
    "OS": "ONE SIZE",
    "O/S": "ONE SIZE",
    "TU": "ONE SIZE",
    "T.U.": "ONE SIZE",
    "FREE SIZE": "ONE SIZE",
    "FREESIZE": "ONE SIZE",
    "FREE": "ONE SIZE",
    "UNI": "ONE SIZE",
    "UNISIZE": "ONE SIZE",
    "TEK EBAT": "ONE SIZE",
    "STANDART BEDEN": "ONE SIZE",
    "NO SIZE": "ONE SIZE",
    "NOSIZE": "ONE SIZE",
    "NO-SIZE": "ONE SIZE",
}

_SIZE_LABEL_PREFIX_RE = re.compile(
    r"^(?:BEDEN|SIZE|NUMARA|NO)\s*[:\-]?\s*",
    re.IGNORECASE,
)
_SIZE_LABEL_SUFFIX_RE = re.compile(
    r"\s*(?:BEDEN|NUMARA)$",
    re.IGNORECASE,
)
_LETTER_TOKEN_PATTERN = r"(?:3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL|4XL|XXXXL|5XL|XXXXXL)"
_COMBINED_LETTER_SIZE_RE = re.compile(
    rf"^(?:(?:EUR|EU|TR)\s*)?({_LETTER_TOKEN_PATTERN})\s*[/\-]\s*({_LETTER_TOKEN_PATTERN})(?:\s*(?:EUR|EU|TR))?$"
)
_LETTER_WITH_NUMERIC_PAREN_RE = re.compile(
    rf"^(?:(?:EUR|EU|TR)\s*)?({_LETTER_TOKEN_PATTERN})\s*\(\s*(?:(?:EUR|EU|TR|US|UK|IT|FR)\s*)?(?:\d{{1,2}}(?:\s*[-/]\s*\d{{1,2}})?|{_LETTER_TOKEN_PATTERN})\s*\)$"
)
_PREF_SUFF_LETTER_RE = re.compile(
    rf"^(?:(?:EUR|EU|TR)\s+)({_LETTER_TOKEN_PATTERN})$|^({_LETTER_TOKEN_PATTERN})(?:\s+(?:EUR|EU|TR))$"
)
_DENIM_WAIST_LENGTH_EXPLICIT_RE = re.compile(
    r"^W\s*(\d{2})\s*[/\-X\s]\s*L\s*(\d{2})$|^(\d{2})\s*W\s*[/\-X\s]\s*(\d{2})\s*L$"
)
_DENIM_WAIST_BOY_RE = re.compile(
    r"^(?:W\s*)?(\d{2})\s*(?:[-/\s]+)\s*BOY\s*[:\-]?\s*(\d{2})$"
)
_DENIM_WAIST_LENGTH_NUMERIC_RE = re.compile(
    r"^(\d{2})\s*[/X]\s*(\d{2})$|^(\d{2})\s*-\s*(\d{2})$"
)
_DENIM_WAIST_ONLY_RE = re.compile(r"^W\s*(\d{2})$|^(\d{2})\s*W$")
_CLOTHING_NUMERIC_TR_EU_RE = re.compile(
    r"^(?:(?:EUR|EU|TR|FR)(?:\s*/\s*(?:EUR|EU|TR|FR))?\s*[:\-]?\s*)?(\d{2})(?:\s*(?:EUR|EU|TR|FR))?(?:\s*\(\s*(?:(?:EUR|EU|TR|US|UK|IT|FR)\s*)?\d{1,2}\s*\))?$"
)
_CLOTHING_NUMERIC_RANGE_RE = re.compile(
    r"^(?:(?:EUR|EU|TR)\s*[:\-]?\s*)?(\d{2})\s*[-/]\s*(\d{2})(?:\s*(?:EUR|EU|TR))?$"
)
_SHOE_PREFIX_RE = re.compile(r"^(?:EUR|EU|TR|FR)\s*[:\-]?\s*")
_SHOE_SUFFIX_RE = re.compile(r"\s*(?:EUR|EU|TR|FR)$")
_SHOE_FRACTION_RE = re.compile(r"^(\d{2})\s*[\-\s]\s*([12])/([23])$")
_SHOE_DECIMAL_RE = re.compile(r"^(\d{2})(?:[.,](\d{1,2}))?$")
_SHOE_RANGE_RE = re.compile(r"^(\d{2})\s*[-/]\s*(\d{2})$")
_VALID_DENIM_LENGTHS: frozenset[int] = frozenset({26, 28, 29, 30, 31, 32, 33, 34, 36, 38})

_HTTPS_URL_RE = re.compile(r"^https://\S+$")


def fold_turkish_text(text: str) -> str:
    """Türkçe ve aksanlı karakterleri NFC'ye normalize eder, büyük/küçük duyarlı küçültüp ASCII'ye katlar."""
    normalized = unicodedata.normalize("NFC", text)
    lowered = normalized.translate(_TR_LOWER_TABLE).lower()
    folded = lowered.translate(_ASCII_FOLD_TABLE)
    decomposed = unicodedata.normalize("NFD", folded)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def _extract_size_labels(sizes: Iterable[Any] | None) -> list[str]:
    if not sizes:
        return []
    labels: list[str] = []
    for item in sizes:
        if isinstance(item, SizeStock):
            labels.append(item.size)
        elif isinstance(item, Mapping):
            val = item.get("size") or item.get("label") or item.get("name")
            if isinstance(val, str) and val.strip():
                labels.append(val.strip())
        elif isinstance(item, str) and item.strip():
            labels.append(item.strip())
    return labels


def _url_has_kids_signal(raw_url: str) -> bool:
    """URL yol segmentleri ve query parametre değerlerinde çocuk/bebek sinyali arar."""
    try:
        parsed = urlsplit(raw_url)
        path = unquote(parsed.path)
        query = parsed.query
    except ValueError:
        path = raw_url
        query = ""

    folded_path = fold_turkish_text(path)
    for segment in folded_path.split("/"):
        if not segment:
            continue
        cleaned_segment = _ADULT_SAFE_PHRASES_RE.sub("", segment.replace("-", " ").replace("_", " "))
        cleaned_segment = cleaned_segment.strip().replace(" ", "-")
        if cleaned_segment and _KIDS_URL_SEGMENT_RE.search(cleaned_segment):
            return True

    if query:
        for _q_key, q_val in parse_qsl(query, keep_blank_values=True):
            if not q_val:
                continue
            folded_val = fold_turkish_text(unquote(q_val)).strip()
            if not folded_val:
                continue
            cleaned_val = _ADULT_SAFE_PHRASES_RE.sub(
                " ",
                folded_val.replace("-", " ").replace("_", " "),
            ).strip()
            if not cleaned_val:
                continue
            if (
                cleaned_val in _KIDS_GENDER_TOKENS
                or _KIDS_TEXT_RE.search(cleaned_val)
                or _KIDS_AGE_PATTERN_RE.search(cleaned_val)
                or _KIDS_CATEGORY_ONLY_RE.search(cleaned_val)
                or _KIDS_URL_SEGMENT_RE.search(cleaned_val.replace(" ", "-"))
            ):
                return True
    return False


def _extract_eu_shoe_numbers(size_labels: Sequence[str]) -> list[int]:
    """Ayakkabı beden etiketlerinden geçerli EU tam sayı numaralarını çıkarır."""
    nums: list[int] = []
    for lbl in size_labels:
        cleaned = (
            lbl.replace("½", " 1/2")
            .replace("⅓", " 1/3")
            .replace("⅔", " 2/3")
            .replace("–", "-")
            .replace("—", "-")
        )
        folded = fold_turkish_text(cleaned).strip()
        folded = re.sub(r"\s+", " ", folded)
        range_match = _SHOE_EU_RANGE_NUM_RE.match(folded)
        if range_match:
            left_n, right_n = int(range_match.group(1)), int(range_match.group(2))
            if 16 <= left_n <= 55 and 16 <= right_n <= 55:
                nums.extend((left_n, right_n))
            continue
        num_match = _SHOE_EU_NUM_RE.match(folded)
        if num_match:
            whole = int(num_match.group(1))
            if 16 <= whole <= 55:
                nums.append(whole)
    return nums


def is_kids_product(
    title: str = "",
    *,
    category: str | None = None,
    url: str | None = None,
    detail_url: str | None = None,
    gender: str | None = None,
    tags: Iterable[str] | None = None,
    sizes: Iterable[Any] | None = None,
    category_type: str | None = None,
) -> bool:
    """Çocuk, bebek, yenidoğan ve junior ürünlerini %100 elemek için çok sinyalli filtre.

    Türkçe/İngilizce yetişkin moda terimlerinde (`uzun boy`, `midi boy`, `boyfriend`,
    `girlfriend`, `mini etek`, `bebek mavisi`, `baby blue`, `babydoll`) yanlış-pozitif
    üretmez.
    """
    # 1. Ham cinsiyet alanı doğrudan çocuk/bebek ise hemen ele.
    if gender:
        g_folded = fold_turkish_text(gender).strip()
        if g_folded in _KIDS_GENDER_TOKENS:
            return True
        g_cleaned = _ADULT_SAFE_PHRASES_RE.sub(" ", g_folded)
        if _KIDS_TEXT_RE.search(g_cleaned) or _KIDS_CATEGORY_ONLY_RE.search(g_cleaned):
            return True

    # 2. Başlık, kategori ve etiket metinlerini güvenli ifadeleri temizleyerek kontrol et.
    text_parts: list[str] = []
    if title:
        text_parts.append(title)
    if category:
        text_parts.append(category)
    tag_list = [str(tag) for tag in tags if tag] if tags else []
    if tag_list:
        text_parts.extend(tag_list)

    combined_text = ""
    if text_parts:
        combined_text = fold_turkish_text(" ".join(text_parts))
        cleaned = _ADULT_SAFE_PHRASES_RE.sub(" ", combined_text)
        if _KIDS_TEXT_RE.search(cleaned) or _KIDS_AGE_PATTERN_RE.search(cleaned):
            return True

    # Kategori veya etiketlerde tekil "kız" / "kızlar" belirtecini yakala.
    cat_tag_parts: list[str] = []
    if category:
        cat_tag_parts.append(category)
    if tag_list:
        cat_tag_parts.extend(tag_list)
    if cat_tag_parts:
        cat_folded = fold_turkish_text(" ".join(cat_tag_parts))
        cat_cleaned = _ADULT_SAFE_PHRASES_RE.sub(" ", cat_folded)
        if _KIDS_CATEGORY_ONLY_RE.search(cat_cleaned):
            return True

    # 3. Hem product_url hem detail_url için yol segmentlerini ve query parametrelerini kontrol et.
    urls_to_check: list[str] = []
    for candidate_url in (url, detail_url):
        if isinstance(candidate_url, str) and candidate_url.strip():
            cleaned_u = candidate_url.strip()
            if cleaned_u not in urls_to_check:
                urls_to_check.append(cleaned_u)
    for candidate_url in urls_to_check:
        if _url_has_kids_signal(candidate_url):
            return True

    # 4. Beden sinyalleri:
    #    - Tek bir açık yaş/ay/cm çocuk bedeni varsa doğrudan çocuk sayılır.
    #    - Tüm bedenler çocuk beden kalıbındaysa çocuk sayılır.
    #    - Ayakkabı bağlamında EU 16-34 numarası varsa veya tüm numaralar 16-35 aralığındaysa çocuk sayılır.
    size_labels = _extract_size_labels(sizes)
    if size_labels:
        folded_sizes = [fold_turkish_text(lbl).strip() for lbl in size_labels]
        if any(_KIDS_EXPLICIT_AGE_SIZE_RE.match(lbl) for lbl in folded_sizes):
            return True

        kids_size_hits = sum(1 for lbl in folded_sizes if _KIDS_SIZE_LABEL_RE.match(lbl))
        if kids_size_hits > 0 and kids_size_hits == len(folded_sizes):
            return True

        shoe_context_text = " ".join(
            part
            for part in (
                combined_text,
                *(fold_turkish_text(u) for u in urls_to_check),
            )
            if part
        )
        is_shoe_context = category_type == "shoes" or (
            category_type != "clothing" and bool(_SHOE_CONTEXT_RE.search(shoe_context_text))
        )
        if is_shoe_context:
            shoe_nums = _extract_eu_shoe_numbers(size_labels)
            if shoe_nums:
                if any(16 <= num <= 34 for num in shoe_nums):
                    return True
                if all(16 <= num <= 35 for num in shoe_nums):
                    return True

    return False


def normalize_gender(
    raw_gender: str | None,
    *,
    category: str | None = None,
    url: str | None = None,
    detail_url: str | None = None,
    default: str | None = None,
) -> str | None:
    """Ham cinsiyet/kategori/URL bilgisini yetişkin kümesine (`men|women|unisex`) eşler.

    Çocuk/bebek/junior cinsiyet girdileri için kesinlikle `None` döndürür.
    """
    if default is not None and default not in ADULT_GENDERS:
        raise ValueError(f"Varsayılan cinsiyet yetişkin kümesinde olmalıdır: {default!r}")

    candidates: list[str] = []
    if raw_gender:
        candidates.append(raw_gender)
    if category:
        candidates.append(category)
    for raw_u in (url, detail_url):
        if not raw_u:
            continue
        try:
            parsed = urlsplit(raw_u)
            if parsed.path:
                candidates.append(unquote(parsed.path))
            for _q_key, q_val in parse_qsl(parsed.query, keep_blank_values=True):
                if q_val:
                    candidates.append(unquote(q_val))
        except ValueError:
            candidates.append(raw_u)

    # Önce tüm kaynaklarda çocuk cinsiyeti/etiketi var mı kontrol et (çocuk sinyali her zaman baskındır).
    for raw in candidates:
        folded = fold_turkish_text(raw).strip()
        if not folded:
            continue
        spaced = re.sub(r"[-_]+", " ", folded)
        cleaned = _ADULT_SAFE_PHRASES_RE.sub(" ", spaced).strip()
        if cleaned in _KIDS_GENDER_TOKENS:
            return None
        tokens = [tok for tok in re.split(r"[\s/,|]+", cleaned) if tok]
        if set(tokens) & _KIDS_GENDER_TOKENS:
            return None

    for raw in candidates:
        folded = fold_turkish_text(raw).strip()
        if not folded:
            continue
        if folded in _UNISEX_TOKENS:
            return "unisex"
        if folded in _WOMEN_TOKENS:
            return "women"
        if folded in _MEN_TOKENS:
            return "men"

        # Çok parçalı kategori/URL yollarında ayırıcı bazlı tarama
        tokens = [tok for tok in re.split(r"[\s/,_\-|]+", folded) if tok]
        token_set = set(tokens)
        has_women = bool(token_set & {"women", "woman", "womens", "kadin", "bayan", "female", "ladies"})
        has_men = bool(token_set & {"men", "man", "mens", "erkek", "male"})
        if "unisex" in token_set or (has_women and has_men):
            return "unisex"
        if has_women:
            return "women"
        if has_men:
            return "men"

    return default


def _prepare_size_text(raw_size: str) -> str:
    """Ham beden etiketini temizler, Unicode kesirleri açar ve büyük ASCII harfe çevirir."""
    text = str(raw_size).strip()
    if not text:
        raise ValueError("Beden etiketi boş olamaz.")

    text = (
        text.replace("½", " 1/2")
        .replace("⅓", " 1/3")
        .replace("⅔", " 2/3")
        .replace("–", "-")
        .replace("—", "-")
    )
    folded = fold_turkish_text(text).upper()
    folded = re.sub(r"\s+", " ", folded).strip()
    if folded in _STANDARD_SIZE_ALIASES:
        return folded
    folded = _SIZE_LABEL_PREFIX_RE.sub("", folded).strip()
    folded = _SIZE_LABEL_SUFFIX_RE.sub("", folded).strip()
    folded = re.sub(r"\s+", " ", folded).strip()
    if not folded:
        raise ValueError("Beden etiketi boş olamaz.")
    return folded


def normalize_clothing_size(raw_size: str) -> str:
    """Giyim beden etiketini tüm 20 marka genelinde tek standarda getirir.

    Standart çıktı örnekleri:
    - Harf bedenler: `XXXS`, `XXS`, `XS`, `S`, `M`, `L`, `XL`, `XXL`, `XXXL`, `XXXXL`, `XXXXXL`
    - Tek beden: `ONE SIZE` (`STD`, `Standart`, `Tek Beden`, `OS`, `TU`)
    - Birleşik harf aralıkları: `XS-S`, `S-M`, `M-L`, `L-XL`, `XL-XXL`
    - Denim bel/boy etiketleri: `W32 L32` / `32-32` / `32/32` -> `32/32`, `W32` -> `W32`
    - TR/EU sayısal giyim: `EU 38` / `TR 38` -> `38`, `EU 36-38` -> `36-38`
    """
    upper = _prepare_size_text(raw_size)

    if upper in _STANDARD_SIZE_ALIASES:
        return _STANDARD_SIZE_ALIASES[upper]

    pref_suff_letter = _PREF_SUFF_LETTER_RE.match(upper)
    if pref_suff_letter:
        tok = pref_suff_letter.group(1) or pref_suff_letter.group(2)
        return _STANDARD_SIZE_ALIASES.get(tok, tok)

    paren_letter = _LETTER_WITH_NUMERIC_PAREN_RE.match(upper)
    if paren_letter:
        tok = paren_letter.group(1)
        return _STANDARD_SIZE_ALIASES.get(tok, tok)

    combined_letter = _COMBINED_LETTER_SIZE_RE.match(upper)
    if combined_letter:
        left = _STANDARD_SIZE_ALIASES.get(combined_letter.group(1), combined_letter.group(1))
        right = _STANDARD_SIZE_ALIASES.get(combined_letter.group(2), combined_letter.group(2))
        return f"{left}-{right}"

    denim_explicit = _DENIM_WAIST_LENGTH_EXPLICIT_RE.match(upper)
    if denim_explicit:
        waist = denim_explicit.group(1) or denim_explicit.group(3)
        length = denim_explicit.group(2) or denim_explicit.group(4)
        return f"{int(waist)}/{int(length)}"

    denim_boy = _DENIM_WAIST_BOY_RE.match(upper)
    if denim_boy:
        w_num, l_num = int(denim_boy.group(1)), int(denim_boy.group(2))
        if 22 <= w_num <= 54 and l_num in _VALID_DENIM_LENGTHS:
            return f"{w_num}/{l_num}"

    denim_waist = _DENIM_WAIST_ONLY_RE.match(upper)
    if denim_waist:
        waist = denim_waist.group(1) or denim_waist.group(2)
        return f"W{int(waist)}"

    denim_num = _DENIM_WAIST_LENGTH_NUMERIC_RE.match(upper)
    if denim_num:
        if denim_num.group(1) and denim_num.group(2):
            w_num, l_num = int(denim_num.group(1)), int(denim_num.group(2))
            if 22 <= w_num <= 50 and l_num in _VALID_DENIM_LENGTHS:
                return f"{w_num}/{l_num}"
        elif denim_num.group(3) and denim_num.group(4):
            a_num, b_num = int(denim_num.group(3)), int(denim_num.group(4))
            # Eşit bel/boy (32-32) veya küçük bel + standart denim boyu (30-32, 31-32) denimdir.
            if (
                22 <= a_num <= 48
                and b_num in _VALID_DENIM_LENGTHS
                and (a_num == b_num or (a_num < 34 and b_num != a_num + 2) or b_num < a_num)
            ):
                return f"{a_num}/{b_num}"

    tr_eu_range = _CLOTHING_NUMERIC_RANGE_RE.match(upper)
    if tr_eu_range:
        left_n, right_n = int(tr_eu_range.group(1)), int(tr_eu_range.group(2))
        if 30 <= left_n <= 62 and left_n < right_n <= 66:
            return f"{left_n}-{right_n}"

    tr_eu_num = _CLOTHING_NUMERIC_TR_EU_RE.match(upper)
    if tr_eu_num:
        return str(int(tr_eu_num.group(1)))

    if len(upper) > 32:
        upper = upper[:32].strip()
    return upper


def normalize_shoe_size(raw_size: str) -> str:
    """Ayakkabı (EU numara) beden etiketini tüm 20 marka genelinde tek standarda getirir.

    Standart çıktı örnekleri:
    - Tam numara: `EU 42`, `42,0`, `42 EU`, `TR 42` -> `42`
    - Buçuklu numara: `42,5`, `EU 42.5`, `42 1/2`, `42½` -> `42.5`
    - Üçte bir / üçte iki (Adidas EU): `EU 42 2/3`, `42-2/3`, `42⅔` -> `42 2/3`; `43 1/3` -> `43 1/3`
    - Çift numara aralığı (terlik vb.): `EU 42-43`, `42/43` -> `42-43`
    """
    upper = _prepare_size_text(raw_size)

    if upper in _STANDARD_SIZE_ALIASES:
        return _STANDARD_SIZE_ALIASES[upper]

    stripped = _SHOE_PREFIX_RE.sub("", upper).strip()
    stripped = _SHOE_SUFFIX_RE.sub("", stripped).strip()
    stripped = re.sub(r"\s+", " ", stripped).strip()

    frac_match = _SHOE_FRACTION_RE.match(stripped)
    if frac_match:
        whole = int(frac_match.group(1))
        num = int(frac_match.group(2))
        den = int(frac_match.group(3))
        if 15 <= whole <= 55:
            if den == 2 and num == 1:
                return f"{whole}.5"
            if den == 3 and num in (1, 2):
                return f"{whole} {num}/3"

    dec_match = _SHOE_DECIMAL_RE.match(stripped)
    if dec_match:
        whole = int(dec_match.group(1))
        frac = dec_match.group(2)
        if 15 <= whole <= 55:
            if frac is None or frac in ("0", "00"):
                return str(whole)
            if frac in ("5", "50"):
                return f"{whole}.5"
            if frac in ("33", "3"):
                return f"{whole} 1/3"
            if frac in ("67", "66", "7"):
                return f"{whole} 2/3"
            return f"{whole}.{frac.rstrip('0') or '0'}"

    range_match = _SHOE_RANGE_RE.match(stripped)
    if range_match:
        left_n, right_n = int(range_match.group(1)), int(range_match.group(2))
        if 15 <= left_n < right_n <= 55:
            return f"{left_n}-{right_n}"

    return normalize_clothing_size(raw_size)


def normalize_size_label(raw_size: str, *, category_type: str = "clothing") -> str:
    """Beden etiketini `category_type` (`clothing|shoes|mixed`) doğrultusunda normalize eder."""
    if category_type == "shoes":
        return normalize_shoe_size(raw_size)
    if category_type == "mixed":
        upper = _prepare_size_text(raw_size)
        if (
            upper in _STANDARD_SIZE_ALIASES
            or _COMBINED_LETTER_SIZE_RE.match(upper)
            or _LETTER_WITH_NUMERIC_PAREN_RE.match(upper)
            or _PREF_SUFF_LETTER_RE.match(upper)
            or _DENIM_WAIST_LENGTH_EXPLICIT_RE.match(upper)
            or _DENIM_WAIST_BOY_RE.match(upper)
            or _DENIM_WAIST_ONLY_RE.match(upper)
        ):
            return normalize_clothing_size(raw_size)
        return normalize_shoe_size(raw_size)
    return normalize_clothing_size(raw_size)


def _parse_optional_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if value.is_integer():
            return int(value)
        return None
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        if re.fullmatch(r"-?\d+", stripped):
            return int(stripped)
    return None


def normalize_size_stock(
    size: str,
    *,
    status: str | None = None,
    qty: Any = None,
    critical_threshold: int = 3,
    category_type: str = "clothing",
) -> SizeStock:
    """Tek bir bedenin stok durumunu Faz 2 `is_valid_sizes_jsonb` kısıtına tam uyumlu üretir.

    Kurallar:
    - Stok durumu ve adedi bilinmiyorsa `status="unknown", qty=None`.
    - `status="unknown"` iken `qty` her zaman `None` yapılır.
    - `qty == 0` ise `status="out_of_stock", qty=0` olur (asla `critical`/`in_stock` olmaz).
    - `1 <= qty <= critical_threshold` ise `status="critical", qty=int(qty)` olur.
    - `status="out_of_stock"` iken pozitif `qty` gelirse çelişki giderilir (`qty=0`).
    """
    label = normalize_size_label(size, category_type=category_type)
    parsed_qty = _parse_optional_int(qty)
    if parsed_qty is not None and parsed_qty < 0:
        parsed_qty = None

    normalized_status: str | None = None
    if isinstance(status, str) and status.strip():
        key = fold_turkish_text(status).strip().replace("-", "_").replace(" ", "_")
        normalized_status = _SIZE_STATUS_ALIASES.get(key)

    # 1. Sayısal adet 0 ise her koşulda tükendi sayılır.
    if parsed_qty == 0:
        return SizeStock(size=label, status="out_of_stock", qty=0)

    # 2. Açıkça unknown verildiyse ve pozitif adet yoksa unknown/None.
    if normalized_status == "unknown":
        if parsed_qty is not None and parsed_qty > 0:
            inferred = "critical" if parsed_qty <= critical_threshold else "in_stock"
            return SizeStock(size=label, status=inferred, qty=parsed_qty)
        return SizeStock(size=label, status="unknown", qty=None)

    # 3. Açıkça out_of_stock verildiyse qty ya None ya da 0 olmalıdır.
    if normalized_status == "out_of_stock":
        return SizeStock(size=label, status="out_of_stock", qty=0 if parsed_qty is not None else None)

    # 4. Pozitif sayısal adet varsa kritik eşiği uygula.
    if parsed_qty is not None and parsed_qty > 0:
        if normalized_status == "critical" or parsed_qty <= critical_threshold:
            return SizeStock(size=label, status="critical", qty=parsed_qty)
        return SizeStock(size=label, status="in_stock", qty=parsed_qty)

    # 5. Adet yoksa açık stok durumuna göre karar ver.
    if normalized_status in ("in_stock", "critical"):
        return SizeStock(size=label, status=normalized_status, qty=None)

    return SizeStock(size=label, status="unknown", qty=None)


def normalize_sizes(
    raw_sizes: Iterable[Any] | None,
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> tuple[SizeStock, ...]:
    """Ham beden listesini tekilleştirilmiş ve Faz 2 uyumlu `SizeStock` demetine çevirir."""
    if not raw_sizes:
        return ()

    merged: dict[str, SizeStock] = {}
    for entry in raw_sizes:
        item: SizeStock | None = None
        if isinstance(entry, SizeStock):
            item = normalize_size_stock(
                entry.size,
                status=entry.status,
                qty=entry.qty,
                critical_threshold=critical_threshold,
                category_type=category_type,
            )
        elif isinstance(entry, Mapping):
            raw_label = entry.get("size") or entry.get("label") or entry.get("name")
            if not raw_label or not str(raw_label).strip():
                continue
            raw_status = entry.get("status")
            if raw_status is None and "in_stock" in entry:
                raw_status = "in_stock" if entry["in_stock"] else "out_of_stock"
            item = normalize_size_stock(
                str(raw_label),
                status=str(raw_status) if raw_status is not None else None,
                qty=entry.get("qty", entry.get("quantity", entry.get("stock"))),
                critical_threshold=critical_threshold,
                category_type=category_type,
            )
        elif isinstance(entry, str) and entry.strip():
            item = normalize_size_stock(
                entry,
                status="unknown",
                qty=None,
                critical_threshold=critical_threshold,
                category_type=category_type,
            )

        if item is None:
            continue

        existing = merged.get(item.size)
        if existing is None:
            merged[item.size] = item
        else:
            if _STATUS_PRIORITY[item.status] > _STATUS_PRIORITY[existing.status]:
                merged[item.size] = item
            elif (
                _STATUS_PRIORITY[item.status] == _STATUS_PRIORITY[existing.status]
                and existing.qty is None
                and item.qty is not None
            ):
                merged[item.size] = item

    return tuple(merged.values())


def parse_price(value: Any) -> Decimal | None:
    """Sayısal veya TR/EN biçimli fiyat değerini 2 ondalıklı pozitif `Decimal`a çevirir."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        dec = value
    elif isinstance(value, (int, float)):
        try:
            dec = Decimal(str(value))
        except InvalidOperation:
            return None
    elif isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        cleaned = re.sub(r"[^\d.,-]", "", cleaned)
        if not cleaned:
            return None
        if "," in cleaned and "." in cleaned:
            if cleaned.rfind(",") > cleaned.rfind("."):
                # 1.299,90 -> 1299.90
                cleaned = cleaned.replace(".", "").replace(",", ".")
            else:
                # 1,299.90 -> 1299.90
                cleaned = cleaned.replace(",", "")
        elif "," in cleaned:
            parts = cleaned.split(",")
            if len(parts) == 2 and len(parts[1]) in (1, 2):
                cleaned = cleaned.replace(",", ".")
            else:
                cleaned = cleaned.replace(",", "")
        try:
            dec = Decimal(cleaned)
        except InvalidOperation:
            return None
    else:
        return None

    if dec <= Decimal("0"):
        return None
    return dec.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def normalize_https_url(url: str | None) -> str | None:
    """Yalnızca boşluksuz `https://` URL'lerini kabul eder."""
    if not url or not isinstance(url, str):
        return None
    cleaned = url.strip()
    if not _HTTPS_URL_RE.match(cleaned):
        return None
    return cleaned


def normalize_candidate(
    candidate: ProductCandidate,
    *,
    default_category_type: str = "clothing",
    critical_threshold: int = 3,
) -> NormalizedProduct | None:
    """Ham `ProductCandidate` kaydını doğrulanmış `NormalizedProduct`a dönüştürür.

    Çocuk ürünleri, geçersiz URL/fiyat veya yetişkin dışı cinsiyet durumunda `None` döner.
    """
    effective_category_type = candidate.category_type or default_category_type
    if is_kids_product(
        candidate.title,
        category=candidate.category,
        url=candidate.product_url,
        detail_url=candidate.detail_url,
        gender=candidate.gender,
        tags=candidate.tags,
        sizes=candidate.sizes,
        category_type=effective_category_type,
    ):
        return None

    if is_excluded_hosiery_or_socks(
        candidate.title,
        category=candidate.category,
        url=candidate.product_url,
        detail_url=candidate.detail_url,
        tags=candidate.tags,
    ):
        return None

    locked_gender = infer_brand_locked_gender(
        candidate.title,
        url=candidate.product_url,
        tags=candidate.tags,
    )
    if locked_gender in ADULT_GENDERS:
        gender: str | None = locked_gender
    else:
        gender = normalize_gender(
            candidate.gender,
            category=candidate.category,
            url=candidate.product_url,
            detail_url=candidate.detail_url,
        )
    if gender not in ADULT_GENDERS:
        return None

    product_url = normalize_https_url(candidate.product_url)
    if product_url is None:
        return None

    image_url = normalize_https_url(candidate.image_url) if candidate.image_url else None
    current_price = parse_price(candidate.current_price)
    if current_price is None:
        return None

    list_price = parse_price(candidate.list_price)
    category_type = candidate.category_type or default_category_type
    if category_type not in VALID_CATEGORY_TYPES:
        category_type = default_category_type

    currency = (candidate.currency or "TRY").strip().upper()
    if len(currency) != 3 or not currency.isalpha():
        currency = "TRY"

    title = fix_turkish_title_casing_glitches(re.sub(r"\s+", " ", candidate.title.strip()))
    external_id = candidate.external_id.strip()
    if not title or not external_id:
        return None

    sizes = normalize_sizes(
        candidate.sizes,
        category_type=category_type,
        critical_threshold=critical_threshold,
    )

    return NormalizedProduct(
        brand=candidate.brand.strip().lower(),
        external_id=external_id,
        title=title,
        gender=gender,
        category_type=category_type,
        product_url=product_url,
        image_url=image_url,
        currency=currency,
        list_price=list_price,
        current_price=current_price,
        sizes=sizes,
    )


def _default_gender_getter(item: Any) -> str:
    if isinstance(item, Mapping):
        return str(item.get("gender", "")).strip().lower()
    return str(getattr(item, "gender", "")).strip().lower()


def interleave_by_gender(
    items: Iterable[T] | Mapping[str, Iterable[T]],
    *,
    gender_getter: Callable[[T], str] | None = None,
    genders: Sequence[str] = ADULT_GENDERS,
    limit: int | None = None,
) -> list[T]:
    """Detay isteklerini yetişkin cinsiyetler arasında round-robin harmanlar.

    Özellikler:
    - 3 yetişkin kategori (`men`, `women`, `unisex`) doluyken ilk `N` öğede cinsiyetler
      arasındaki sayı farkı en çok `1` olur.
    - Herhangi bir kategori tükendiğinde kalan bütçe anında kalan dolu kategorilere
      devredilir.
    - Her cinsiyet kendi iç sırasını korur (deterministiktir).
    """
    if limit is not None and limit <= 0:
        return []

    ordered_genders = tuple(genders)
    buckets: dict[str, deque[T]] = {g: deque() for g in ordered_genders}

    if isinstance(items, Mapping):
        for g in ordered_genders:
            if g in items:
                buckets[g].extend(items[g])
    else:
        getter = gender_getter or _default_gender_getter
        for item in items:
            g = getter(item)
            if g in buckets:
                buckets[g].append(item)

    result: list[T] = []
    active = deque(g for g in ordered_genders if buckets[g])

    while active:
        current_gender = active.popleft()
        queue = buckets[current_gender]
        if not queue:
            continue
        result.append(queue.popleft())
        if limit is not None and len(result) >= limit:
            break
        if queue:
            active.append(current_gender)

    return result


_DEDUPE_IGNORED_QUERY_KEYS: frozenset[str] = frozenset({
    "v1",
    "v2",
    "v3",
    "pelement",
    "colorid",
    "c",
    "seller_id",
    "boutiqueid",
    "merchantid",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "sav",
    "adjust_t",
    "fbclid",
    "gclid",
})

_EXPLICIT_WOMEN_TITLE_RE = re.compile(r"\b(?:kadin|bayan|women|womens)\b")
_EXPLICIT_MEN_TITLE_RE = re.compile(r"\b(?:erkek|mens|men)\b")
_EXPLICIT_UNISEX_TITLE_RE = re.compile(r"\bunisex\b")

# Çorap / külotlu çorap / tozluk hariç tutma (çorap bot / çorap çizme / sock boot hariç)
_SOCK_FOOTWEAR_SAFE_RE = re.compile(
    r"\b(?:"
    r"corap\s+(?:bot\w*|cizme\w*|ayakkab\w*|topuklu\w*|sneaker\w*|gorunumlu\s+bot\w*)|"
    r"sock\s+(?:boots?|sneakers?|trainers?|heels?|shoes?)"
    r")\b"
)
_SOCKS_HOSIERY_TEXT_RE = re.compile(
    r"\b(?:"
    r"corap\w*|corab\w*|"
    r"patik\s+corap\w*|babet\s+corab\w*|sneaker\s+corab\w*|kulotlu\s+corap\w*|"
    r"dizalti\s+corap\w*|dizustu\s+corap\w*|soket\s+corap\w*|tenis\s+corab\w*|"
    r"bambu\s+corap\w*|gorunmez\s+corap\w*|jartiyer\s+corab\w*|tozluk\w*|"
    r"socks?|hosiery|tights|pantyhose|stockings?|footies"
    r")\b"
)
_SOCKS_HOSIERY_URL_RE = re.compile(
    r"(?:^|[-_/])(?:"
    r"corap\w*|corab\w*|kulotlu|socks?|hosiery|tights|pantyhose|stockings?"
    r")(?:$|[-_/])"
)

# Çok markalı vitrinlerde (örn. FashFed) yalnızca kadın koleksiyonu üreten markalar
_WOMEN_ONLY_BRAND_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\byargici\b"),
    re.compile(r"\bipekyol\b"),
    re.compile(r"\bmachka\b"),
    re.compile(r"\bnocturne\b"),
    re.compile(r"\badilisik\b"),
    re.compile(r"\boxxo\b"),
    re.compile(r"\bdilvin\b"),
    re.compile(r"\boysho\b"),
    re.compile(r"\bstradivarius\b"),
    re.compile(r"\bpenti\b"),
    re.compile(r"\bsuwen\b"),
    re.compile(r"\bwomen['’]?secret\b"),
    re.compile(r"\bwomensecret\b"),
    re.compile(r"\blovemybody\b"),
    re.compile(r"\bvictoria['’]?s\s+secret\b"),
)

# Kategori ayrımı için elbise / tulum / etek kelime sınırı kalıpları
_DRESS_TITLE_RE = re.compile(r"\b(?:elbise\w*|dress(?:es)?|tulum\w*|jumpsuit\w*|romper\w*)\b")
_SKIRT_STANDALONE_RE = re.compile(r"\b(?:etek|etegi|etekler\w*|skirts?|skorts?)\b")
_SKIRT_QUALIFIER_RE = re.compile(r"\b(?:etekli|etek\s+uc\w*)\b")

# DeFacto vb. kaynaklarda Türkçe küçük-harf dönüşümünden bozulan İngilizce moda terimleri
# (Büyük ASCII 'I' -> noktasız 'ı' hatası: "SLIM FIT" -> "Slım Fıt", "WIDE" -> "Wıde", "BASIC" -> "Basıc")
_TURKISH_CASING_GLITCH_MAP: dict[str, str] = {
    "slım": "slim",
    "fıt": "fit",
    "fıtness": "fitness",
    "wıde": "wide",
    "basıc": "basic",
    "basıcs": "basics",
    "denım": "denim",
    "skınny": "skinny",
    "mını": "mini",
    "mıdı": "midi",
    "maxı": "maxi",
    "chıno": "chino",
    "bıker": "biker",
    "vıntage": "vintage",
    "prınt": "print",
    "prınted": "printed",
    "knıt": "knit",
    "knıtted": "knitted",
    "knıtwear": "knitwear",
    "lınen": "linen",
    "pıque": "pique",
    "strıpe": "stripe",
    "strıped": "striped",
    "hıgh": "high",
    "mıd": "mid",
    "sıde": "side",
    "swım": "swim",
    "swımwear": "swimwear",
    "rıb": "rib",
    "rıbbed": "ribbed",
    "twıll": "twill",
    "unısex": "unisex",
    "actıve": "active",
    "actıvewear": "activewear",
    "classıc": "classic",
    "oversıze": "oversize",
    "oversızed": "oversized",
    "shırt": "shirt",
    "t-shırt": "t-shirt",
    "tshırt": "tshirt",
    "sweatshırt": "sweatshirt",
    "overshırt": "overshirt",
    "straıght": "straight",
    "sergıo": "sergio",
    "graphıc": "graphic",
    "dıgital": "digital",
    "dıgıtal": "digital",
    "premıum": "premium",
    "essentıal": "essential",
    "essentıals": "essentials",
    "orıgınal": "original",
    "orıgınals": "originals",
    "edıtıon": "edition",
    "collectıon": "collection",
    "vıscose": "viscose",
    "elastıc": "elastic",
    "technıcal": "technical",
    "athletıc": "athletic",
    "unıform": "uniform",
    "cıty": "city",
    "unıversıty": "university",
    "studıo": "studio",
    "spırıt": "spirit",
    "lıght": "light",
    "wınter": "winter",
    "sprıng": "spring",
    "mıx": "mix",
    "stıtch": "stitch",
    "zıp": "zip",
    "zıpper": "zipper",
    "slıp": "slip",
    "slıpper": "slipper",
    "chıc": "chic",
    "pınk": "pink",
    "whıte": "white",
    "lılac": "lilac",
    "olıve": "olive",
    "beıge": "beige",
    "ındıgo": "indigo",
    "kıng": "king",
    "mıcro": "micro",
    "bıg": "big",
    "calıfornıa": "california",
    "mıamı": "miami",
    "parıs": "paris",
    "mılano": "milano",
    "berlın": "berlin",
    "chıcago": "chicago",
    "unıted": "united",
    "lımıted": "limited",
    "desıgn": "design",
    "fınest": "finest",
    "lıfe": "life",
    "lıne": "line",
    "tımeless": "timeless",
    "flıght": "flight",
    "nıght": "night",
    "shıne": "shine",
    "shıny": "shiny",
    "paısley": "paisley",
    "mılıtary": "military",
    "utılıty": "utility",
    "qualıty": "quality",
    "sılk": "silk",
    "satın": "satin",
    "sequın": "sequin",
    "embroıdered": "embroidered",
    "taılored": "tailored",
    "fıtted": "fitted",
    "unıque": "unique",
    "solıd": "solid",
    "medıum": "medium",
    "mınımal": "minimal",
    "mınımalıst": "minimalist",
    "crınkle": "crinkle",
    "quılted": "quilted",
    "pıpıng": "piping",
    "frınge": "fringe",
    "ıcon": "icon",
    "ıconıc": "iconic",
    "fıeld": "field",
    "trım": "trim",
    "swıng": "swing",
    "skı": "ski",
    "bıke": "bike",
    "trıple": "triple",
    "sıngle": "single",
    "multı": "multi",
    "serıes": "series",
    "musıc": "music",
    "artıst": "artist",
    "anımal": "animal",
    "tıger": "tiger",
    "dısney": "disney",
    "mıckey": "mickey",
    "mınnıe": "minnie",
    "barbıe": "barbie",
    "kıtty": "kitty",
    "spıder": "spider",
    "garfıeld": "garfield",
    "boyfrıend": "boyfriend",
    "gırlfrıend": "girlfriend",
    "cardıgan": "cardigan",
    "hoodıe": "hoodie",
    "tracksuıt": "tracksuit",
    "bodysuıt": "bodysuit",
    "jumpsuıt": "jumpsuit",
    "bıkını": "bikini",
    "leggıng": "legging",
    "leggıngs": "leggings",
    "jeggıng": "jegging",
    "jeggıngs": "jeggings",
    "tunıc": "tunic",
    "kımono": "kimono",
    "gılet": "gilet",
    "camı": "cami",
    "camısole": "camisole",
    "bustıer": "bustier",
    "skırt": "skirt",
    "beanıe": "beanie",
    "espadrılle": "espadrille",
    "stıletto": "stiletto",
    "traıner": "trainer",
    "hıkıng": "hiking",
    "trekkıng": "trekking",
    "runnıng": "running",
    "traınıng": "training",
    "walkıng": "walking",
    "tennıs": "tennis",
    "pılates": "pilates",
    "cyclıng": "cycling",
    "wındproof": "windproof",
    "organıc": "organic",
    "acrylıc": "acrylic",
    "chıffon": "chiffon",
    "poplın": "poplin",
    "ınterlock": "interlock",
    "plısse": "plisse",
    "metallıc": "metallic",
    "glıtter": "glitter",
    "shımmer": "shimmer",
    "botanıcal": "botanical",
    "tropıcal": "tropical",
    "geometrıc": "geometric",
    "plaıd": "plaid",
    "gıngham": "gingham",
    "herrıngbone": "herringbone",
    "frıll": "frill",
    "twıst": "twist",
    "slıt": "slit",
    "dıstressed": "distressed",
    "rıpped": "ripped",
    "lıte": "lite",
    "aır": "air",
    "offıce": "office",
    "busıness": "business",
    "evenıng": "evening",
    "cocktaıl": "cocktail",
    "festıval": "festival",
    "holıday": "holiday",
    "indıe": "indie",
    "athleısure": "athleisure",
}

_TURKISH_CASING_GLITCH_RE = re.compile(
    r"(?<![A-Za-zÇĞİÖŞÜçğıöşü])("
    + "|".join(re.escape(k) for k in sorted(_TURKISH_CASING_GLITCH_MAP, key=len, reverse=True))
    + r")(?![A-Za-zÇĞİÖŞÜçğıöşü])",
    re.IGNORECASE,
)


def _preserve_word_case(source: str, replacement: str) -> str:
    """Eşleşen kelimenin büyük/küçük harf desenini (Title / UPPER / lower) korur."""
    if source.isupper():
        return replacement.upper()
    if len(source) > 1 and source[0].isupper() and source[1:].islower():
        return replacement[0].upper() + replacement[1:]
    if len(source) == 1 and source.isupper():
        return replacement.upper()
    # "T-Shırt" gibi tireli kelimelerde parça bazlı baş harf koru
    if "-" in source and "-" in replacement:
        src_parts = source.split("-")
        rep_parts = replacement.split("-")
        if len(src_parts) == len(rep_parts):
            return "-".join(_preserve_word_case(sp, rp) for sp, rp in zip(src_parts, rep_parts))
    return replacement


def fix_turkish_title_casing_glitches(title: str) -> str:
    """DeFacto vb. başlıklardaki `Slım`, `Fıt`, `Wıde`, `Basıc` gibi Türkçe `I->ı` hatalarını düzeltir.

    Gerçek Türkçe kelimelere (`Kısa`, `Kırmızı`, `Baskılı`, `Yıkamalı`, `Dikişsiz`) dokunmaz.
    """
    if not title or "ı" not in title.lower():
        return title

    def _replace(match: re.Match[str]) -> str:
        word = match.group(1)
        if "ı" not in word:
            return word
        lowered = word.translate(_TR_LOWER_TABLE).lower()
        if lowered not in _TURKISH_CASING_GLITCH_MAP:
            return word
        return word.replace("ı", "i")

    return _TURKISH_CASING_GLITCH_RE.sub(_replace, title)


def is_excluded_hosiery_or_socks(
    title: str = "",
    *,
    category: str | None = None,
    url: str | None = None,
    detail_url: str | None = None,
    tags: Iterable[str] | None = None,
) -> bool:
    """Çorap / külotlu çorap / patik çorap / babet çorabı / sneaker çorabı ürünlerini katalogdan eler.

    `çorap bot`, `çorap çizme`, `sock boot` gibi gerçek ayakkabı/bot ürünlerinde yanlış-pozitif üretmez.
    """
    text_parts: list[str] = []
    if title:
        text_parts.append(title)
    if category:
        text_parts.append(category)
    if tags:
        text_parts.extend(str(t) for t in tags if t)

    if text_parts:
        folded = fold_turkish_text(" ".join(text_parts))
        cleaned = _SOCK_FOOTWEAR_SAFE_RE.sub(" ", folded)
        if _SOCKS_HOSIERY_TEXT_RE.search(cleaned):
            return True

    for raw_url in (url, detail_url):
        if not isinstance(raw_url, str) or not raw_url.strip():
            continue
        try:
            path = unquote(urlsplit(raw_url.strip()).path)
        except ValueError:
            path = raw_url.strip()
        folded_path = fold_turkish_text(path)
        spaced = folded_path.replace("-", " ").replace("_", " ")
        cleaned_path = _SOCK_FOOTWEAR_SAFE_RE.sub(" ", spaced).strip().replace(" ", "-")
        if cleaned_path and _SOCKS_HOSIERY_URL_RE.search(cleaned_path):
            return True

    return False


def infer_brand_locked_gender(
    title: str | None = None,
    *,
    url: str | None = None,
    tags: Iterable[str] | None = None,
    brand_hint: str | None = None,
) -> str | None:
    """Yalnızca kadın koleksiyonu üreten markalar (örn. YARGICI, İpekyol, Machka) için cinsiyeti `women` kilitler."""
    parts: list[str] = []
    if title:
        parts.append(title)
    if brand_hint:
        parts.append(brand_hint)
    if tags:
        parts.extend(str(t) for t in tags if t)
    if url:
        try:
            parts.append(unquote(urlsplit(url).path).replace("-", " ").replace("_", " "))
        except ValueError:
            parts.append(url)

    combined = fold_turkish_text(" ".join(parts))
    if not combined:
        return None
    for pat in _WOMEN_ONLY_BRAND_PATTERNS:
        if pat.search(combined):
            return "women"
    return None


def classify_clothing_category_from_title(title: str | None) -> str | None:
    """Başlıktan çakışmasız giyim alt kategorisi çıkarır (`dress` vs `skirt`).

    `Kloş Etekli ve Boyundan Askılı Elbise` gibi başlıklarda `elbise` her zaman önceliklidir
    ve `etekli` ifadesi asla `skirt` / `Alt Giyim` olarak sınıflandırılmaz.
    """
    folded = fold_turkish_text(title or "")
    if not folded:
        return None
    if _DRESS_TITLE_RE.search(folded):
        return "dress"
    cleaned = _SKIRT_QUALIFIER_RE.sub(" ", folded)
    if _SKIRT_STANDALONE_RE.search(cleaned):
        return "skirt"
    return None


def canonicalize_product_url(raw_url: str | None) -> str:
    """Ürün URL'sini takip/varyant parametrelerinden arındırıp tekilleştirme anahtarına çevirir."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        return ""
    try:
        parts = urlsplit(raw_url.strip())
    except ValueError:
        return raw_url.strip().lower()
    kept_query = [
        (k, v)
        for k, v in parse_qsl(parts.query, keep_blank_values=False)
        if k.lower() not in _DEDUPE_IGNORED_QUERY_KEYS
    ]
    clean_path = unquote(parts.path).rstrip("/").lower()
    return urlunsplit((
        parts.scheme.lower(),
        parts.netloc.lower(),
        clean_path,
        urlencode(sorted(kept_query)),
        "",
    ))


def canonicalize_dedupe_title(title: str | None) -> str:
    """Başlığı tekilleştirme karşılaştırması için normalize eder."""
    if not isinstance(title, str) or not title.strip():
        return ""
    return re.sub(r"\s+", " ", fold_turkish_text(title)).strip()


def infer_explicit_title_gender(
    title: str | None,
    *,
    url: str | None = None,
) -> str | None:
    """Başlıkta (ve gerekirse URL'de) açık, çelişkisiz `kadın`/`erkek` ifadesi varsa cinsiyet döner."""
    folded_title = fold_turkish_text(title or "")
    if _EXPLICIT_UNISEX_TITLE_RE.search(folded_title):
        return None
    has_women = bool(_EXPLICIT_WOMEN_TITLE_RE.search(folded_title))
    has_men = bool(_EXPLICIT_MEN_TITLE_RE.search(folded_title))
    if has_women and not has_men:
        return "women"
    if has_men and not has_women:
        return "men"

    if url:
        folded_url = fold_turkish_text(unquote(url))
        if _EXPLICIT_UNISEX_TITLE_RE.search(folded_url):
            return None
        url_women = bool(re.search(r"(?:^|[-_/])(?:kadin|bayan|women)(?:$|[-_/])", folded_url))
        url_men = bool(re.search(r"(?:^|[-_/])(?:erkek|men)(?:$|[-_/])", folded_url))
        if url_women and not url_men:
            return "women"
        if url_men and not url_women:
            return "men"

    return None

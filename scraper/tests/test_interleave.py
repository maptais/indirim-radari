"""interleave_by_gender() dengeli detay isteği dağılımı testleri."""

from __future__ import annotations

from collections import Counter
import unittest

from scraper.normalization import interleave_by_gender


class TestInterleaveByGender(unittest.TestCase):
    def test_three_populated_categories_diff_at_most_one_for_every_prefix(self) -> None:
        items = (
            [{"id": f"m{i}", "gender": "men"} for i in range(10)]
            + [{"id": f"w{i}", "gender": "women"} for i in range(10)]
            + [{"id": f"u{i}", "gender": "unisex"} for i in range(10)]
        )
        ordered = interleave_by_gender(items)
        self.assertEqual(len(ordered), 30)

        # İlk N (1..30) her önekte 3 cinsiyet arasındaki fark en çok 1 olmalı
        counts: Counter[str] = Counter({"men": 0, "women": 0, "unisex": 0})
        for idx, item in enumerate(ordered, start=1):
            counts[item["gender"]] += 1
            spread = max(counts.values()) - min(counts.values())
            self.assertLessEqual(
                spread,
                1,
                f"İlk {idx} istekte dengesizlik oluştu: {dict(counts)}",
            )

        # Her cinsiyet kendi iç sırasını korumalı
        self.assertEqual([x["id"] for x in ordered if x["gender"] == "men"], [f"m{i}" for i in range(10)])
        self.assertEqual([x["id"] for x in ordered if x["gender"] == "women"], [f"w{i}" for i in range(10)])
        self.assertEqual([x["id"] for x in ordered if x["gender"] == "unisex"], [f"u{i}" for i in range(10)])

    def test_exhausted_category_transfers_budget_to_remaining_categories(self) -> None:
        buckets = {
            "men": [{"id": f"m{i}", "gender": "men"} for i in range(6)],
            "women": [{"id": f"w{i}", "gender": "women"} for i in range(6)],
            "unisex": [{"id": f"u{i}", "gender": "unisex"} for i in range(2)],
        }
        ordered = interleave_by_gender(buckets)
        self.assertEqual(len(ordered), 14)

        # İlk 6 öğe 3 kategori arasında 2/2/2 eşit dağılır
        first_six = Counter(x["gender"] for x in ordered[:6])
        self.assertEqual(dict(first_six), {"men": 2, "women": 2, "unisex": 2})

        # Kalan 8 öğe men ve women arasında 4/4 dengeli devredilir
        tail = ordered[6:]
        self.assertEqual([x["gender"] for x in tail], ["men", "women"] * 4)

    def test_two_exhausted_categories_transfer_all_remaining_to_last(self) -> None:
        items = (
            [{"id": "m0", "gender": "men"}]
            + [{"id": f"w{i}", "gender": "women"} for i in range(5)]
            + [{"id": "u0", "gender": "unisex"}]
        )
        ordered = interleave_by_gender(items)
        self.assertEqual(
            [x["id"] for x in ordered],
            ["m0", "w0", "u0", "w1", "w2", "w3", "w4"],
        )

    def test_limit_caps_output_while_preserving_balance(self) -> None:
        items = (
            [{"id": f"m{i}", "gender": "men"} for i in range(5)]
            + [{"id": f"w{i}", "gender": "women"} for i in range(5)]
            + [{"id": f"u{i}", "gender": "unisex"} for i in range(5)]
        )
        limited = interleave_by_gender(items, limit=7)
        self.assertEqual(len(limited), 7)
        counts = Counter(x["gender"] for x in limited)
        self.assertLessEqual(max(counts.values()) - min(counts.values()), 1)

    def test_empty_input_unknown_genders_and_non_positive_limit_return_empty(self) -> None:
        self.assertEqual(interleave_by_gender([]), [])
        self.assertEqual(interleave_by_gender({}), [])
        self.assertEqual(interleave_by_gender({"men": [], "women": [], "unisex": []}), [])
        self.assertEqual(
            interleave_by_gender([{"id": "k1", "gender": "kids"}, {"id": "x1", "gender": "other"}]),
            [],
        )
        items = [{"id": "m0", "gender": "men"}, {"id": "w0", "gender": "women"}]
        self.assertEqual(interleave_by_gender(items, limit=0), [])
        self.assertEqual(interleave_by_gender(items, limit=-3), [])

    def test_deterministic_order_two_categories_and_custom_gender_getter(self) -> None:
        items = [
            ("w0", "women"),
            ("w1", "women"),
            ("w2", "women"),
            ("w3", "women"),
            ("m0", "men"),
            ("m1", "men"),
            ("m2", "men"),
        ]
        run_a = interleave_by_gender(items, gender_getter=lambda pair: pair[1])
        run_b = interleave_by_gender(items, gender_getter=lambda pair: pair[1])
        self.assertEqual(run_a, run_b)
        self.assertEqual(
            [pair[0] for pair in run_a],
            ["m0", "w0", "m1", "w1", "m2", "w2", "w3"],
        )

        # İlk 6 öğede (her iki kategori de doluyken) her önekte fark <= 1
        counts: Counter[str] = Counter({"men": 0, "women": 0})
        for pair in run_a[:6]:
            counts[pair[1]] += 1
            self.assertLessEqual(max(counts.values()) - min(counts.values()), 1)

        # Tek dolu kategori durumunda sıra birebir korunur
        only_unisex = [{"id": f"u{i}", "gender": "unisex"} for i in range(4)]
        self.assertEqual(interleave_by_gender(only_unisex), only_unisex)


if __name__ == "__main__":
    unittest.main()

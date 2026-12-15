"""Marka başı 210 sn yumuşak zaman bütçesi yönetimi (enjekte edilebilir saat ile)."""

from __future__ import annotations

from collections.abc import Callable
import time


class BudgetExhaustedError(RuntimeError):
    """Markanın yumuşak zaman bütçesine ulaşıldığında yükseltilir."""

    def __init__(self, elapsed_seconds: float, budget_seconds: float) -> None:
        self.elapsed_seconds = elapsed_seconds
        self.budget_seconds = budget_seconds
        super().__init__(
            f"Marka yumuşak zaman bütçesi doldu: {elapsed_seconds:.2f}s / {budget_seconds:.2f}s"
        )


class SoftBudgetTimer:
    """Enjekte edilebilir saat (`clock`) ile marka başı yumuşak süre bütçesi izleyici.

    Yumuşak eşiğe (`soft_budget_seconds - safety_margin_seconds`) ulaşıldığında yeni
    HTTP isteği veya retry başlatılmasını durdurur; o ana dek toplanmış ürünlerin
    kaydedilip çalışmanın `partial` olarak kapanmasına imkân tanır.
    """

    def __init__(
        self,
        soft_budget_seconds: float = 210.0,
        *,
        safety_margin_seconds: float = 0.0,
        clock: Callable[[], float] | None = None,
    ) -> None:
        if soft_budget_seconds <= 0:
            raise ValueError(f"soft_budget_seconds pozitif olmalıdır: {soft_budget_seconds}")
        if safety_margin_seconds < 0 or safety_margin_seconds >= soft_budget_seconds:
            raise ValueError(
                f"safety_margin_seconds [0, {soft_budget_seconds}) aralığında olmalıdır: "
                f"{safety_margin_seconds}"
            )
        self.soft_budget_seconds = float(soft_budget_seconds)
        self.safety_margin_seconds = float(safety_margin_seconds)
        self._clock: Callable[[], float] = clock or time.monotonic
        self._started_at: float = float(self._clock())
        self._exhausted: bool = False

    @property
    def effective_limit_seconds(self) -> float:
        return self.soft_budget_seconds - self.safety_margin_seconds

    @property
    def exhausted(self) -> bool:
        if not self._exhausted and self.elapsed() >= self.effective_limit_seconds:
            self._exhausted = True
        return self._exhausted

    def start(self) -> None:
        """Sayacı marka taraması başında sıfırlayarak başlatır."""
        self._started_at = float(self._clock())
        self._exhausted = False

    def elapsed(self) -> float:
        """Başlangıçtan bu yana geçen süreyi saniye cinsinden döndürür."""
        delta = float(self._clock()) - self._started_at
        return max(0.0, delta)

    def remaining(self) -> float:
        """Yumuşak eşiğe kalan süreyi saniye cinsinden döndürür."""
        return max(0.0, self.effective_limit_seconds - self.elapsed())

    def mark_exhausted(self) -> None:
        self._exhausted = True

    def is_exhausted(self) -> bool:
        return self.exhausted

    def can_start_request(self, estimated_seconds: float = 0.0) -> bool:
        """Yeni bir istek veya retry başlatmak için yeterli bütçe olup olmadığını kontrol eder."""
        if self._exhausted:
            return False
        if self.elapsed() + max(0.0, estimated_seconds) >= self.effective_limit_seconds:
            self._exhausted = True
            return False
        return True

    def ensure_budget(self, estimated_seconds: float = 0.0) -> None:
        """Bütçe yetersizse `BudgetExhaustedError` yükseltir."""
        if not self.can_start_request(estimated_seconds=estimated_seconds):
            raise BudgetExhaustedError(self.elapsed(), self.soft_budget_seconds)

    def effective_timeout(self, default_timeout: float) -> float | None:
        """Varsayılan HTTP zaman aşımını kalan bütçeye göre kırpar; bütçe bittiyse None döner."""
        if not self.can_start_request():
            return None
        rem = self.remaining()
        if rem <= 0:
            self._exhausted = True
            return None
        return min(float(default_timeout), max(0.1, rem))

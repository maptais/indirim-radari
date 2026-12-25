"""İndirim Radarı Scraper CLI uyumluluk giriş noktası (`python -m scraper.runner`)."""

from __future__ import annotations

import sys

from scraper.main import ADAPTER_REGISTRY, build_argument_parser, main, run_cli

__all__ = ["ADAPTER_REGISTRY", "build_argument_parser", "main", "run_cli"]

if __name__ == "__main__":
    sys.exit(main())

"""Shared gate for tests that replay real CICIoMT2024 captures.

The full test captures are 0.3-1.4 GB each and are not committed to git, so a
fresh checkout (for example GitHub Actions) has none. Tests that need them are
skipped with an explicit reason instead of failing on "file not found".

They run whenever the captures are available:

* locally, with the captures in ``data/test`` (or ``IDS_PCAP_DIR``), or
* in CI, after committing trimmed copies made by
  ``python scripts/make_test_fixtures.py`` (``backend/tests/fixtures/pcap``).

Set ``IDS_REQUIRE_CAPTURES=1`` to turn every such skip into a failure, for a
machine that is expected to have the captures.
"""

from __future__ import annotations

import os
import unittest

from agents.detector import captures as caps

REQUIRED = {"benign": caps.BENIGN_CAPTURE, **caps.ATTACK_CAPTURES}
_STRICT = os.getenv("IDS_REQUIRE_CAPTURES", "").strip().lower() in {"1", "true", "yes"}

SKIP_REASON = (
    "real CICIoMT2024 test captures are not present in "
    f"{caps.PCAP_DIR} - copy them into data/test, or commit trimmed fixtures made with "
    "`python scripts/make_test_fixtures.py`"
)


def available(*keys: str) -> bool:
    """True when every named capture (default: all registered captures) exists."""
    names = keys or tuple(REQUIRED)
    return all(REQUIRED[k].exists() for k in names)


def any_available() -> bool:
    return any(p.exists() for p in REQUIRED.values())


def requires_captures(*keys: str):
    """Decorator: skip (or fail in strict mode) unless the named captures exist."""
    if _STRICT or available(*keys):
        return lambda obj: obj
    return unittest.skip(SKIP_REASON)


def requires_any_capture():
    """Decorator for registry checks: they are meaningful once any capture exists."""
    if _STRICT or any_available():
        return lambda obj: obj
    return unittest.skip(SKIP_REASON)

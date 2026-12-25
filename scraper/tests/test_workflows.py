"""GitHub Actions iş akışı doğrulama testleri (.github/workflows/scrape.yml & ci.yml).

Harici ağ erişimi veya ek üçüncü taraf bağımlılık gerektirmeden (yalnız Python stdlib)
workflow dosyalarının YAML sözdizimini, `config/brands.json` grup eşlemesini,
zaman aşımı hesabını, tekil `notify` işini, SHA sabitlemesini ve gizli anahtar
güvenliğini deterministik olarak denetler.
"""

from __future__ import annotations

import math
from pathlib import Path
import re
from typing import Any
import unittest

from scraper.config import load_brand_registry

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS_DIR = REPO_ROOT / ".github" / "workflows"
SCRAPE_WORKFLOW_PATH = WORKFLOWS_DIR / "scrape.yml"
CI_WORKFLOW_PATH = WORKFLOWS_DIR / "ci.yml"

EXPECTED_PINNED_ACTIONS: dict[str, str] = {
    "actions/checkout": "de0fac2e4500dabe0009e67214ff5f5447ce83dd",
    "actions/setup-python": "ece7cb06caefa5fff74198d8649806c4678c61a1",
    "actions/setup-node": "48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e",
    "actions/cache": "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
}

ACTION_SHA_RE = re.compile(
    r"^(?P<repo>[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*)@(?P<sha>[0-9a-f]{40})$"
)
USES_LINE_RE = re.compile(r"^\s*(?:-\s+)?uses:\s*([^\s#]+)")
SECRET_EXPR_RE = re.compile(r"^\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}$")
CRON_FIELD_RE = re.compile(r"^[\d*/,-]+$")


class YamlParseError(ValueError):
    """Basit ve katı YAML ayrıştırıcısı tarafından fırlatılan sözdizimi hatası."""


def _strip_inline_comment(text: str) -> str:
    """Tırnak dışındaki `# ...` yorumunu kaldırır."""
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if in_double and ch == "\\":
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or text[idx - 1].isspace():
                return text[:idx].rstrip()
    if in_single or in_double:
        raise YamlParseError(f"Kapatılmamış tırnak: {text!r}")
    return text.rstrip()


def _split_mapping_entry(text: str) -> tuple[str, str] | None:
    """Tırnak ve `${{ ... }}` dışındaki ilk `: ` veya sondaki `:` ile anahtar/değer ayırır."""
    in_single = False
    in_double = False
    escaped = False
    brace_depth = 0
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if in_double and ch == "\\":
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch == "{":
                brace_depth += 1
            elif ch == "}" and brace_depth > 0:
                brace_depth -= 1
            elif ch == ":" and brace_depth == 0:
                next_is_sep = idx == len(text) - 1 or text[idx + 1].isspace()
                if next_is_sep:
                    key = text[:idx].strip()
                    val = text[idx + 1 :].strip()
                    return key, val
    return None


def _parse_scalar(raw: str) -> Any:
    """Skaler YAML değerini veya tek satırlı akış listesini (`[a, b]`) ayrıştırır."""
    value = raw.strip()
    if not value:
        return ""

    if value.startswith("[") and value.endswith("]"):
        inner = value[1:-1].strip()
        if not inner:
            return []
        return [_parse_scalar(part) for part in _split_flow_items(inner)]

    if value.startswith("{") and value.endswith("}") and not value.startswith("${{"):
        inner = value[1:-1].strip()
        if not inner:
            return {}
        mapping: dict[str, Any] = {}
        for part in _split_flow_items(inner):
            entry = _split_mapping_entry(part)
            if entry is None:
                raise YamlParseError(f"Geçersiz akış eşlemesi: {part!r}")
            k, v = entry
            key = str(_parse_scalar(k))
            if key in mapping:
                raise YamlParseError(f"Mükerrer akış anahtarı: {key!r}")
            mapping[key] = _parse_scalar(v)
        return mapping

    if (value.startswith('"') and value.endswith('"')) or (
        value.startswith("'") and value.endswith("'")
    ):
        if len(value) < 2:
            raise YamlParseError(f"Geçersiz tırnaklı skaler: {value!r}")
        if value[0] == "'":
            return value[1:-1].replace("''", "'")
        return value[1:-1].replace('\\"', '"').replace("\\\\", "\\")

    lowered = value.lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if lowered in ("null", "~"):
        return None
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    return value


def _split_flow_items(inner: str) -> list[str]:
    items: list[str] = []
    current: list[str] = []
    in_single = False
    in_double = False
    escaped = False
    for ch in inner:
        if escaped:
            current.append(ch)
            escaped = False
            continue
        if in_double and ch == "\\":
            current.append(ch)
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            current.append(ch)
        elif ch == '"' and not in_single:
            in_double = not in_double
            current.append(ch)
        elif ch == "," and not in_single and not in_double:
            items.append("".join(current).strip())
            current = []
        else:
            current.append(ch)
    if current:
        items.append("".join(current).strip())
    return items


def parse_workflow_yaml(text: str) -> dict[str, Any]:
    """GitHub Actions workflow YAML dosyasını stdlib ile katı biçimde ayrıştırır.

    - Sekme (`\\t`) girintisini reddeder.
    - Aynı düzeydeki mükerrer anahtarları reddeder.
    - Blok eşlemeler, listeler, akış dizileri (`[a, b]`) ve blok skalerleri (`|`, `>`) destekler.
    """
    raw_lines = text.splitlines()
    tokens: list[tuple[int, int, str]] = []
    for line_no, raw_line in enumerate(raw_lines, start=1):
        stripped_leading = raw_line.lstrip(" ")
        if stripped_leading.startswith("\t"):
            raise YamlParseError(f"Satır {line_no}: YAML girintisinde sekme (\\t) yasaktır.")
        indent = len(raw_line) - len(stripped_leading)
        if not stripped_leading or stripped_leading.startswith("#"):
            continue
        tokens.append((line_no, indent, stripped_leading))

    def parse_block_scalar(start_idx: int, parent_indent: int, style: str) -> tuple[str, int]:
        # Ham satırlar üzerinden blok skalerin satır numaralarını koruyarak oku.
        if start_idx >= len(tokens):
            return "", start_idx
        first_line_no, first_indent, _ = tokens[start_idx]
        if first_indent <= parent_indent:
            return "", start_idx

        idx = start_idx
        last_line_no = first_line_no
        while idx < len(tokens) and tokens[idx][1] >= first_indent:
            last_line_no = tokens[idx][0]
            idx += 1

        collected: list[str] = []
        for lno in range(first_line_no, last_line_no + 1):
            raw = raw_lines[lno - 1]
            if not raw.strip():
                collected.append("")
            else:
                collected.append(raw[first_indent:])
        sep = "\n" if style.startswith("|") else " "
        return sep.join(collected), idx

    def parse_node(idx: int, min_indent: int) -> tuple[Any, int]:
        if idx >= len(tokens):
            return None, idx
        _, indent, content = tokens[idx]
        if indent < min_indent:
            return None, idx
        if content == "-" or content.startswith("- "):
            return parse_sequence(idx, indent)
        return parse_mapping(idx, indent)

    def parse_sequence(idx: int, seq_indent: int) -> tuple[list[Any], int]:
        items: list[Any] = []
        while idx < len(tokens):
            line_no, indent, content = tokens[idx]
            if indent < seq_indent:
                break
            if indent > seq_indent:
                raise YamlParseError(
                    f"Satır {line_no}: Beklenmeyen liste girintisi ({indent} > {seq_indent})."
                )
            if not (content == "-" or content.startswith("- ")):
                break

            remainder = content[1:].strip()
            idx += 1
            if not remainder:
                child, idx = parse_node(idx, seq_indent + 1)
                items.append(child)
                continue

            cleaned = _strip_inline_comment(remainder)
            entry = _split_mapping_entry(cleaned)
            if entry is not None:
                key_raw, val_raw = entry
                item_indent = seq_indent + 2
                item_map: dict[str, Any] = {}
                key = str(_parse_scalar(key_raw))
                if val_raw in ("|", "|-", ">", ">-"):
                    val, idx = parse_block_scalar(idx, seq_indent, val_raw)
                elif val_raw == "":
                    val, idx = parse_node(idx, item_indent)
                else:
                    val = _parse_scalar(val_raw)
                item_map[key] = val

                if idx < len(tokens) and tokens[idx][1] >= item_indent:
                    extra_map, idx = parse_mapping(idx, tokens[idx][1])
                    for k, v in extra_map.items():
                        if k in item_map:
                            raise YamlParseError(f"Satır {line_no}: Mükerrer anahtar: {k!r}")
                        item_map[k] = v
                items.append(item_map)
            else:
                items.append(_parse_scalar(cleaned))
        return items, idx

    def parse_mapping(idx: int, map_indent: int) -> tuple[dict[str, Any], int]:
        mapping: dict[str, Any] = {}
        while idx < len(tokens):
            line_no, indent, content = tokens[idx]
            if indent < map_indent:
                break
            if indent > map_indent:
                raise YamlParseError(
                    f"Satır {line_no}: Beklenmeyen eşleme girintisi ({indent} > {map_indent})."
                )
            if content == "-" or content.startswith("- "):
                break

            cleaned = _strip_inline_comment(content)
            entry = _split_mapping_entry(cleaned)
            if entry is None:
                raise YamlParseError(f"Satır {line_no}: Geçersiz YAML eşleme satırı: {content!r}")
            key_raw, val_raw = entry
            key = str(_parse_scalar(key_raw))
            if key in mapping:
                raise YamlParseError(f"Satır {line_no}: Mükerrer anahtar: {key!r}")
            idx += 1

            if val_raw in ("|", "|-", ">", ">-"):
                val, idx = parse_block_scalar(idx, map_indent, val_raw)
            elif val_raw == "":
                if idx < len(tokens) and tokens[idx][1] > map_indent:
                    val, idx = parse_node(idx, map_indent + 1)
                else:
                    val = None
            else:
                val = _parse_scalar(val_raw)
            mapping[key] = val
        return mapping, idx

    parsed, next_idx = parse_node(0, 0)
    if next_idx != len(tokens):
        bad_line = tokens[next_idx][0]
        raise YamlParseError(f"Satır {bad_line}: Ayrıştırılmamış içerik kaldı.")
    if not isinstance(parsed, dict):
        raise YamlParseError("Workflow kökü YAML eşlemesi (dict) olmalıdır.")
    return parsed


def _collect_step_uses(workflow: dict[str, Any]) -> list[str]:
    uses_list: list[str] = []
    jobs = workflow.get("jobs", {})
    assert isinstance(jobs, dict)
    for job in jobs.values():
        assert isinstance(job, dict)
        for step in job.get("steps", []):
            if isinstance(step, dict) and "uses" in step:
                uses_list.append(str(step["uses"]))
    return uses_list


def _collect_job_env(job: dict[str, Any]) -> dict[str, str]:
    merged: dict[str, str] = {}
    if isinstance(job.get("env"), dict):
        for k, v in job["env"].items():
            merged[str(k)] = str(v)
    for step in job.get("steps", []):
        if isinstance(step, dict) and isinstance(step.get("env"), dict):
            for k, v in step["env"].items():
                merged[str(k)] = str(v)
    return merged


def _collect_job_run_scripts(job: dict[str, Any]) -> str:
    scripts = [
        str(step["run"])
        for step in job.get("steps", [])
        if isinstance(step, dict) and "run" in step
    ]
    return "\n".join(scripts)


class TestYamlParserSanity(unittest.TestCase):
    def test_rejects_tabs_and_duplicate_keys(self) -> None:
        with self.assertRaises(YamlParseError):
            parse_workflow_yaml("name: Test\n\tbad: true\n")

        with self.assertRaises(YamlParseError):
            parse_workflow_yaml("name: A\nname: B\n")

        with self.assertRaises(YamlParseError):
            parse_workflow_yaml('name: "unterminated\n')


class TestScrapeWorkflow(unittest.TestCase):
    def setUp(self) -> None:
        self.raw_text = SCRAPE_WORKFLOW_PATH.read_text(encoding="utf-8")
        self.workflow = parse_workflow_yaml(self.raw_text)
        self.registry = load_brand_registry()

    def test_scrape_workflow_exists_and_has_valid_top_level_structure(self) -> None:
        self.assertTrue(SCRAPE_WORKFLOW_PATH.is_file())
        for required_key in ("name", "on", "permissions", "concurrency", "jobs"):
            self.assertIn(required_key, self.workflow)
        self.assertEqual(set(self.workflow["jobs"].keys()), {"scrape", "notify"})

    def test_scrape_matrix_matches_brands_json_five_groups_exactly(self) -> None:
        scrape_job = self.workflow["jobs"]["scrape"]
        strategy = scrape_job["strategy"]
        matrix_groups = strategy["matrix"]["group"]
        registry_groups = list(self.registry.list_group_ids())

        self.assertEqual(len(matrix_groups), 5)
        self.assertEqual(matrix_groups, registry_groups)
        self.assertEqual(len(set(matrix_groups)), 5)

    def test_scrape_fail_fast_timeout_and_longest_group_budget_math(self) -> None:
        scrape_job = self.workflow["jobs"]["scrape"]
        self.assertIs(scrape_job["strategy"]["fail-fast"], False)

        # En uzun grup: independent_shoes (6 marka × 210 sn = 1260 sn = 21 dk)
        max_group_seconds = max(
            sum(
                self.registry.get_brand(slug).soft_budget_seconds
                for slug in group.brands
            )
            for group in self.registry.groups
        )
        self.assertEqual(max_group_seconds, 6 * 210)
        min_minutes_needed = math.ceil(max_group_seconds / 60)
        self.assertEqual(min_minutes_needed, 21)

        timeout_minutes = scrape_job["timeout-minutes"]
        self.assertEqual(timeout_minutes, 30)
        self.assertGreaterEqual(timeout_minutes, min_minutes_needed + 5)

        run_scripts = _collect_job_run_scripts(scrape_job)
        self.assertIn(
            'python -m scraper.main --section all --group "${{ matrix.group }}"',
            run_scripts,
        )
        self.assertIn("--dry-run", run_scripts)

    def test_scrape_triggers_cron_concurrency_and_least_privilege_permissions(self) -> None:
        self.assertEqual(self.workflow["permissions"], {"contents": "read"})

        concurrency = self.workflow["concurrency"]
        self.assertIsInstance(concurrency["group"], str)
        self.assertIn("${{ github.ref }}", concurrency["group"])
        self.assertIs(concurrency["cancel-in-progress"], False)

        triggers = self.workflow["on"]
        self.assertIn("schedule", triggers)
        schedules = triggers["schedule"]
        self.assertGreaterEqual(len(schedules), 1)
        cron_expr = schedules[0]["cron"]
        cron_fields = cron_expr.split()
        self.assertEqual(len(cron_fields), 5)
        for field in cron_fields:
            self.assertRegex(field, CRON_FIELD_RE)

        # Cron sapma ve hedef gecikme açıklaması workflow içinde dokümante edilmeli
        lowered_raw = self.raw_text.lower()
        self.assertIn("cron sapma", lowered_raw)
        self.assertIn("gecikme", lowered_raw)

        # Manuel test için boolean dry_run girdisi
        dispatch_inputs = triggers["workflow_dispatch"]["inputs"]
        self.assertIn("dry_run", dispatch_inputs)
        self.assertEqual(dispatch_inputs["dry_run"]["type"], "boolean")
        self.assertIs(dispatch_inputs["dry_run"]["default"], False)

    def test_notify_job_is_single_dependent_job_outside_matrix(self) -> None:
        scrape_job = self.workflow["jobs"]["scrape"]
        notify_job = self.workflow["jobs"]["notify"]

        # notify matris içinde değil, ayrı tekil iş olmalı
        self.assertNotIn("strategy", notify_job)
        self.assertNotIn("matrix", notify_job)
        self.assertNotIn("scraper.notifier", _collect_job_run_scripts(scrape_job))

        needs = notify_job["needs"]
        self.assertEqual(needs, ["scrape"])
        self.assertEqual(notify_job["if"], "${{ !cancelled() }}")
        self.assertEqual(notify_job["timeout-minutes"], 10)

        notify_scripts = _collect_job_run_scripts(notify_job)
        self.assertIn("python -m scraper.notifier", notify_scripts)
        self.assertIn("python -m scraper.notifier --dry-run", notify_scripts)

    def test_scrape_and_notify_secrets_follow_least_privilege(self) -> None:
        scrape_env = _collect_job_env(self.workflow["jobs"]["scrape"])
        notify_env = _collect_job_env(self.workflow["jobs"]["notify"])

        scrape_secret_vars = {
            k: v for k, v in scrape_env.items() if k.startswith(("SUPABASE_", "VAPID_"))
        }
        self.assertEqual(
            scrape_secret_vars,
            {
                "SUPABASE_URL": "${{ secrets.SUPABASE_URL }}",
                "SUPABASE_SERVICE_ROLE_KEY": "${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}",
            },
        )
        # VAPID anahtarları tarayıcı işine asla aktarılmamalı
        self.assertNotIn("VAPID_PRIVATE_KEY", scrape_env)
        self.assertNotIn("VAPID_CLAIMS_SUB", scrape_env)

        notify_secret_vars = {
            k: v for k, v in notify_env.items() if k.startswith(("SUPABASE_", "VAPID_"))
        }
        self.assertEqual(
            notify_secret_vars,
            {
                "SUPABASE_URL": "${{ secrets.SUPABASE_URL }}",
                "SUPABASE_SERVICE_ROLE_KEY": "${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}",
                "VAPID_PRIVATE_KEY": "${{ secrets.VAPID_PRIVATE_KEY }}",
                "VAPID_CLAIMS_SUB": "${{ secrets.VAPID_CLAIMS_SUB }}",
            },
        )

        for env_map in (scrape_secret_vars, notify_secret_vars):
            for key, expr in env_map.items():
                match = SECRET_EXPR_RE.fullmatch(expr)
                self.assertIsNotNone(match, f"{key} yalnız GitHub Secrets üzerinden aktarılmalı")
                assert match is not None
                self.assertEqual(match.group(1), key)

    def test_python_setup_version_and_requirements_cache(self) -> None:
        for job_name in ("scrape", "notify"):
            job = self.workflow["jobs"][job_name]
            setup_steps = [
                s
                for s in job["steps"]
                if isinstance(s, dict) and str(s.get("uses", "")).startswith("actions/setup-python@")
            ]
            self.assertEqual(len(setup_steps), 1)
            with_cfg = setup_steps[0]["with"]
            self.assertEqual(with_cfg["python-version"], "3.14")
            self.assertEqual(with_cfg["cache"], "pip")
            self.assertEqual(with_cfg["cache-dependency-path"], "scraper/requirements.txt")

    def test_scrape_job_caches_and_installs_playwright_chromium(self) -> None:
        scrape_job = self.workflow["jobs"]["scrape"]
        cache_steps = [
            s
            for s in scrape_job["steps"]
            if isinstance(s, dict) and str(s.get("uses", "")).startswith("actions/cache@")
        ]
        self.assertEqual(len(cache_steps), 1)
        self.assertEqual(cache_steps[0]["with"]["path"], "~/.cache/ms-playwright")

        scripts = _collect_job_run_scripts(scrape_job)
        self.assertIn("python -m playwright install chromium", scripts)
        self.assertIn("python -m playwright install-deps chromium", scripts)


class TestCiWorkflow(unittest.TestCase):
    def setUp(self) -> None:
        self.raw_text = CI_WORKFLOW_PATH.read_text(encoding="utf-8")
        self.workflow = parse_workflow_yaml(self.raw_text)

    def test_ci_triggers_permissions_and_concurrency(self) -> None:
        self.assertTrue(CI_WORKFLOW_PATH.is_file())
        triggers = self.workflow["on"]
        self.assertIn("pull_request", triggers)
        self.assertIn("push", triggers)
        self.assertIn("main", triggers["pull_request"]["branches"])
        self.assertIn("main", triggers["push"]["branches"])

        self.assertEqual(self.workflow["permissions"], {"contents": "read"})
        self.assertIs(self.workflow["concurrency"]["cancel-in-progress"], True)

    def test_ci_python_job_runs_unittest_discover_from_repo_root(self) -> None:
        py_job = self.workflow["jobs"]["python-tests"]
        self.assertEqual(py_job["runs-on"], "ubuntu-latest")
        self.assertLessEqual(py_job["timeout-minutes"], 15)

        scripts = _collect_job_run_scripts(py_job)
        self.assertIn("-r scraper/requirements.txt", scripts)
        self.assertIn("python -m unittest discover -s scraper/tests", scripts)

    def test_ci_web_job_runs_typecheck_test_and_lint_with_node_24(self) -> None:
        web_job = self.workflow["jobs"]["web-ci"]
        self.assertEqual(web_job["defaults"]["run"]["working-directory"], "web")

        node_steps = [
            s
            for s in web_job["steps"]
            if isinstance(s, dict) and str(s.get("uses", "")).startswith("actions/setup-node@")
        ]
        self.assertEqual(len(node_steps), 1)
        self.assertEqual(node_steps[0]["with"]["node-version"], "24.x")
        self.assertEqual(node_steps[0]["with"]["cache-dependency-path"], "web/package-lock.json")

        scripts = _collect_job_run_scripts(web_job)
        for cmd in ("npm ci", "npx tsc --noEmit", "npm test", "npm run lint"):
            self.assertIn(cmd, scripts)

    def test_ci_workflow_uses_zero_secrets(self) -> None:
        self.assertNotIn("secrets.", self.raw_text)


class TestWorkflowSecurityAcrossAllFiles(unittest.TestCase):
    def test_all_workflow_uses_pinned_to_full_commit_sha(self) -> None:
        workflow_files = sorted(WORKFLOWS_DIR.glob("*.yml")) + sorted(WORKFLOWS_DIR.glob("*.yaml"))
        self.assertEqual(
            {p.name for p in workflow_files},
            {"scrape.yml", "ci.yml"},
        )

        for wf_path in workflow_files:
            raw = wf_path.read_text(encoding="utf-8")
            parsed = parse_workflow_yaml(raw)

            parsed_uses = _collect_step_uses(parsed)
            regex_uses = [
                m.group(1)
                for line in raw.splitlines()
                if (m := USES_LINE_RE.match(line)) is not None
            ]
            self.assertTrue(parsed_uses, f"{wf_path.name} içinde action adımı bulunamadı")
            self.assertEqual(parsed_uses, regex_uses)

            for action_ref in parsed_uses:
                match = ACTION_SHA_RE.fullmatch(action_ref)
                self.assertIsNotNone(
                    match,
                    f"{wf_path.name}: '{action_ref}' 40 karakterlik tam commit SHA'sına sabitlenmemiş",
                )
                assert match is not None
                repo, sha = match.group("repo"), match.group("sha")
                if repo in EXPECTED_PINNED_ACTIONS:
                    self.assertEqual(
                        sha,
                        EXPECTED_PINNED_ACTIONS[repo],
                        f"{wf_path.name}: {repo} beklenen sabit SHA ile uyuşmuyor",
                    )

    def test_no_plaintext_secrets_or_credentials_in_workflows(self) -> None:
        forbidden_patterns = (
            re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),  # JWT
            re.compile(r"https://[a-z0-9-]+\.supabase\.co", re.IGNORECASE),
            re.compile(r"BEGIN\s+[A-Z ]*PRIVATE KEY"),
            re.compile(r"mailto:[^\s\"']+"),
            re.compile(r"sb_secret_[A-Za-z0-9_-]+"),
        )
        for wf_path in (SCRAPE_WORKFLOW_PATH, CI_WORKFLOW_PATH):
            raw = wf_path.read_text(encoding="utf-8")
            for pattern in forbidden_patterns:
                self.assertIsNone(
                    pattern.search(raw),
                    f"{wf_path.name} içinde düz metin gizli desen tespit edildi: {pattern.pattern}",
                )


if __name__ == "__main__":
    unittest.main()

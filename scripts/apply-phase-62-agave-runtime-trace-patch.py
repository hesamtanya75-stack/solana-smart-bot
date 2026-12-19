#!/usr/bin/env python3
"""Apply the reviewed Phase 62 patch to one exact, pinned Agave checkout.

The patch is kept as a unified diff for review. This applier matches each hunk's
old-side context exactly instead of trusting line offsets, and refuses ambiguous
or missing matches. It performs no network, ledger, key, signing, or deployment
operations.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

PINNED_AGAVE_COMMIT = "1e809a7adad6b413f70c3e2171ab7a89b4fa9e87"
PATCH_RELATIVE_PATH = Path("agave-patches/phase-62-runtime-instruction-trace.patch")
ALLOWED_PATHS = {
    "program-runtime/src/invoke_context.rs",
    "svm/src/transaction_execution_result.rs",
    "svm/src/transaction_processor.rs",
    "svm/src/transaction_commit_result.rs",
    "svm/tests/integration_test.rs",
    "runtime/src/bank.rs",
    "runtime/src/account_saver.rs",
    "runtime/src/bank/tests.rs",
    "runtime/src/transaction_execution.rs",
    "unified-scheduler-pool/src/lib.rs",
    "rpc/src/transaction_status_service.rs",
    "ledger/src/blockstore_processor.rs",
    "ledger/Cargo.toml",
    "runtime/src/bank_forks.rs",
}


def fail(message: str) -> None:
    raise SystemExit(f"phase-62 Agave patch refused: {message}")


def parse_patch(patch_text: str):
    sections = []
    current_path = None
    current_hunk = None

    def finish_hunk():
        nonlocal current_hunk
        if current_hunk is not None:
            if not current_hunk["body"]:
                fail(f"empty hunk in {current_path}")
            sections[-1]["hunks"].append(current_hunk)
            current_hunk = None

    for line in patch_text.splitlines():
        if line.startswith("diff --git "):
            finish_hunk()
            try:
                current_path = line.split(" b/", 1)[1]
            except IndexError:
                fail(f"malformed diff header: {line}")
            if current_path not in ALLOWED_PATHS:
                fail(f"unexpected target path: {current_path}")
            sections.append({"path": current_path, "hunks": []})
        elif line.startswith("@@ "):
            finish_hunk()
            try:
                old_range = line.split("@@", 2)[1].strip().split()[0]
                old_start = int(old_range.split(",", 1)[0].lstrip("-"))
            except (IndexError, ValueError):
                fail(f"malformed hunk header: {line}")
            current_hunk = {"old_start": old_start, "body": []}
        elif current_hunk is not None:
            if line.startswith((" ", "+", "-")):
                current_hunk["body"].append(line)
            elif line == "" or line.startswith("\\ No newline"):
                # Empty separators are outside hunks; true blank context is " ".
                continue
            else:
                fail(f"unexpected line inside hunk for {current_path}: {line!r}")
    finish_hunk()

    if not sections:
        fail("patch contains no file sections")
    return sections


def validate_trace_result_initializers(patch_text: str) -> None:
    """Refuse patches that leave a CommittedTransaction trace field uninitialized."""
    required = ("runtime_instruction_trace: None", "runtime_instruction_trace_capture_error: None")
    for variant in ("FeesOnly", "NoOp"):
        match = re.search(
            rf"ProcessedTransaction::{variant}\([^\n]+\) => Ok\(CommittedTransaction \{{(.*?)\n\s*\}}\),",
            patch_text,
            re.DOTALL,
        )
        if match is None:
            fail(f"missing {variant} CommittedTransaction patch hunk")
        for field in required:
            if field not in match.group(1):
                fail(f"{variant} CommittedTransaction does not initialize {field}")


def find_exact_block(lines: list[str], block: list[str], expected: int, path: str, old_start: int) -> int:
    if not block:
        fail(f"empty old-side context for {path}:{old_start}")
    matches = [
        index
        for index in range(0, len(lines) - len(block) + 1)
        if lines[index:index + len(block)] == block
    ]
    if not matches:
        fail(f"old-side context not found for {path}:{old_start}")
    if len(matches) == 1:
        return matches[0]

    # Multiple identical contexts are only accepted when the hunk's pinned
    # source line and accumulated prior insertions identify one unique nearest match.
    distances = sorted((abs(index - expected), index) for index in matches)
    if len(distances) > 1 and distances[0][0] == distances[1][0]:
        fail(f"ambiguous old-side context for {path}:{old_start}: {matches}")
    return distances[0][1]


def main() -> None:
    repo_root = Path(__file__).resolve().parents[1]
    agave_root = repo_root / "agave"
    patch_path = repo_root / PATCH_RELATIVE_PATH

    if not agave_root.is_dir():
        fail("expected Agave checkout at ./agave")
    actual_pin = subprocess.check_output(
        ["git", "-C", str(agave_root), "rev-parse", "HEAD"], text=True
    ).strip()
    if actual_pin != PINNED_AGAVE_COMMIT:
        fail(f"Agave checkout is {actual_pin}, expected {PINNED_AGAVE_COMMIT}")

    patch_text = patch_path.read_text(encoding="utf-8")
    validate_trace_result_initializers(patch_text)
    sections = parse_patch(patch_text)

    # A unified patch may contain multiple diff sections for the same path.
    # Merge them before editing so every hunk is applied to one in-memory copy;
    # otherwise a later section would reread the original file and overwrite
    # the changes made by an earlier section for that same path.
    sections_by_path = {}
    for section in sections:
        grouped = sections_by_path.setdefault(
            section["path"], {"path": section["path"], "hunks": []}
        )
        grouped["hunks"].extend(section["hunks"])
    sections = list(sections_by_path.values())
    total_hunks = 0

    for section in sections:
        path = section["path"]
        target = agave_root / path
        if not target.is_file():
            fail(f"target file missing: {path}")
        lines = target.read_text(encoding="utf-8").splitlines()
        delta = 0

        for hunk in section["hunks"]:
            old_lines = [
                entry[1:]
                for entry in hunk["body"]
                if entry.startswith((" ", "-"))
            ]
            new_lines = [
                entry[1:]
                for entry in hunk["body"]
                if entry.startswith((" ", "+"))
            ]
            expected = max(0, hunk["old_start"] - 1 + delta)
            position = find_exact_block(
                lines, old_lines, expected, path, hunk["old_start"]
            )
            lines[position:position + len(old_lines)] = new_lines
            delta += len(new_lines) - len(old_lines)
            total_hunks += 1

        # Git treats an extra empty final line as a whitespace error. Keep the
        # conventional single terminating newline after applying patch hunks.
        while lines and not lines[-1]:
            lines.pop()
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")

    subprocess.run(
        ["git", "-C", str(agave_root), "diff", "--check"],
        check=True,
    )
    print(
        f"Applied {total_hunks} exact-context hunks to {len(sections)} files "
        f"at pinned Agave {PINNED_AGAVE_COMMIT}."
    )


if __name__ == "__main__":
    main()

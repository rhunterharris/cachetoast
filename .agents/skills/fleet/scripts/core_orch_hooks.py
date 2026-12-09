"""Shield a Core Repo-Orchestrator's context in Claude Code without session state.

Hook contract: Claude Code hooks reference, https://code.claude.com/docs/en/hooks
(read 2026-12-06, Claude Code 2.1.336). SessionStart and PostToolUse add text with
hookSpecificOutput.additionalContext. PreToolUse prints nothing at all when it
abstains ("Exit code 0 with no output means the hook has no decision to report, so
the tool call continues through the normal permission flow"). It prints "deny" only
for a file edit that is not the orchestrator's. It never prints "allow" or "ask".

Active only when the session's project directory is a <repo>-core-orch-<tag>-<gen>
worktree and the call is not from a subagent. Wire it in the repo's
.claude/settings.json (PLAYBOOK section 4 has the three entries).

Modes (FLEET_CORE_ORCH_GUARD):
- unset or any other value: files. SessionStart adds the reminder, and after a
  compaction one line to read the durable files again. PostToolUse adds one line after
  a Bash or Read result of LARGE_RESULT characters or more (a Read of a brief or of a
  REREADS file gives no line). PreToolUse denies Edit, Write, and NotebookEdit on a
  file in a Git checkout, except the briefs repo and, in the orchestrator's own
  worktree, QUESTIONS.md, SCOPE.md, and specs/ (dispatch specs for --spec-file).
  Untracked files under tmp/ are also writable in the Core checkout and in
  registered linked worktrees outside ~/src.
- remind: the reminder, the re-read line, and the large-result line. PreToolUse
  always abstains.
- off: none of these. The compaction handoff line stays active.

"These should have their own shielding similar to the meta-orchestrator to save their
context and keep them running longer." (Hunter, 2026-12-06 8:11 PM ET).

Commands are never classified: orca, git, and landing commands always run. This is
a reminder plus a file guard, not a sandbox.
"""

import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path


CORE_ORCH = "-core-orch-"
HANDOFF_COMPACTIONS = 5
LARGE_RESULT = 8000
FRESH = 60
MODE_ENV = "FLEET_CORE_ORCH_GUARD"
FILE_TOOLS = {"Edit": "file_path", "Write": "file_path", "NotebookEdit": "notebook_path"}
LEDGERS = ("QUESTIONS.md", "SCOPE.md")
SPECS = "specs"
REREADS = ("PLAYBOOK.md", "INBOX.md", "orchestration.md")
REMINDER = (
    "Core Repo-Orchestrator reminder: orchestrate; do not do the work in this context. "
    "Give each initiative to a Work-Orchestrator. It starts the workers and the Stage 3 reviewer, "
    "runs the review rounds, and returns one receipt. Give bulk reads, diffs, and test runs to a "
    "subagent or a worker and ask for a summary. Keep this context for dispatch, mail, landing, and "
    "git sync. Write each owner ruling into its durable file in the turn that it arrives, and change "
    "the old text in place."
)
REREAD = (
    "Compaction {count} (handoff at {bar}). Read again now: the active Item Briefs of your open work, and "
    ".agents/skills/fleet/references/orchestration.md. This re-read does not need a handoff."
)
HANDOFF = (
    "HANDOFF REQUIRED ({count} compactions). Launch <repo>-core-orch-<tag>-<gen+1> and park "
    "(fleet-ops PLAYBOOK section 4)."
)
LARGE = (
    "Core Repo-Orchestrator: that {tool} result put about {kb} kB in this context. Give bulk reads, "
    "diffs, and test runs to a subagent or a worker and ask for a summary, or read a slice."
)
DENY = (
    "Core Repo-Orchestrator file guard: {tool} target is a file in a Git checkout. Give the edit to "
    "a Work-Orchestrator or a worker. Briefs, scratch files, specs/, QUESTIONS.md, and SCOPE.md stay yours."
)


def mode():
    return os.environ.get(MODE_ENV, "").strip().casefold()


def context(event, *lines):
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": "\n".join(lines)}}


def compactions(payload):
    """Return the times of the compaction records in the transcript (None for an unreadable time).

    A line that is not complete JSON is skipped, so a record that is being written does not
    hide the complete records before it.
    """
    times = []
    try:
        with Path(payload["transcript_path"]).open(encoding="utf-8", errors="replace") as transcript:
            for line in transcript:
                if '"compact_boundary"' not in line:
                    continue
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                if isinstance(record, dict) and (record.get("type"), record.get("subtype")) == ("system", "compact_boundary"):
                    try:
                        times.append(datetime.fromisoformat(record["timestamp"].replace("Z", "+00:00")).timestamp())
                    except (KeyError, ValueError, TypeError, AttributeError):
                        times.append(None)
    except (OSError, TypeError, KeyError):
        pass
    return times


def session_start(payload):
    times = compactions(payload)
    count = len(times)
    if payload.get("source") == "compact":
        # The transcript write can lag the compaction that fired this hook. A record older than
        # FRESH seconds is from an earlier compaction, so this compaction is one more than those.
        now = time.time()
        count = max(count, 1 + sum(1 for moment in times if moment is None or now - moment > FRESH))
    lines = [] if mode() == "off" else [REMINDER]
    if count and lines:
        lines.append(REREAD.format(count=count, bar=HANDOFF_COMPACTIONS))
    if count >= HANDOFF_COMPACTIONS:
        lines.append(HANDOFF.format(count=count))
    return context("SessionStart", *lines) if lines else None


def absolute_target(raw, cwd):
    """Return the absolute tool path before resolving symlinks and '..'."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    path = Path(os.path.expanduser(raw))
    if not path.is_absolute():
        if not isinstance(cwd, str) or not Path(cwd).is_absolute():
            return None
        path = Path(os.path.realpath(cwd)) / path
    return path


def resolve(raw, cwd):
    """Return the real absolute path for a tool target, or None when it cannot be known."""
    path = absolute_target(raw, cwd)
    return Path(os.path.realpath(path)) if path is not None else None


def checkout(path):
    """Return the Git checkout that holds path (a directory with a .git entry), or None."""
    for parent in path.parents:
        if (parent / ".git").exists():
            return parent
    return None


def briefs():
    return Path(os.path.realpath(Path.home() / "orca" / "briefs"))


def git_output(repo, *arguments):
    try:
        result = subprocess.run(
            ["git", "--no-optional-locks", "-C", str(repo), *arguments],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=1,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout if result.returncode == 0 else None


def checkout_scratch(path, target, repo, root):
    """Check the registered worktree and its tracked paths before exempting tmp/."""
    if not target.parent.is_relative_to(repo / "tmp") or Path(os.path.abspath(path)) != target:
        return False
    studio = Path(os.path.realpath(Path.home() / "src"))
    if Path(str(repo).casefold()).is_relative_to(Path(str(studio).casefold())):
        return False

    listing = git_output(repo, "worktree", "list", "--porcelain", "-z")
    if not listing:
        return False
    worktrees = [item.removeprefix(b"worktree ") for item in listing.split(b"\0")
                 if item.startswith(b"worktree ")]
    # Git lists the primary checkout first. Only the Core may use that entry.
    eligible = worktrees if repo == root else worktrees[1:]
    if not any(Path(os.path.realpath(os.fsdecode(entry))) == repo for entry in eligible):
        return False

    # Check both the index and HEAD, including staged additions and removals.
    # Match case aliases on case-insensitive filesystems and treat metacharacters literally.
    pathspec = f":(icase,literal){target.relative_to(repo).as_posix()}"
    return git_output(repo, "ls-files", "-z", "--with-tree=HEAD", "--", pathspec) == b""


def pre_tool_use(payload, root):
    """Return a deny verdict, or None to abstain."""
    tool = payload.get("tool_name")
    arguments = payload.get("tool_input")
    if mode() in ("remind", "off") or tool not in FILE_TOOLS or not isinstance(arguments, dict):
        return None
    path = absolute_target(arguments.get(FILE_TOOLS[tool]), payload.get("cwd"))
    if path is None:
        return None
    target = Path(os.path.realpath(path))
    repo = checkout(target)
    if repo is None or target.is_relative_to(briefs()):
        return None
    if repo == root and (target in [root / name for name in LEDGERS] or target.is_relative_to(root / SPECS)):
        return None
    if checkout_scratch(path, target, repo, root):
        return None
    return {"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": DENY.format(tool=tool),
    }}


def post_tool_use(payload):
    if mode() == "off" or "tool_response" not in payload:
        return None
    arguments = payload.get("tool_input")
    if payload.get("tool_name") == "Read" and isinstance(arguments, dict):
        target = resolve(arguments.get("file_path"), payload.get("cwd"))
        if target is not None and (target.name in REREADS or target.is_relative_to(briefs())):
            return None
    size = len(json.dumps(payload["tool_response"], ensure_ascii=False))
    if size < LARGE_RESULT:
        return None
    return context("PostToolUse", LARGE.format(tool=payload.get("tool_name"), kb=round(size / 1000)))


def response():
    """Return the hook output, or None for no output.

    Fail safe: a session that is not a Core Repo-Orchestrator, a subagent call, an
    unreadable payload, and an unknown target all print nothing and exit 0, so
    Claude Code's normal flow runs.
    """
    event = sys.argv[1] if len(sys.argv) == 2 else None
    try:
        payload = json.load(sys.stdin)
        if not isinstance(payload, dict) or payload.get("agent_id"):
            return None
        project = os.environ.get("CLAUDE_PROJECT_DIR") or payload.get("cwd")
        if not isinstance(project, str) or not Path(project).is_absolute():
            return None
        root = Path(os.path.realpath(project))
        if CORE_ORCH not in root.name:
            return None
        if event == "session-start":
            return session_start(payload)
        if event == "pre-tool-use":
            return pre_tool_use(payload, root)
        if event == "post-tool-use":
            return post_tool_use(payload)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return None
    return None


if __name__ == "__main__":
    output = response()
    if output is not None:
        print(json.dumps(output, separators=(",", ":")))

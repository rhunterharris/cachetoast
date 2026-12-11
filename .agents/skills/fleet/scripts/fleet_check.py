#!/usr/bin/env python3
"""Check a repo's fleet bundle against its lock, and optionally against the release record.

States: not installed, excluded, current, behind, corrupt. Exit 1 on corrupt, else 0.
The offline check reads files only. Use `--base REF [--head REF]` to check
citation changes in a Git range, or `--baseline DIR` with a staged snapshot.
`--source` adds a freshness check against a fetched fleet-ops release record.
"""

import sys

sys.dont_write_bytecode = True

import argparse  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import subprocess  # noqa: E402
from collections import Counter  # noqa: E402
from pathlib import Path, PurePosixPath  # noqa: E402

BUNDLE = PurePosixPath(".agents/skills/fleet")
LOCK = BUNDLE / "LOCK.json"
CLAUDE_LINK = PurePosixPath(".claude", "skills", "fleet")
CLAUDE_LINK_TARGET = "../../.agents/skills/fleet"
CLAUDE_SKILLS = PurePosixPath(".claude", "skills")
CLAUDE_SKILLS_TARGET = "../.agents/skills"
AGENTS = PurePosixPath("AGENTS.md")
RECORD = "bundle/releases.json"
BEGIN = re.compile(r"<!-- fleet:begin v(\d+) -->")
END = "<!-- fleet:end -->"
IGNORED = {"__pycache__", ".DS_Store"}
SHA256 = re.compile(r"[0-9a-f]{64}")
PLAYBOOK_CITATION = re.compile(
    r"(?:PLAYBOOK\.md|Playbook)\s*(?:§\s*[\w.-]*|#\d[\w.-]*)", re.IGNORECASE
)
STATES = ("not installed", "excluded", "current", "behind", "corrupt")


def render_block(version):
    """Return the generated AGENTS.md pointer block for a bundle version."""
    return (
        f"<!-- fleet:begin v{version} -->\n"
        f"## Fleet rules (shared bundle v{version})\n"
        "\n"
        "Shared fleet rules are in `.agents/skills/fleet/SKILL.md`. "
        "Read them before you dispatch, review, land, or write an owner report.\n"
        "First run `python3 .agents/skills/fleet/scripts/fleet_check.py` "
        "and report each `DEGRADED` line.\n"
        f"{END}\n"
    )


def render_lock(version, release_date, files):
    """Return LOCK.json bytes. The lock does not hash itself."""
    lock = {
        "bundle": "fleet",
        "version": version,
        "release_date": release_date,
        "source": {"repo": "fleet-ops", "record": RECORD},
        "files": dict(sorted(files.items())),
    }
    return (json.dumps(lock, indent=2) + "\n").encode()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def split_block(text):
    """Return (before, block, after, version) for one marker block, or None if absent.

    Raise ValueError when the markers are unbalanced or repeated.
    """
    lines = text.splitlines(keepends=True)
    begins = [i for i, line in enumerate(lines) if BEGIN.fullmatch(line.rstrip("\r\n"))]
    ends = [i for i, line in enumerate(lines) if line.rstrip("\r\n") == END]
    loose = [i for i, line in enumerate(lines) if "fleet:begin" in line or "fleet:end" in line]
    if not begins and not ends and not loose:
        return None
    if len(begins) != 1 or len(ends) != 1 or ends[0] < begins[0] or len(loose) != 2:
        raise ValueError("AGENTS.md needs exactly one fleet:begin and one later fleet:end marker")
    start, stop = begins[0], ends[0] + 1
    version = int(BEGIN.fullmatch(lines[start].rstrip("\r\n"))[1])
    return "".join(lines[:start]), "".join(lines[start:stop]), "".join(lines[stop:]), version


class FsReader:
    """Read a working tree without Git."""

    def __init__(self, root):
        self.root = Path(root)

    def _path(self, rel):
        return self.root / str(rel)

    def read(self, rel):
        path = self._path(rel)
        if path.is_symlink() or not path.is_file():
            return None
        return path.read_bytes()

    def link(self, rel):
        path = self._path(rel)
        return os.readlink(path) if path.is_symlink() else None

    def exists(self, rel):
        path = self._path(rel)
        return path.is_symlink() or path.exists()

    def is_dir(self, rel):
        path = self._path(rel)
        return path.is_dir() and not path.is_symlink()

    def list_files(self, rel):
        base = self._path(rel)
        found = []
        for current, dirs, files in os.walk(base, followlinks=False):
            dirs[:] = sorted(d for d in dirs if d not in IGNORED)
            here = Path(current)
            for name in dirs:
                if (here / name).is_symlink():
                    found.append((here / name).relative_to(base).as_posix())
            for name in files:
                if name not in IGNORED:
                    found.append((here / name).relative_to(base).as_posix())
        return sorted(found)


class GitTreeReader:
    """Read one commit of a Git repository with plumbing commands only."""

    def __init__(self, repo, ref):
        self.repo = str(repo)
        self.ref = ref

    def _git(self, *args):
        result = subprocess.run(
            ["git", "-C", self.repo, *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        )
        return result.stdout if result.returncode == 0 else None

    def entry(self, rel):
        out = self._git("ls-tree", "-z", "--full-tree", self.ref, "--", str(rel))
        if not out:
            return None
        meta, _, path = out.rstrip(b"\0").partition(b"\t")
        if path.decode() != str(rel):
            return None
        mode, _, sha = meta.decode().split(" ")
        return mode, sha

    def _blob(self, sha):
        return self._git("cat-file", "blob", sha)

    def read(self, rel):
        entry = self.entry(rel)
        if entry is None or entry[0] not in {"100644", "100755"}:
            return None
        return self._blob(entry[1])

    def link(self, rel):
        entry = self.entry(rel)
        if entry is None or entry[0] != "120000":
            return None
        return self._blob(entry[1]).decode()

    def exists(self, rel):
        return self.entry(rel) is not None

    def is_dir(self, rel):
        entry = self.entry(rel)
        return entry is not None and entry[0] == "040000"

    def list_files(self, rel):
        return [path for path, _mode in self.list_entries(rel)]

    def list_entries(self, rel):
        out = self._git("ls-tree", "-r", "-z", "--full-tree", self.ref, "--", str(rel))
        entries = []
        prefix = f"{rel}/"
        for record in (out or b"").split(b"\0"):
            if not record:
                continue
            meta, _, path = record.partition(b"\t")
            path = path.decode()
            if path.startswith(prefix):
                entries.append((path[len(prefix):], meta.decode().split(" ")[0]))
        return sorted(entries)


class Result:
    def __init__(self, state, version=None, reasons=(), latest=None):
        self.state = state
        self.version = version
        self.reasons = list(reasons)
        self.latest = latest

    def lines(self, freshness_checked):
        version = f"v{self.version}" if self.version is not None else "no version"
        if self.state == "corrupt":
            return [f"fleet bundle: corrupt: {reason}" for reason in self.reasons]
        if self.state == "behind":
            return [f"fleet bundle: behind ({version})",
                    f"fleet bundle: DEGRADED: repo at {version}, fleet at v{self.latest}. "
                    "Sync before the next dispatch."]
        if self.state == "current":
            scope = "" if freshness_checked else ", offline integrity only"
            return [f"fleet bundle: current ({version}{scope})"]
        return [f"fleet bundle: {self.state}"]


def parse_lock(data):
    try:
        lock = json.loads(data)
    except (TypeError, ValueError, UnicodeDecodeError):
        return None, "LOCK.json: not valid JSON"
    if not isinstance(lock, dict) or lock.get("bundle") != "fleet":
        return None, "LOCK.json: not a fleet bundle lock"
    version = lock.get("version")
    files = lock.get("files")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        return None, "LOCK.json: version is not a positive integer"
    if not isinstance(files, dict) or not files or not all(
        isinstance(k, str) and isinstance(v, str) and SHA256.fullmatch(v) for k, v in files.items()
    ):
        return None, "LOCK.json: files must map paths to SHA-256 hashes"
    for name in files:
        parts = PurePosixPath(name).parts
        if name == "LOCK.json" or not parts or ".." in parts or PurePosixPath(name).is_absolute():
            return None, f"LOCK.json: invalid file path {name!r}"
    return lock, None


def releases_by_version(record):
    releases = {}
    for release in record.get("releases", []):
        releases[release["version"]] = release
    return releases


def latest_approved_version(record):
    return max((version for version, release in releases_by_version(record).items()
                if release.get("status") == "approved"), default=None)


def citations(content):
    return Counter(re.sub(r"\s+", "", match[0].casefold()).rstrip(".")
                   for match in PLAYBOOK_CITATION.finditer(content))


def citation_text(reader, path):
    content = (reader.read(path) or b"").decode(errors="replace")
    if path == AGENTS:
        try:
            block = split_block(content)
        except ValueError:
            block = None
        if block is not None:
            return block[0] + block[2]
    return content


def assess(reader, *, record=None, name=None, is_source=None, check_citations=True, citation_base=None):
    """Return the bundle state of one repo tree."""
    agents = reader.read(AGENTS)
    try:
        block = split_block(agents.decode()) if agents is not None else None
        block_error = None
    except (ValueError, UnicodeDecodeError) as error:
        block, block_error = None, str(error)
    has_bundle = reader.exists(BUNDLE)
    has_link = reader.exists(CLAUDE_LINK)
    excluded = bool(record and name and name in record.get("excluded", []))

    if not has_bundle and block is None and block_error is None and not has_link:
        return Result("excluded" if excluded else "not installed")
    if excluded:
        return Result("corrupt", reasons=[f"{name} is excluded in the release record but holds bundle parts"])
    reasons = []
    if not reader.is_dir(BUNDLE):
        return Result("corrupt", reasons=[f"{BUNDLE}: missing or not a directory"])
    data = reader.read(LOCK)
    if data is None:
        return Result("corrupt", reasons=[f"{LOCK}: missing or not a regular file"])
    lock, error = parse_lock(data)
    if lock is None:
        return Result("corrupt", reasons=[f"{BUNDLE}/{error}"])
    version, files = lock["version"], lock["files"]

    for rel, digest in sorted(files.items()):
        content = reader.read(BUNDLE / rel)
        if content is None:
            reasons.append(f"{BUNDLE / rel}: listed in LOCK.json but missing or not a regular file")
        elif sha256(content) != digest:
            reasons.append(f"{BUNDLE / rel}: SHA-256 differs from LOCK.json")
    for rel in reader.list_files(BUNDLE):
        if rel != "LOCK.json" and rel not in files:
            reasons.append(f"{BUNDLE / rel}: file is not listed in LOCK.json")

    if block_error:
        reasons.append(f"{AGENTS}: {block_error}")
    elif block is None:
        reasons.append(f"{AGENTS}: fleet pointer block is missing")
    else:
        before, text, after, block_version = block
        if block_version != version:
            reasons.append(f"{AGENTS}: pointer block names v{block_version}, LOCK.json names v{version}")
        elif text != render_block(version):
            reasons.append(f"{AGENTS}: pointer block text differs from the generated block")
        if is_source is None:
            is_source = reader.read(PurePosixPath(RECORD)) is not None and reader.exists("PLAYBOOK.md")
        if check_citations and not is_source:
            for rel in (AGENTS, "CLAUDE.md"):
                current = citations(citation_text(reader, rel))
                previous = citations(citation_text(citation_base, rel)) if citation_base else Counter()
                if current - previous:
                    reasons.append(f"{rel}: cites a Playbook section number; cite the bundle instead")

    if reader.link(CLAUDE_LINK) != CLAUDE_LINK_TARGET and reader.link(CLAUDE_SKILLS) != CLAUDE_SKILLS_TARGET:
        reasons.append(f"{CLAUDE_LINK}: must be a symlink to {CLAUDE_LINK_TARGET}")

    if reasons:
        return Result("corrupt", version, reasons)
    if record is None:
        return Result("current", version)
    releases = releases_by_version(record)
    if version not in releases:
        held = ", ".join(f"v{v}" for v in sorted(releases)) or "none"
        return Result("corrupt", version, [f"{LOCK}: names v{version}; the release record holds {held}"])
    if releases[version].get("files") != files:
        return Result("corrupt", version, [f"{LOCK}: hashes differ from release v{version} in the release record"])
    latest = max(releases) if is_source else latest_approved_version(record)
    return Result("behind" if latest is not None and version < latest else "current",
                  version, latest=latest)


def load_record(source, ref):
    out = subprocess.run(
        ["git", "-C", str(source), "show", f"{ref}:{RECORD}"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    if out.returncode != 0:
        raise ValueError(f"cannot read {RECORD} at {ref} in the source checkout")
    return json.loads(out.stdout)


def default_repo():
    """Find the repo root: the bundle that holds this script, else the nearest marked parent."""
    here = Path(__file__).resolve()
    if here.parent.name == "scripts" and here.parents[1].name == "fleet" and \
            here.parents[2].name == "skills" and here.parents[3].name == ".agents":
        return here.parents[4]
    cwd = Path.cwd()
    for candidate in (cwd, *cwd.parents):
        if (candidate / ".git").exists() or (candidate / str(LOCK)).is_file():
            return candidate
    return cwd


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", type=Path, help="repo root (default: the repo that holds this bundle)")
    parser.add_argument("--source", type=Path, help="fetched fleet-ops checkout for the freshness check")
    parser.add_argument("--source-ref", default="origin/main", help="release record ref (default: origin/main)")
    parser.add_argument("--name", help="repo name for the exclusion list (default: repo directory name)")
    comparison = parser.add_mutually_exclusive_group()
    comparison.add_argument("--base", help="check citations against the merge base with this Git revision")
    comparison.add_argument("--baseline", type=Path, help="check citations against a baseline directory")
    comparison.add_argument("--all-citations", action="store_true", help="audit all citations in the working tree")
    parser.add_argument("--head", help="with --base, check this Git revision (default: HEAD)")
    args = parser.parse_args(argv)
    if args.head is not None and args.base is None:
        parser.error("--head requires --base")
    repo = (args.repo or default_repo()).resolve()
    reader = FsReader(repo)
    baseline = None
    if args.baseline is not None:
        if not args.baseline.is_dir():
            parser.error("--baseline must be a directory")
        baseline = FsReader(args.baseline)
    elif args.base is not None:
        def git(*args):
            return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()

        try:
            head = git("rev-parse", "--verify", "--end-of-options", f"{args.head or 'HEAD'}^{{commit}}")
            base = git("rev-parse", "--verify", "--end-of-options", f"{args.base}^{{commit}}")
            base = git("merge-base", base, head)
        except (OSError, subprocess.CalledProcessError):
            parser.error("cannot resolve the citation comparison in this Git checkout")
        reader = GitTreeReader(repo, head)
        baseline = GitTreeReader(repo, base)
    record = None
    degraded = []
    if args.source:
        try:
            record = load_record(args.source, args.source_ref)
        except ValueError as error:
            degraded.append(f"fleet bundle: DEGRADED: freshness not checked: {error}")
    result = assess(reader, record=record, name=args.name or repo.name,
                    check_citations=args.all_citations or baseline is not None, citation_base=baseline)
    if record is not None and result.state == "current" and result.latest is None:
        degraded.append("fleet bundle: DEGRADED: freshness not checked: the release record holds no approved release")
    for line in result.lines(result.latest is not None) + degraded:
        print(line)
    return 1 if result.state == "corrupt" else 0


if __name__ == "__main__":
    sys.exit(main())

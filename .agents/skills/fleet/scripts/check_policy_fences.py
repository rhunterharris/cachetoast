#!/usr/bin/env python3
"""Check changed policy fences for local, dated Hunter attribution."""

import argparse
import ast
from bisect import bisect_right
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import PurePosixPath
import re
import subprocess
import sys


HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
ITEM = re.compile(r"^ {0,3}(?:[-+*]|\d+[.)])\s+")
QUOTE_PREFIX = re.compile(r"^(?:>[ \t]*)+")
FENCE_QUOTE = re.compile(r"^ {0,3}> ?")
FENCE_ITEM = re.compile(r"^ {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4}(?! )")
MARKER = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
INLINE_CODE = re.compile(r"(`+)(?!`)(.+?)(?<!`)\1(?!`)")
COMMENT_OR_CODE = re.compile(r"<!--|" + INLINE_CODE.pattern)
MODEL = (r"(?:openai-codex/|anthropic/|google/)?(?:gpt-[\w.-]+|claude-[\w.-]+|gemini-[\w.-]+)|"
         r"(?:Opus|Sonnet|Haiku|Fable|Sol|Astra|Gemini)(?:\s+\d+(?:\.\d+)*)?|"
         r"Claude|Codex|OpenAI|Anthropic|Antigravity|DeepSeek|@[\w-]+")
MODEL_TOKEN = re.compile(rf"^(?:{MODEL})\b", re.IGNORECASE)
OWNER_APPROVAL = (r"(?:the\s+)?(?:owner(?:['’]s)?|Hunter['’]s)\s+(?:explicit\s+)?"
                  r"(?:approval|authorization|consent|sign[- ]off)")
FENCE = re.compile(
    r"\b(?:never|do\s+not|don['’]t|must(?:\s+not|n['’]t)|can(?:not|['’]t)|may\s+not|"
    r"should(?:\s+not|n['’]t)|forbid(?:den|s)?|prohibit(?:ed|s)?|banned|"
    r"not\s+(?:allowed|permitted)|no\s+(?:[\w-]+\s+){1,3}may|"
    r"avoid\s+|refrain\s+from|under\s+no\s+circumstances|stop\s+using|"
    r"no\s+(?:new\s+)?(?:deploy(?:s|ments?)?|releases?|uploads?|downloads?|publishing|sending|"
    r"edits?|writes?|access|(?:Laptop\s+)?Offload\s+jobs|intrusive\s+Laptop\s+work)|"
    r"(?:is|are|be|stay|remain|keep)\s+(?:disabled|frozen)|disable\s+|no\s+longer\s+permitted|"
    r"no\s+unapproved|mandatory|owner[- ]only|(?:only\s+(?:the\s+)?(?:owner|Hunter)|"
    r"(?:the\s+)?(?:owner|Hunter)\s+only)|"
    r"(?:until|(?:blocked|held|wait)\s+(?:for|pending))\s+(?:the\s+)?(?:Hunter|owner)|"
    r"(?:without|requires?|needs?|pending|must\s+(?:obtain|secure))\s+(?:the\s+)?(?:explicit\s+)?"
    r"(?:(?:Hunter['’]s|owner)(?:\s+explicit)?\s+(?:approval|authorization|consent|sign[- ]off|decision)|"
    r"explicit\s+owner|approval|authorization|consent|sign[- ]off)|"
    r"(?:Hunter|owner)\s+must\s+approve|"
    rf"{OWNER_APPROVAL}\s+(?:(?:is|was)\s+)?required|(?:blocked|held)\s+on\s+{OWNER_APPROVAL}|"
    r"only\s+(?:after|with|once)\s+(?:the\s+)?(?:Hunter|owner)(?:['’]s)?\s+approv\w*|"
    rf"(?<!-)only\s+(?:use\s+)?(?:{MODEL})|"
    rf"(?:restricted|limited|locked)\s+(?:strictly\s+)?to\s+(?:{MODEL})|"
    rf"must\s+be\s+(?:written|authored|reviewed|edited|run)\s+by\s+(?:{MODEL})|"
    rf"(?:{MODEL})(?:-only|\s+only(?=\s*(?:[.;,|]|$))))\b",
    re.IGNORECASE,
)
DATE = r"\d{4}-\d{2}-\d{2}"
ATTRIBUTION = rf"\bHunter(?:,\s*{DATE}|\s*\({DATE}\))"
QUOTE = r'''(?:"[^"\n]+"|“[^”\n]+”)'''
INLINE_QUOTE = re.compile(
    rf"{QUOTE}\s*(?:\(\s*Hunter,\s*{DATE}\s*\)|[—-]\s*{ATTRIBUTION})|"
    rf"{ATTRIBUTION}\s*[:—-]?\s*{QUOTE}|"
    rf"\bHunter\s+(?:said|wrote|approved|answered|replied)\b[^\n\"“]*{QUOTE}\s*\({DATE}\)",
    re.IGNORECASE,
)
QUOTE_LABEL = re.compile(
    rf"^[\s*_(—-]*{ATTRIBUTION}\)?[\s*_:.)—-]*$", re.IGNORECASE
)
QUOTE_BYLINE = re.compile(rf"^{ATTRIBUTION}\s*[:—]\s*\S", re.IGNORECASE)


@dataclass(frozen=True)
class Line:
    number: int
    text: str
    added: bool


@dataclass(frozen=True)
class CodeFence:
    delimiter: str
    containers: tuple


# `cachetoast init` and `update` write this one skill file. The text is Cachetoast's, not fleet
# policy, and a local edit is overwritten, so a Hunter quote cannot stay next to it.
VENDORED_SKILLS = {".agents/skills/cachetoast-handoff/SKILL.md"}


def is_policy(path):
    parts = PurePosixPath(path).parts
    if not parts or not parts[-1].endswith(".md"):
        return False
    if PurePosixPath(path).as_posix() in VENDORED_SKILLS:
        return False
    if parts[-1] in {"PLAYBOOK.md", "AGENTS.md", "SKILL.md"}:
        return True

    directories = parts[:-1]
    return (
        directories[:1] == ("references",)
        or (directories[:1] == ("skills",) and directories[2:3] == ("references",))
        or (
            directories[:2] in {(".agents", "skills"), (".claude", "skills"), (".codex", "skills")}
            and directories[3:4] == ("references",)
        )
    )


def continued_containers(text, containers):
    """Consume the quote markers and indentation of containers still open."""
    for index, container in enumerate(containers):
        if container is None:
            quote = FENCE_QUOTE.match(text)
            if quote is None:
                return text, containers[:index]
            text = text[quote.end():]
        elif not text.strip():
            text = ""
        elif text.startswith(" " * container):
            text = text[container:]
        else:
            return text, containers[:index]
    return text, containers


def new_containers(text):
    # A quote needs its marker on each code line. A list needs its content indentation.
    opened = []
    while prefix := FENCE_QUOTE.match(text) or FENCE_ITEM.match(text):
        opened.append(None if prefix.re is FENCE_QUOTE else prefix.end())
        text = text[prefix.end():]
    return text, tuple(opened)


def opening_delimiter(text):
    marker = MARKER.match(text)
    if marker is None or (marker[1].startswith("`") and "`" in marker[2]):
        return None
    return marker[1]


def diff_path(header):
    path = header[4:].partition("\t")[0]
    if path.startswith('"'):
        # Git quotes unusual paths using C-style octal escapes for UTF-8 bytes.
        path = ast.literal_eval(path).encode("latin-1").decode("utf-8", "surrogateescape")
    return path[2:] if path.startswith(("a/", "b/")) else path


def diff_chunks(diff):
    """Yield paired old/new chunks with their original line numbers."""
    old_path = new_path = None
    old, new = [], []
    old_left = new_left = old_number = new_number = 0
    for raw in diff.split("\n"):
        raw = raw.removesuffix("\r")
        if old_left or new_left:
            if raw == r"\ No newline at end of file":
                continue
            prefix = raw[:1]
            if prefix not in {" ", "+", "-"}:
                raise ValueError("truncated unified diff hunk")
            if prefix != "+":
                old.append(Line(old_number, raw[1:], False))
                old_left -= 1
                old_number += 1
            if prefix != "-":
                new.append(Line(new_number, raw[1:], prefix == "+"))
                new_left -= 1
                new_number += 1
            if old_left < 0 or new_left < 0:
                raise ValueError("invalid unified diff hunk counts")
        elif raw.startswith(("diff --git ", "--- ")):
            if old or new:
                yield old_path, new_path, old, new
                old, new = [], []
            old_path = diff_path(raw) if raw.startswith("--- ") else None
            new_path = None
        elif raw.startswith("+++ "):
            new_path = diff_path(raw)
        elif raw.startswith("@@"):
            match = HUNK.match(raw)
            if match is None or new_path is None:
                raise ValueError("expected a two-way unified diff hunk with a target path")
            old_start, old_count, new_start, new_count = match.groups()
            if (old or new) and (int(old_start) != old_number or int(new_start) != new_number):
                yield old_path, new_path, old, new
                old, new = [], []
            old_left = int(old_count) if old_count is not None else 1
            new_left = int(new_count) if new_count is not None else 1
            old_number, new_number = int(old_start), int(new_start)
    if old_left or new_left:
        raise ValueError("truncated unified diff hunk")
    if old or new:
        yield old_path, new_path, old, new


def paragraphs(path, lines):
    """Yield prose paragraphs and quote blocks, with breaks for code and headings."""
    paragraph = []
    fence = None
    in_comment = False
    containers = ()
    for line in lines:
        text = line.text.expandtabs(4)
        if fence is not None:
            content, continued = continued_containers(text, fence.containers)
            if continued == fence.containers:
                closing = MARKER.match(content)
                if closing and closing[1].startswith(fence.delimiter) and not closing[2].strip():
                    fence = None
                continue
            # The enclosing quote or item ended. Reprocess this line as prose.
            fence = None
        starts_item = False
        if not in_comment:
            content, continued = continued_containers(text, containers)
            content, opened = new_containers(content)
            containers = continued + opened
            starts_item = any(container is not None for container in opened)
            delimiter = opening_delimiter(content)
            if delimiter is not None:
                fence = CodeFence(delimiter, containers)
                if paragraph:
                    yield paragraph
                    paragraph = []
                yield []
                continue
            if not paragraph and content.startswith("    "):
                yield []
                continue

        visible = ""
        while text:
            if in_comment:
                _, end, text = text.partition("-->")
                in_comment = not end
            else:
                inline = COMMENT_OR_CODE.search(text)
                if inline is None:
                    visible += text
                    break
                in_comment = inline[0] == "<!--"
                visible += text[:inline.start() if in_comment else inline.end()]
                text = text[inline.end():]
        stripped = visible.lstrip()

        heading = bool(re.match(r"^#{1,6}(?:\s|$)", stripped))
        structural = heading or stripped.startswith("|")
        quote_change = paragraph and (
            stripped.startswith(">") != paragraph[-1].text.lstrip().startswith(">")
        )
        if paragraph and (not stripped or structural or starts_item or quote_change):
            yield paragraph
            paragraph = []
        if stripped:
            paragraph.append(Line(line.number, visible, line.added))
        if structural:
            yield paragraph
            paragraph = []
            if heading:
                yield []
    if paragraph:
        yield paragraph
    if (fence is not None and not fence.containers) or in_comment:
        raise ValueError(f"{path}:{lines[-1].number}: unclosed code fence or comment")


def owner_quotes(groups):
    """Find quotes with inline attribution or an adjacent dated blockquote label."""
    quote_indexes = set()
    attached = set()
    for i, group in enumerate(groups):
        text = " ".join(line.text.strip() for line in group)
        if INLINE_QUOTE.search(text):
            quote_indexes.add(i)
        if INLINE_QUOTE.fullmatch(ITEM.sub("", text)):
            attached.add(i)
        if not group or not group[0].text.lstrip().startswith(">"):
            continue
        words = [QUOTE_PREFIX.sub("", line.text.lstrip()).strip() for line in group]
        if not any(word and not QUOTE_LABEL.fullmatch(word) for word in words):
            continue
        if any(QUOTE_LABEL.fullmatch(word) or QUOTE_BYLINE.match(word) for word in words):
            quote_indexes.add(i)
        if i in quote_indexes:
            attached.add(i)
        for neighbor in (i - 1, i + 1):
            if 0 <= neighbor < len(groups):
                label = groups[neighbor]
                if len(label) == 1 and QUOTE_LABEL.fullmatch(label[0].text.strip()):
                    quote_indexes.update((i, neighbor))
                    attached.update((i, neighbor))
    return quote_indexes, attached


@dataclass(frozen=True)
class Statement:
    text: str
    attributed: bool
    phrase: str = ""
    line: Line | None = None


# Keep quoted text and inline code together, and retain dotted versions and links.
SENTENCE_END = re.compile(rf"{QUOTE}|{INLINE_CODE.pattern}|[.!?](?=\s|$)")
RULE_WORD = re.compile(r"[\w-]+")
COMMON_WORDS = frozenset("a an the on to for with by of in at and or".split())


def statements(path, lines):
    if not lines:
        return
    if lines[0].number > 1 and any(
        (code := line.text.expandtabs(4)).startswith("    ") or opening_delimiter(new_containers(code)[0])
        for line in lines
    ):
        raise ValueError(f"{path}:{lines[0].number}: unclear code or list context in partial diff; include full context")
    groups = list(paragraphs(path, lines))
    quotes, attached = owner_quotes(groups)
    for i, group in enumerate(groups):
        source = " ".join(line.text for line in group)
        starts = [0]
        for line in group:
            starts.append(starts[-1] + len(line.text) + 1)
        attributed = i in quotes or i - 1 in attached or i + 1 in attached
        start = 0
        ends = [match.end() for match in SENTENCE_END.finditer(source) if match[0] in ".!?"]
        for end in [*ends, len(source)]:
            segment = source[start:end]
            text = ITEM.sub("", segment.strip())
            if text:
                # Keep code in the statement identity even when it is excluded from matching.
                prose = INLINE_CODE.sub(
                    lambda m: m[2] if MODEL_TOKEN.match(m[2]) else " ",
                    segment,
                ).replace("**", "").replace("__", "")
                match = None if i in quotes and i in attached else FENCE.search(prose)
                first = bisect_right(starts, start + len(segment) - len(segment.lstrip())) - 1
                last = bisect_right(starts, end - 1) - 1
                affected = group[first:last + 1]
                line = next((line for line in affected if line.added), affected[0])
                yield Statement(" ".join(text.split()), attributed,
                                " ".join(match[0].split()) if match else "", line)
            start = end


def rule_words(statement):
    """Use the rule body to match a replacement, excluding the cue and owner quote."""
    body = FENCE.sub(" ", INLINE_QUOTE.sub(" ", statement.text), count=1)
    return [word for word in RULE_WORD.findall(body.casefold()) if word not in COMMON_WORDS]


def removed_rules(previous, replacements):
    """Pair similar rules one to one within the changed region."""
    old_words = [rule_words(rule) for rule in previous]
    new_words = [rule_words(rule) for rule in replacements]
    pairs = []
    for old_index, before in enumerate(old_words):
        for new_index, after in enumerate(new_words):
            if before and after:
                similarity = SequenceMatcher(None, before, after, autojunk=False).ratio()
                if similarity >= 0.5:
                    pairs.append((-similarity, old_index, new_index))
    matched_old = set()
    matched_new = set()
    # Prefer the closest match so a broad rewrite cannot consume multiple old rules.
    for _, old_index, new_index in sorted(pairs):
        if old_index not in matched_old and new_index not in matched_new:
            matched_old.add(old_index)
            matched_new.add(new_index)
    return (rule for index, rule in enumerate(previous) if index not in matched_old)


def find_fences(diff):
    for old_path, new_path, old_lines, new_lines in diff_chunks(diff):
        old_path = old_path or new_path
        if not is_policy(old_path) and not is_policy(new_path):
            continue
        old = list(statements(old_path, old_lines)) if is_policy(old_path) else []
        new = list(statements(new_path, new_lines)) if is_policy(new_path) else []
        matcher = SequenceMatcher(None, [s.text for s in old], [s.text for s in new], autojunk=False)
        reported = set()
        for tag, i, j, k, l in matcher.get_opcodes():
            if tag == "equal":
                findings = ((new_path, after.line, after.phrase)
                            for before, after in zip(old[i:j], new[k:l])
                            if after.phrase and before.attributed and not after.attributed)
            else:
                previous = [s for s in old[i:j] if s.phrase]
                replacements = [s for s in new[k:l] if s.phrase]
                findings = [(new_path, s.line, s.phrase) for s in replacements if not s.attributed]
                findings.extend((old_path, s.line, f"removed: {s.phrase}")
                                for s in removed_rules(previous, replacements))
            for path, line, phrase in findings:
                key = path, line.number, phrase.startswith("removed: ")
                if key not in reported:
                    reported.add(key)
                    yield path, line, phrase


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=".", help="Git repository (default: current directory)")
    parser.add_argument("--base", default="origin/main",
                        help="Git revision used to find the merge base (default: origin/main)")
    parser.add_argument("--head", default="HEAD", help="head Git revision (default: HEAD)")
    parser.add_argument("--files", nargs="+", help="limit the Git diff to these literal repository paths")
    parser.add_argument("--stdin", "-", action="store_true",
                        help="read a unified diff from stdin (include full context if available)")
    args = parser.parse_args(argv)
    try:
        if args.stdin:
            diff = sys.stdin.read()
        else:
            diff = subprocess.run(
                ["git", "-C", args.repo, "--literal-pathspecs", "-c", "color.ui=false", "diff",
                 "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
                 "--unified=2147483647", "--merge-base", "--end-of-options", args.base, args.head, "--",
                 *(args.files or [])],
                check=True, stdout=subprocess.PIPE, encoding="utf-8", errors="surrogateescape",
            ).stdout
        findings = list(find_fences(diff))
    except (OSError, subprocess.CalledProcessError, SyntaxError, ValueError) as error:
        print(f"check_policy_fences: {error}", file=sys.stderr)
        return 2
    for path, line, phrase in findings:
        if phrase.startswith("removed: "):
            print(f"{path}:{line.number} (base): removed policy fence ({phrase[9:]}). "
                  "Review the removal against Hunter's dated instruction.", file=sys.stderr)
        else:
            print(f"{path}:{line.number}: unattributed policy fence ({phrase}). "
                  "Quote Hunter's exact words and date alongside the rule.", file=sys.stderr)
    return int(bool(findings))


if __name__ == "__main__":
    sys.exit(main())

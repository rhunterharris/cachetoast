#!/usr/bin/env python3
"""Record model and effort from a dispatch's launch inputs."""

import argparse
import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path


DEFAULT_CONFIG = Path("~/.omp/agent/config.yml")
EFFORTS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
AGY_EFFORTS = ("low", "medium", "high", "xhigh")
NATIVE_PROVIDERS = {
    "claude": ("anthropic",),
    "codex": ("openai-codex",),
    "antigravity": ("google", "anthropic"),
}
PROVIDER_MODELS = {
    "anthropic": r"claude-(?:haiku|sonnet|opus|fable)-\d[\w.-]*",
    "openai-codex": r"gpt-\d[\w.-]*",
    "google": r"gemini-\d[\w.-]*",
    "deepseek": r"deepseek-[a-z0-9][\w.-]*",
}
IDENTIFIER = r"[a-z0-9][a-z0-9._-]*"
ROLE_NAME = r"[a-zA-Z0-9][a-zA-Z0-9._-]*"
ROLE_HEADER = re.compile(r"(?:modelRoles|'modelRoles'|\"modelRoles\"):(.*)")
ROLE_ENTRY = re.compile(rf"(?P<quote>['\"]?)(?P<name>{ROLE_NAME})(?P=quote):(?:[ \t]+(?P<value>.*))?")
MODEL_PIN = re.compile(rf"({IDENTIFIER})/({IDENTIFIER})(?::([a-z]+))?", re.ASCII)


class CustodyError(ValueError):
    """The inputs do not establish an exact launch record."""


class ConfigMissing(CustodyError):
    """The OMP config file does not exist (the read did not fail for another cause)."""


@dataclass(frozen=True)
class LaunchCustody:
    agent: str
    provider: str
    model: str
    effort: str
    source: str
    role: str | None = None

    def markdown(self) -> str:
        source = f"OMP `@{self.role}` pin" if self.role else "explicit launch arguments"
        if self.source == "modelRoles+explicit":
            source += ", explicit effort"
        return (
            f"- **Launch custody** — agent `{self.agent}`, model "
            f"`{self.provider}/{self.model}`, effort `{self.effort}` ({source})."
        )


def strip_comment(line: str) -> str:
    return re.split(r"(?:^|[ \t]+)#", line, maxsplit=1)[0].rstrip()


def read_role(config: Path, role: str) -> str:
    """Read one scalar from OMP's top-level block mapping of role names to pins."""
    in_roles = False
    indent = None
    pin = None
    try:
        with config.expanduser().open(encoding="utf-8", errors="surrogateescape") as stream:
            for raw_line in stream:
                if not in_roles:
                    header = ROLE_HEADER.fullmatch(raw_line.rstrip("\r\n"))
                    if header:
                        if strip_comment(header[1]):
                            raise CustodyError("modelRoles must be a block mapping")
                        in_roles = True
                    continue

                line = strip_comment(raw_line)
                if not line:
                    continue
                entry = line.lstrip(" ")
                depth = len(line) - len(entry)
                if depth == 0 and not entry.startswith("\t"):
                    break
                if indent is None:
                    indent = depth
                if depth > indent:
                    continue
                match = ROLE_ENTRY.fullmatch(entry)
                if depth != indent or not match:
                    raise CustodyError("modelRoles must contain named entries")
                if match["name"] != role:
                    continue
                if pin is not None:
                    raise CustodyError("requested model role is defined more than once")
                pin = match["value"] or ""
    except FileNotFoundError:
        raise ConfigMissing("OMP modelRoles config is unavailable") from None
    except (OSError, RuntimeError):
        raise CustodyError("OMP modelRoles config is unavailable") from None

    if pin is None:
        raise CustodyError("requested model role is not configured")
    if len(pin) >= 2 and pin[0] in "\"'" and pin[-1] == pin[0]:
        pin = pin[1:-1]
    return pin


def resolve_launch(
    agent: str, model: str, effort: str | None = None, *, config: Path = DEFAULT_CONFIG
) -> LaunchCustody:
    """Resolve an exact native model ID, an OMP ID, or an OMP role with a pin.

    An explicit ID is a launch input already checked by the dispatcher against
    the harness catalog. This function does not query accounts or model catalogs.
    """
    harness = "antigravity" if agent == "agy" else agent
    if harness not in NATIVE_PROVIDERS and harness != "omp":
        raise CustodyError("agent is not configured for launch custody")

    if model.startswith("@"):
        role = model[1:]
        if harness != "omp" or not re.fullmatch(ROLE_NAME, role):
            raise CustodyError("model role selectors require the omp agent and a role name")
        pin = exact_pin(read_role(config, role))
        if not pin:
            raise CustodyError("requested model role does not pin one exact provider/model")
        provider, model_id, pinned_effort = pin.groups()
        if pinned_effort and effort is not None and effort != pinned_effort:
            raise CustodyError("launch effort conflicts with the model role pin")
        source = "modelRoles" if pinned_effort else "modelRoles+explicit"
        return LaunchCustody(agent, provider, model_id, exact_effort(pinned_effort or effort), source, role)

    if harness == "omp":
        pin = exact_pin(model)
        if not pin or pin[3] is not None:
            raise CustodyError("explicit OMP launches require provider/model and a separate --effort")
        provider, model_id = pin.group(1, 2)
    else:
        prefix, separator, model_id = model.rpartition("/")
        if harness == "antigravity":
            model_id, effort = antigravity_settings(model_id, effort)
        provider = next(
            (candidate for candidate in NATIVE_PROVIDERS[harness]
             if (not separator or prefix == candidate) and matches_model(candidate, model_id)),
            None,
        )
        if provider is None:
            raise CustodyError("model is not an exact ID for the selected agent")

    return LaunchCustody(agent, provider, model_id, exact_effort(effort), "explicit")


def antigravity_settings(model_id: str, effort: str | None) -> tuple[str, str]:
    base, _, suffix = model_id.rpartition("-")
    if suffix in EFFORTS:
        if effort is not None and effort != suffix:
            raise CustodyError("launch effort conflicts with the Antigravity model ID")
        model_id, effort = base, suffix
    if effort not in AGY_EFFORTS:
        raise CustodyError("Antigravity requires a standalone model with an exact effort")
    return model_id, effort


def matches_model(provider: str, model_id: str) -> bool:
    pattern = PROVIDER_MODELS.get(provider)
    return pattern is not None and re.fullmatch(pattern, model_id, re.ASCII) is not None


def exact_pin(selector: str) -> re.Match[str] | None:
    pin = MODEL_PIN.fullmatch(selector)
    return pin if pin and matches_model(pin[1], pin[2]) else None


def exact_effort(effort: str | None) -> str:
    if effort not in EFFORTS:
        raise CustodyError("exact effort is not configured (use off, minimal, low, medium, high, xhigh, or max)")
    return effort


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--agent", required=True, help="claude, codex, antigravity, or omp")
    parser.add_argument("--model", required=True, help="Exact model ID or OMP @role")
    parser.add_argument("--effort", help="Exact launch effort. May come from an OMP pin or Antigravity ID.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="OMP config used for @roles")
    parser.add_argument("--format", choices=("both", "json", "markdown"), default="both")
    args = parser.parse_args(argv)
    try:
        record = resolve_launch(args.agent, args.model, args.effort, config=args.config)
    except CustodyError as exc:
        parser.exit(2, f"dispatch custody: {exc}\n")
    if args.format in {"both", "json"}:
        print(json.dumps(asdict(record)))
    if args.format in {"both", "markdown"}:
        print(record.markdown())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

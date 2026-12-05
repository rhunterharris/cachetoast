#!/usr/bin/env python3
"""Print exact launch arguments from the fleet bundle's routing data.

Explicit path: --task <type> prints the agent, model, effort, and custody record.
Alias path: --role <alias> compares the launch account's OMP pin with the bundle.
A missing or different pin prints a DEGRADED line and exits 3: launch by the
explicit path instead.
"""

import sys

sys.dont_write_bytecode = True

import argparse  # noqa: E402
import json  # noqa: E402
from dataclasses import asdict  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dispatch_custody  # noqa: E402

MISMATCH = 3


class RoutingError(ValueError):
    """The routing data does not support this launch."""


def default_routing():
    here = Path(__file__).resolve().parent
    sibling = here.parent / "routing.json"
    if sibling.is_file() and here.name == "scripts":
        return sibling
    cwd = Path.cwd()
    for candidate in (cwd, *cwd.parents):
        path = candidate / ".agents/skills/fleet/routing.json"
        if path.is_file():
            return path
    return sibling


def load_routing(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise RoutingError(f"routing data is unavailable: {error}") from None


def plan_task(routing, task, provider=None, effort=None):
    """Return the launch plan and custody record for one task route."""
    tasks = routing["tasks"]
    if task not in tasks:
        raise RoutingError(f"task {task!r} is not in bundle v{routing['version']} (tasks: {', '.join(tasks)})")
    routes = tasks[task]["routes"]
    if provider:
        routes = [route for route in routes if route["provider"] == provider]
        if not routes:
            raise RoutingError(f"task {task!r} has no {provider} route")
    route = routes[0]
    efforts = routing["efforts"]
    effort = effort or route["start"]
    if effort not in efforts or not (
        efforts.index(route["start"]) <= efforts.index(effort) <= efforts.index(route["ceiling"])
    ):
        raise RoutingError(
            f"effort {effort!r} is outside the bundle bounds {route['start']} to {route['ceiling']} "
            f"for {task} on {route['model']}"
        )
    agent = routing["providers"][route["provider"]]["agent"]
    custody = dispatch_custody.resolve_launch(agent, route["model"], effort)
    if agent == "antigravity":
        launch = ["--agent", agent, "--model", f"{route['model']}-{effort}"]
    else:
        launch = ["--agent", agent, "--model", route["model"], "--effort", effort]
    return {
        "task": task,
        "provider": route["provider"],
        "agent": agent,
        "model": route["model"],
        "effort": effort,
        "start": route["start"],
        "ceiling": route["ceiling"],
        "bundle_version": routing["version"],
        "launch_args": launch,
        "custody": asdict(custody),
    }, custody


def check_role(routing, role, config):
    """Return (plan, custody) when the account pin equals the bundle pin. Raise otherwise."""
    roles = routing["roles"]
    if role not in roles:
        raise RoutingError(f"@{role} is not in bundle v{routing['version']}")
    expected = roles[role]["pin"]
    try:
        custody = dispatch_custody.resolve_launch("omp", f"@{role}", config=config)
        actual = f"{custody.provider}/{custody.model}:{custody.effort}"
    except dispatch_custody.CustodyError as error:
        custody, actual = None, f"not configured ({error})"
    if actual != expected:
        raise PinMismatch(
            f"fleet routing: DEGRADED: @{role} resolves to {actual} on this account, "
            f"bundle v{routing['version']} names {expected}"
        )
    return {
        "role": role,
        "pin": expected,
        "bundle_version": routing["version"],
        "launch_args": ["--agent", "omp", "--model", f"@{role}"],
        "custody": asdict(custody),
    }, custody


class PinMismatch(RoutingError):
    """The launch account pin differs from the bundle."""


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--task", help="task type from routing.json (explicit path)")
    mode.add_argument("--role", help="OMP role alias without @ (alias path)")
    parser.add_argument("--provider", choices=("anthropic", "openai", "google"), help="choose a provider route")
    parser.add_argument("--effort", help="effort inside the route bounds (default: the route start)")
    parser.add_argument("--config", type=Path, default=dispatch_custody.DEFAULT_CONFIG,
                        help="OMP config for --role (default: the launch account config)")
    parser.add_argument("--routing", type=Path, help="routing.json (default: this bundle)")
    parser.add_argument("--format", choices=("both", "json", "markdown"), default="both")
    args = parser.parse_args(argv)
    try:
        routing = load_routing(args.routing or default_routing())
        if args.task:
            plan, custody = plan_task(routing, args.task, args.provider, args.effort)
        else:
            if args.provider or args.effort:
                parser.error("--provider and --effort apply to --task only")
            plan, custody = check_role(routing, args.role.lstrip("@"), args.config)
    except PinMismatch as error:
        print(str(error))
        return MISMATCH
    except (RoutingError, dispatch_custody.CustodyError) as error:
        print(f"fleet launch: {error}", file=sys.stderr)
        return 2
    if args.format in {"both", "json"}:
        print(json.dumps(plan))
    if args.format in {"both", "markdown"}:
        print(custody.markdown())
        print("launch: " + " ".join(plan["launch_args"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())

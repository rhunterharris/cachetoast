#!/usr/bin/env python3
"""Print exact launch arguments from the fleet bundle's routing data.

Explicit path: --task <type> prints the agent, model, effort, and custody record.
Each launch line names its launcher: `launch:` is for `orca orchestration worker-start`
(and `orca agent launch`); `launch (offload sessions start):` is for an Offload session,
which starts OMP. Pass a line only to its launcher. The custody record keeps
`provider/model`; that is the record, not a `--model` value for a native agent.
Alias path: --role <alias> compares the launch account's OMP pin with the bundle.
A missing or different pin prints a DEGRADED line and exits 3: launch by the
explicit path instead.
An account that starts no reviewer (no OMP config file, no OMP install, and no
Orca session: an Offload compute job, or a compute-only Mac) gets a plain line
that says the alias is not checked there, and also exits 3: the pin is not
verified, so check it in the launch session.
"""

import sys

sys.dont_write_bytecode = True

import argparse  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import shutil  # noqa: E402
from dataclasses import asdict  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dispatch_custody  # noqa: E402

MISMATCH = 3  # the pin is not verified: do not launch through the alias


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
    provider = routing["providers"][route["provider"]]
    agent = tasks[task].get("agent", provider["agent"])
    model = route["model"]
    if agent == "omp":
        # An OMP task launches every route through OMP, never the provider's native agent.
        if "omp" not in provider:
            raise RoutingError(f"provider {route['provider']!r} has no OMP provider ID")
        model = f"{provider['omp']}/{model}"
    custody = dispatch_custody.resolve_launch(agent, model, effort)
    if agent == "antigravity":
        launch = ["--agent", agent, "--model", f"{model}-{effort}"]
    else:
        launch = ["--agent", agent, "--model", model, "--effort", effort]
    plan = {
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
        "launcher": ORCA_LAUNCHER,
    }
    if "omp" in provider:
        plan["offload_args"] = offload_args(f"{provider['omp']}/{route['model']}", effort)
    return plan, custody


ORCA_LAUNCHER = "orca orchestration worker-start"
OFFLOAD_LAUNCHER = "offload sessions start"


def offload_args(selector, effort=None):
    """Return the `offload sessions start` arguments for one OMP model selector.

    An Offload session starts OMP and gives it each `--arg` value. OMP has no
    `--agent` and no `--effort` flag (it exits 2); its level flag is `--thinking`.
    A role alias holds its level in the pin, so it gets no level argument.
    """
    return ["--model", selector] + ([f"--arg=--thinking={effort}"] if effort else [])


OMP_HOME = Path("~/.omp")
ORCA_SESSION_VARS = ("ORCA_AGENT_SESSION_ID", "ORCA_TERMINAL_HANDLE")
OFFLOAD_JOB_VAR = "OFFLOAD_UNIT_TAG"


def launch_signs(env=None, omp_home=OMP_HOME):
    """Return the signs that this account can start an OMP reviewer. No sign: a compute-only account.

    An Offload worker account can run a job without OMP or an Orca session.
    A launch account can start a reviewer.
    """
    env = os.environ if env is None else env
    signs = [f"{name} is set" for name in ORCA_SESSION_VARS if env.get(name)]
    if Path(omp_home).expanduser().exists():
        signs.append(f"{omp_home} exists")
    if shutil.which("omp", path=env.get("PATH")):
        signs.append("the omp command is on PATH")
    return signs


def check_role(routing, role, config, env=None):
    """Return (plan, custody) when the account pin equals the bundle pin. Raise otherwise."""
    roles = routing["roles"]
    if role not in roles:
        raise RoutingError(f"@{role} is not in bundle v{routing['version']}")
    expected = roles[role]["pin"]
    hint = ""
    try:
        custody = dispatch_custody.resolve_launch("omp", f"@{role}", config=config)
        actual = f"{custody.provider}/{custody.model}:{custody.effort}"
    except dispatch_custody.CustodyError as error:
        custody, actual = None, f"not configured ({error})"
        if isinstance(error, dispatch_custody.ConfigMissing):
            env = os.environ if env is None else env
            if not launch_signs(env):
                # An `offload exec` job or a compute-only host: no reviewer
                # starts here, so an absent pin is not a failure. The pin stays unverified.
                where = "this Offload job" if env.get(OFFLOAD_JOB_VAR) else "this account"
                raise NotLaunchAccount(
                    f"fleet routing: @{role} is not checked in {where}: it has no OMP config file, no OMP "
                    "install, and no Orca session, so it starts no reviewer. The pin is not verified: run "
                    "this check in the launch session"
                )
            # A launch account with no config file: a real failure.
            hint = (". The OMP config file does not exist on this account, so the alias cannot be "
                    "resolved here")
    if actual != expected:
        raise PinMismatch(
            f"fleet routing: DEGRADED: @{role} resolves to {actual} on this account, "
            f"bundle v{routing['version']} names {expected}{hint}"
        )
    return {
        "role": role,
        "pin": expected,
        "bundle_version": routing["version"],
        "launch_args": ["--agent", "omp", "--model", f"@{role}"],
        "custody": asdict(custody),
        "launcher": ORCA_LAUNCHER,
        "offload_args": offload_args(f"@{role}"),
    }, custody


class PinMismatch(RoutingError):
    """The launch account pin differs from the bundle."""


class NotLaunchAccount(RoutingError):
    """This account starts no reviewer, so the alias is not checked here. The pin is not verified."""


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
    except (PinMismatch, NotLaunchAccount) as error:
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
        if "offload_args" in plan:
            print(f"launch ({OFFLOAD_LAUNCHER}): " + " ".join(plan["offload_args"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())

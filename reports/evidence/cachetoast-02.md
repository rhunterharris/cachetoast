# Cachetoast installed runtime inventory

**Why this matters** — A worktree can have the dedupe fix in its source checkout while its installed Cachetoast runtime still emits repeat alerts. The inventory records which installed copies carry the fix.

Snapshot taken on December 11, 2026 UTC. Fleet Ops scoped the work in `reports/evidence/2026-12-11-three-week-roadmap/cachetoast.md`, item `cachetoast-02`. The previous source sync and vendor preservation are recorded in Fleet Ops `archive/2026-12-10.md`, under “Cachetoast Gen 5 Overnight Batch Complete.”

The primary Cachetoast checkout, A-159, was at source revision `8318b83` with tracked edits. Its installed runtime exactly matched the pre-fix bytes shared by `7e9eb88` and `64b9ba1`. The snapshot confirms the source and runtime mismatch described in the prior preservation receipt.

Probed **184 worktrees**. **0** installed runtimes carry the landed fix. **154** carry pre-fix code and **0** have unknown dedupe status. A runtime directory was absent in **30**.

- Mac A — 166 probed targets, 163 registered and 71 with a live indicator. Probe returned a completion record.
- Mac B — 18 probed targets, 18 registered and 1 with a live indicator. Probe returned a completion record.
- Mac C — 0 probed targets, 0 registered and 0 with a live indicator. Probe returned a completion record.

## Coverage and recovery

- Mac A and Mac B returned worktree registries without truncation. The probes recorded five discovery exclusions for paths outside the supported home scope or the accepted path format. The same path could appear during rediscovery. Where a target had no readable Git HEAD at its root, the source ref is marked unknown.
- The first probe used an unsupported Orca CLI flag. The corrected Mac A job reached its 100-second execution deadline after 80 target records. A continuation skipped those paths, measured the primary checkout first and completed the remaining observations. Both sets contribute measurements at their original timestamps.
- Mac C verified Offload placement. Its Orca registry was unavailable and the standard workspace root was missing, so its worktree coverage is unknown. The jobs used Offload with local fallback disabled. Scope excludes worktrees outside the discovery sources.
- R01 and R02 contain the confirmed pre-fix module pair but have no complete source match among the 42 reference revisions.

## How to read the results

The source ref identifies the target checkout at probe time. A matching Cachetoast revision identifies source bytes that reproduce the installed runtime fingerprints. Multiple revisions can ship the same runtime. Such matches establish byte equivalence and leave the exact installation origin unknown.

The comparison covered all 42 commits reachable from Cachetoast's `origin/main` at `8318b83f0936fc6dd28dcebb66fa8690330fd68e`. Each reference used SHA-256 on the source files copied by `lib/install.mjs`, including `LICENSE` and the installer-shipped modules directly under `bin/` and `lib/`. The exact match check compares the file set and each file digest.

Commit `8318b83` added the confirmed-hold receipt lookup in `lib/runtime.mjs` and prompt identity extraction in `lib/orca-signal.mjs`. Their two installed file digests establish whether both parts match the landed implementation, even when another module differs. An exact match to an older runtime or a known older pair establishes pre-fix status. All other cases leave dedupe status unknown. The inventory measures on-disk code and gives no observation of hook approval, effective client configuration, in-process modules or actual alert delivery.

## Targets

A `*-HEAD` label identifies one observed source ref in the private receipt. Runtime profile IDs link the target to the SHA-256 fingerprints below.

| Target | Source ref | Activity | Runtime profile | Dedupe |
|---|---|---|---|---|
| A-001 | Unknown | Registered | — | Absent |
| A-002 | `A-002-HEAD` | Live | — | Absent |
| A-003 | `A-003-HEAD` | Registered | — | Absent |
| A-004 | `A-004-HEAD` | Registered | — | Absent |
| A-005 | `A-005-HEAD` | Registered | — | Absent |
| A-006 | `A-006-HEAD` | Registered | — | Absent |
| A-007 | `A-007-HEAD` | Registered | — | Absent |
| A-008 | `A-008-HEAD` | Registered | — | Absent |
| A-009 | `A-009-HEAD` | Registered | — | Absent |
| A-010 | `A-010-HEAD` | Registered | — | Absent |
| A-011 | `A-011-HEAD` | Live | R01 | Pre-fix |
| A-012 | `A-012-HEAD` | Registered | R02 | Pre-fix |
| A-013 | `A-013-HEAD` | Registered | R01 | Pre-fix |
| A-014 | `A-014-HEAD` | Live | R01 | Pre-fix |
| A-015 | `A-015-HEAD` | Live | R01 | Pre-fix |
| A-016 | `A-016-HEAD` | Live | R01 | Pre-fix |
| A-017 | `A-017-HEAD` | Live | R01 | Pre-fix |
| A-018 | `A-018-HEAD` | Live | R02 | Pre-fix |
| A-019 | `A-019-HEAD` | Live | R01 | Pre-fix |
| A-020 | `A-020-HEAD` | Registered | R01 | Pre-fix |
| A-021 | `A-021-HEAD` | Live | R01 | Pre-fix |
| A-022 | `A-022-HEAD` | Registered | R01 | Pre-fix |
| A-023 | `A-023-HEAD` | Registered | R01 | Pre-fix |
| A-024 | `A-024-HEAD` | Live | R01 | Pre-fix |
| A-025 | `A-025-HEAD` | Registered | R01 | Pre-fix |
| A-026 | `A-026-HEAD` | Live | R01 | Pre-fix |
| A-027 | `A-027-HEAD` | Live | R01 | Pre-fix |
| A-028 | `A-028-HEAD` | Live | R01 | Pre-fix |
| A-029 | `A-029-HEAD` | Registered | R01 | Pre-fix |
| A-030 | `A-030-HEAD` | Live | R01 | Pre-fix |
| A-031 | `A-031-HEAD` | Live | R01 | Pre-fix |
| A-032 | `A-032-HEAD` | Live | R01 | Pre-fix |
| A-033 | `A-033-HEAD` | Live | R01 | Pre-fix |
| A-034 | `A-034-HEAD` | Live | R01 | Pre-fix |
| A-035 | `A-035-HEAD` | Live | R01 | Pre-fix |
| A-036 | `A-036-HEAD` | Live | R01 | Pre-fix |
| A-037 | `A-037-HEAD` | Live | R01 | Pre-fix |
| A-038 | `A-038-HEAD` | Live | R01 | Pre-fix |
| A-039 | `A-039-HEAD` | Live | R01 | Pre-fix |
| A-040 | `A-040-HEAD` | Live | R01 | Pre-fix |
| A-041 | `A-041-HEAD` | Unknown | R01 | Pre-fix |
| A-042 | `A-042-HEAD` | Unknown | R01 | Pre-fix |
| A-043 | `A-043-HEAD` | Registered | R01 | Pre-fix |
| A-044 | `A-044-HEAD` | Live | R01 | Pre-fix |
| A-045 | `A-045-HEAD` | Registered | R01 | Pre-fix |
| A-046 | `A-046-HEAD` | Live | R01 | Pre-fix |
| A-047 | `A-047-HEAD` | Registered | R01 | Pre-fix |
| A-048 | `A-048-HEAD` | Live | R01 | Pre-fix |
| A-049 | `A-049-HEAD` | Live | R01 | Pre-fix |
| A-050 | `A-050-HEAD` | Registered | R01 | Pre-fix |
| A-051 | `A-051-HEAD` | Registered | R01 | Pre-fix |
| A-052 | `A-052-HEAD` | Registered | R01 | Pre-fix |
| A-053 | `A-053-HEAD` | Registered | R01 | Pre-fix |
| A-054 | `A-054-HEAD` | Live | R01 | Pre-fix |
| A-055 | `A-055-HEAD` | Live | R01 | Pre-fix |
| A-056 | `A-056-HEAD` | Live | R01 | Pre-fix |
| A-057 | `A-057-HEAD` | Registered | R01 | Pre-fix |
| A-058 | `A-058-HEAD` | Live | R01 | Pre-fix |
| A-059 | `A-059-HEAD` | Live | R01 | Pre-fix |
| A-060 | `A-060-HEAD` | Live | R01 | Pre-fix |
| A-061 | `A-061-HEAD` | Live | R01 | Pre-fix |
| A-062 | `A-062-HEAD` | Live | R01 | Pre-fix |
| A-063 | `A-063-HEAD` | Live | R01 | Pre-fix |
| A-064 | `A-064-HEAD` | Live | R01 | Pre-fix |
| A-065 | `A-065-HEAD` | Live | R01 | Pre-fix |
| A-066 | `A-066-HEAD` | Live | R01 | Pre-fix |
| A-067 | `A-067-HEAD` | Live | R01 | Pre-fix |
| A-068 | `A-068-HEAD` | Live | R01 | Pre-fix |
| A-069 | `A-069-HEAD` | Live | R01 | Pre-fix |
| A-070 | `A-070-HEAD` | Live | R01 | Pre-fix |
| A-071 | `A-071-HEAD` | Live | R01 | Pre-fix |
| A-072 | `A-072-HEAD` | Live | R01 | Pre-fix |
| A-073 | `A-073-HEAD` | Live | R01 | Pre-fix |
| A-074 | `A-074-HEAD` | Live | R01 | Pre-fix |
| A-075 | `A-075-HEAD` | Live | R01 | Pre-fix |
| A-076 | `A-076-HEAD` | Live | R01 | Pre-fix |
| A-077 | `A-077-HEAD` | Live | R01 | Pre-fix |
| A-078 | `A-078-HEAD` | Live | R01 | Pre-fix |
| A-079 | `A-079-HEAD` | Live | R01 | Pre-fix |
| A-080 | `A-080-HEAD` | Live | R01 | Pre-fix |
| A-081 | `A-081-HEAD` | Live | R01 | Pre-fix |
| A-082 | `A-082-HEAD` | Registered | R01 | Pre-fix |
| A-083 | `A-083-HEAD` | Live | R01 | Pre-fix |
| A-084 | `A-084-HEAD` | Registered | R01 | Pre-fix |
| A-085 | `A-085-HEAD` | Live | R01 | Pre-fix |
| A-086 | `A-086-HEAD` | Live | R01 | Pre-fix |
| A-087 | `A-087-HEAD` | Live | R01 | Pre-fix |
| A-088 | `A-088-HEAD` | Live | R01 | Pre-fix |
| A-089 | `A-089-HEAD` | Live | R01 | Pre-fix |
| A-090 | `A-090-HEAD` | Live | R01 | Pre-fix |
| A-091 | `A-091-HEAD` | Live | R01 | Pre-fix |
| A-092 | `A-092-HEAD` | Live | R01 | Pre-fix |
| A-093 | `A-093-HEAD` | Live | R01 | Pre-fix |
| A-094 | `A-094-HEAD` | Live | R01 | Pre-fix |
| A-095 | `A-095-HEAD` | Registered | R03 | Pre-fix |
| A-096 | `A-096-HEAD` | Registered | R03 | Pre-fix |
| A-097 | `A-097-HEAD` | Registered | R03 | Pre-fix |
| A-098 | `A-098-HEAD` | Registered | R03 | Pre-fix |
| A-099 | `A-099-HEAD` | Registered | R03 | Pre-fix |
| A-100 | `A-100-HEAD` | Registered | R03 | Pre-fix |
| A-101 | `A-101-HEAD` | Live | R03 | Pre-fix |
| A-102 | `A-102-HEAD` | Registered | R03 | Pre-fix |
| A-103 | `A-103-HEAD` | Registered | R03 | Pre-fix |
| A-104 | `A-104-HEAD` | Registered | R03 | Pre-fix |
| A-105 | `A-105-HEAD` | Registered | R03 | Pre-fix |
| A-106 | `A-106-HEAD` | Registered | R03 | Pre-fix |
| A-107 | `A-107-HEAD` | Registered | R03 | Pre-fix |
| A-108 | `A-108-HEAD` | Registered | R03 | Pre-fix |
| A-109 | `A-109-HEAD` | Registered | R03 | Pre-fix |
| A-110 | `A-110-HEAD` | Registered | R03 | Pre-fix |
| A-111 | `A-111-HEAD` | Registered | R03 | Pre-fix |
| A-112 | `A-112-HEAD` | Registered | R03 | Pre-fix |
| A-113 | `A-113-HEAD` | Registered | R03 | Pre-fix |
| A-114 | `A-114-HEAD` | Registered | R03 | Pre-fix |
| A-115 | `A-115-HEAD` | Registered | R03 | Pre-fix |
| A-116 | `A-116-HEAD` | Registered | R03 | Pre-fix |
| A-117 | `A-117-HEAD` | Registered | R03 | Pre-fix |
| A-118 | `A-118-HEAD` | Registered | R03 | Pre-fix |
| A-119 | `A-119-HEAD` | Registered | R04 | Pre-fix |
| A-120 | `A-120-HEAD` | Live | R04 | Pre-fix |
| A-121 | `A-121-HEAD` | Registered | R04 | Pre-fix |
| A-122 | `A-122-HEAD` | Registered | R04 | Pre-fix |
| A-123 | `A-123-HEAD` | Registered | R04 | Pre-fix |
| A-124 | `A-124-HEAD` | Registered | R04 | Pre-fix |
| A-125 | `A-125-HEAD` | Registered | R04 | Pre-fix |
| A-126 | `A-126-HEAD` | Registered | R04 | Pre-fix |
| A-127 | `A-127-HEAD` | Registered | R04 | Pre-fix |
| A-128 | `A-128-HEAD` | Registered | R04 | Pre-fix |
| A-129 | `A-129-HEAD` | Registered | R04 | Pre-fix |
| A-130 | `A-130-HEAD` | Registered | R04 | Pre-fix |
| A-131 | `A-131-HEAD` | Registered | R04 | Pre-fix |
| A-132 | `A-132-HEAD` | Registered | R04 | Pre-fix |
| A-133 | `A-133-HEAD` | Registered | R04 | Pre-fix |
| A-134 | `A-134-HEAD` | Registered | R04 | Pre-fix |
| A-135 | `A-135-HEAD` | Registered | R04 | Pre-fix |
| A-136 | `A-136-HEAD` | Registered | R04 | Pre-fix |
| A-137 | `A-137-HEAD` | Registered | R04 | Pre-fix |
| A-138 | `A-138-HEAD` | Registered | R04 | Pre-fix |
| A-139 | `A-139-HEAD` | Registered | R04 | Pre-fix |
| A-140 | `A-140-HEAD` | Registered | R04 | Pre-fix |
| A-141 | `A-141-HEAD` | Registered | R04 | Pre-fix |
| A-142 | `A-142-HEAD` | Unknown | — | Absent |
| A-143 | `A-143-HEAD` | Live | R04 | Pre-fix |
| A-144 | `A-144-HEAD` | Registered | — | Absent |
| A-145 | `A-145-HEAD` | Registered | — | Absent |
| A-146 | `A-146-HEAD` | Registered | — | Absent |
| A-147 | `A-147-HEAD` | Registered | — | Absent |
| A-148 | `A-148-HEAD` | Registered | — | Absent |
| A-149 | `A-149-HEAD` | Registered | — | Absent |
| A-150 | `A-150-HEAD` | Registered | — | Absent |
| A-151 | `A-151-HEAD` | Registered | — | Absent |
| A-152 | `A-152-HEAD` | Registered | — | Absent |
| A-153 | `A-153-HEAD` | Registered | R05 | Pre-fix |
| A-154 | `A-154-HEAD` | Registered | R05 | Pre-fix |
| A-155 | `A-155-HEAD` | Registered | R05 | Pre-fix |
| A-156 | `A-156-HEAD` | Registered | R05 | Pre-fix |
| A-157 | `A-157-HEAD` | Registered | R05 | Pre-fix |
| A-158 | `A-158-HEAD` | Registered | R05 | Pre-fix |
| A-159 | `8318b83f0936fc6dd28dcebb66fa8690330fd68e` | Registered | R04 | Pre-fix |
| A-160 | `A-160-HEAD` | Live | R01 | Pre-fix |
| A-161 | `A-161-HEAD` | Live | R03 | Pre-fix |
| A-162 | `A-162-HEAD` | Registered | R04 | Pre-fix |
| A-163 | `A-163-HEAD` | Registered | R04 | Pre-fix |
| A-164 | `A-164-HEAD` | Registered | — | Absent |
| A-165 | `A-165-HEAD` | Registered | R05 | Pre-fix |
| A-166 | `A-166-HEAD` | Registered | R04 | Pre-fix |
| B-001 | Unknown | Registered | — | Absent |
| B-002 | `B-002-HEAD` | Registered | R01 | Pre-fix |
| B-003 | `B-003-HEAD` | Registered | R06 | Pre-fix |
| B-004 | `B-004-HEAD` | Registered | R06 | Pre-fix |
| B-005 | `B-005-HEAD` | Registered | R06 | Pre-fix |
| B-006 | `B-006-HEAD` | Live | — | Absent |
| B-007 | `B-007-HEAD` | Registered | — | Absent |
| B-008 | `B-008-HEAD` | Registered | — | Absent |
| B-009 | `B-009-HEAD` | Registered | — | Absent |
| B-010 | `B-010-HEAD` | Registered | — | Absent |
| B-011 | Unknown | Registered | — | Absent |
| B-012 | `01e0d45a6197f4538d7c0ff1fc3b34e0f74da7f0` | Registered | R07 | Pre-fix |
| B-013 | `B-013-HEAD` | Registered | R01 | Pre-fix |
| B-014 | `B-014-HEAD` | Registered | R03 | Pre-fix |
| B-015 | `B-015-HEAD` | Registered | R04 | Pre-fix |
| B-016 | `B-016-HEAD` | Registered | — | Absent |
| B-017 | `B-017-HEAD` | Registered | R05 | Pre-fix |
| B-018 | `B-018-HEAD` | Registered | — | Absent |

## Runtime profiles

The scoped directory SHA-256 hashes the UTF-8 manifest of sorted runtime-relative paths, one line per file in the form `<SHA-256><two spaces><path><LF>`. The probe counts entries outside the allowlist without hashing them.

| Profile | Scoped directory SHA-256 | Matching Cachetoast revisions |
|---|---|---|
| R01 | `63b54235335c20f713732d8c488bcbc27cc9a5977b3ae5efffee890a4b176d74` | Unknown |
| R02 | `253fd25cb40d5e37c44b3d362abbb001c0d9c0e71c1258c67ba9475d69683ee3` | Unknown |
| R03 | `f81811dabeba5569214017b93838cf169e451321fefee1e904953a2908729ee2` | `1f8ab7be7ebf8f5ca62006a41b3dfd9622673420`, `06005ebebb7467351c0e54f459fbe8a96765bf53` |
| R04 | `9c6f5b491497b2d441135b37a036d2012dfe6796619563a89c44dd88a56b9ffc` | `64b9ba1ed249cc6ac30c57356390a70c471e2929`, `7e9eb88d7117dcc47b041bd937dc5af6528de112` |
| R05 | `086e7af258fbcfaedf879388a83a15c62f459d8d967e18850db90afd1ef5b6dd` | `1561c22f94b85163f7623f5444315b251307af25`, `087d93cb4e476dd4d39923dff194e51123d0708e`, `1b8ce76f3d17c9f6d69f64069434f8e34af5c9a5`, `0daa2bce8016ece7b8cf681391ce0521b8bd161c` |
| R06 | `e177255d19406e7ba65c2b0697fa16f244adc7c9d8229ffb979b3c4698218e79` | `dc157b4ef0ff40a1119484fd8ee98d70857fbca9`, `157e470577b2d03296425c9ca24c12320ec1122c`, `d5d7b4b3c2e96f048576334b9e29882e22da1c98` |
| R07 | `866fcd27cb9853e37df7fae22c34344e9d51b79a86b3cfe13bf6e7c4bb3811ac` | `3a010f2c8b780872be97c33ab35a404749c594f9`, `f707d3324d34ff9cb1269be23e4253826cd9f619` |

### R01

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
0a6cee4f59c32ac57a7dfb464d2adc96f47323c51c83c7e4a5284e5de4e3128d  bin/cachetoast.mjs
a6123951b076bcdc60dbefea371bc118a6bcf969ccd3a894b2e8c1dfb7a335c2  lib/claude-hook.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
a97c2f01cf3ddd15a0c92342b64c1382985a0bc736db9ca48c021745a2702f8d  lib/install.mjs
ad4d754f84de8091224e803e5d277dc2e805c51daa8056bc580c500bbb815d1f  lib/omp-extension.mjs
d69cf7642bf53f9e25e3807e7b8a37311a022dcda06c5d0393d421ee8bbf4d36  lib/orca-signal.mjs
2a79577165d5150a0b143e40f4c4782f6b6e7126031192e80db757923d14be4b  lib/pi-extension.mjs
a143073585081a7c4a952f292e18aff974772dc8143050c47572018c25496201  lib/policy.mjs
58b3b87f7b8e120834878884a043b2ee7091b14209b77e881c10ddcc3df6b98d  lib/runtime.mjs
ef110c0ca9ba5416a55ab25d999fc43f6c3d8bb3064affbb3645fe3d46f96989  lib/storage.mjs
9cff0866ede88e2e0d0190dc1e24c274ba03fd3bae0192198f61c91f821a6827  lib/transcript.mjs
```

### R02

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
c44ed7278bf3c6178d67d3dcd1a6870a5e27eb3aef4f5f7380319269d37a4809  bin/cachetoast.mjs
a6123951b076bcdc60dbefea371bc118a6bcf969ccd3a894b2e8c1dfb7a335c2  lib/claude-hook.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
3d6b7e21056701bd1bede6e1ed926146dfcd9bcb19ee39b208c8987976bb08f1  lib/install.mjs
37c769b04597e0b2e5379f67e534932c24affe49e692aec20e126bc9c98af079  lib/orca-signal.mjs
f21a63a5e060b0e2e2540b6f5324bfc1cd3de9ecb8a2c16ec5cbc41cf3a169e4  lib/pi-extension.mjs
a143073585081a7c4a952f292e18aff974772dc8143050c47572018c25496201  lib/policy.mjs
7221ff9fa2a6507c7ed9ffeda3fa21fd0e821431c6482e33185e58e66098561d  lib/runtime.mjs
ef110c0ca9ba5416a55ab25d999fc43f6c3d8bb3064affbb3645fe3d46f96989  lib/storage.mjs
9cff0866ede88e2e0d0190dc1e24c274ba03fd3bae0192198f61c91f821a6827  lib/transcript.mjs
```

### R03

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
c44ed7278bf3c6178d67d3dcd1a6870a5e27eb3aef4f5f7380319269d37a4809  bin/cachetoast.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
3d6b7e21056701bd1bede6e1ed926146dfcd9bcb19ee39b208c8987976bb08f1  lib/install.mjs
37c769b04597e0b2e5379f67e534932c24affe49e692aec20e126bc9c98af079  lib/orca-signal.mjs
f21a63a5e060b0e2e2540b6f5324bfc1cd3de9ecb8a2c16ec5cbc41cf3a169e4  lib/pi-extension.mjs
a143073585081a7c4a952f292e18aff974772dc8143050c47572018c25496201  lib/policy.mjs
7221ff9fa2a6507c7ed9ffeda3fa21fd0e821431c6482e33185e58e66098561d  lib/runtime.mjs
ef110c0ca9ba5416a55ab25d999fc43f6c3d8bb3064affbb3645fe3d46f96989  lib/storage.mjs
9cff0866ede88e2e0d0190dc1e24c274ba03fd3bae0192198f61c91f821a6827  lib/transcript.mjs
```

### R04

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
0a6cee4f59c32ac57a7dfb464d2adc96f47323c51c83c7e4a5284e5de4e3128d  bin/cachetoast.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
a97c2f01cf3ddd15a0c92342b64c1382985a0bc736db9ca48c021745a2702f8d  lib/install.mjs
ad4d754f84de8091224e803e5d277dc2e805c51daa8056bc580c500bbb815d1f  lib/omp-extension.mjs
d69cf7642bf53f9e25e3807e7b8a37311a022dcda06c5d0393d421ee8bbf4d36  lib/orca-signal.mjs
2a79577165d5150a0b143e40f4c4782f6b6e7126031192e80db757923d14be4b  lib/pi-extension.mjs
a143073585081a7c4a952f292e18aff974772dc8143050c47572018c25496201  lib/policy.mjs
58b3b87f7b8e120834878884a043b2ee7091b14209b77e881c10ddcc3df6b98d  lib/runtime.mjs
ef110c0ca9ba5416a55ab25d999fc43f6c3d8bb3064affbb3645fe3d46f96989  lib/storage.mjs
9cff0866ede88e2e0d0190dc1e24c274ba03fd3bae0192198f61c91f821a6827  lib/transcript.mjs
```

### R05

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
0a6cee4f59c32ac57a7dfb464d2adc96f47323c51c83c7e4a5284e5de4e3128d  bin/cachetoast.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
f0e7d45629e8ce45a8e63fb75cd07be0fdb1c7991bc28f8a3999a7cdbf6e53bc  lib/install.mjs
ad4d754f84de8091224e803e5d277dc2e805c51daa8056bc580c500bbb815d1f  lib/omp-extension.mjs
8df9346c0f684c15f049bd1e89bd60a91ce64673fab6bc2323f366a56e61a8c1  lib/orca-signal.mjs
2a79577165d5150a0b143e40f4c4782f6b6e7126031192e80db757923d14be4b  lib/pi-extension.mjs
a143073585081a7c4a952f292e18aff974772dc8143050c47572018c25496201  lib/policy.mjs
31874adba9dafca73c4d4d795b342d3bbf1552eeae99ce0cc01b33bb133466a1  lib/runtime.mjs
ef110c0ca9ba5416a55ab25d999fc43f6c3d8bb3064affbb3645fe3d46f96989  lib/storage.mjs
9cff0866ede88e2e0d0190dc1e24c274ba03fd3bae0192198f61c91f821a6827  lib/transcript.mjs
```

### R06

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
e21d07b1add3d1218c3e45ae1fbf16261154bf45ea6a2fd8fb00090039755323  bin/cachetoast.mjs
0a97dc2e2133985dd32432209923394d9615526fac2d6367386e5cea005b59f2  lib/install.mjs
2533f6a1d8cbf30450bade2c7b48836f21313b7724afa767e20f50bb4568d8ca  lib/pi-extension.mjs
c5055610941570de78f29fab15f15acc50f05a11e298fd0f6a35343dd968928e  lib/policy.mjs
1cfaa724fac211cdaa899edb4e8a0274199787f4cdb273f6495d8b4814d6ca3a  lib/runtime.mjs
34584a18a4843292e6e1b6907c37561831136e7ca8eb27aa8f25c17b9c213ef6  lib/storage.mjs
7bd59dcfe7b1c49f04d635fdd077f8dad556d13b4b4d6d43c514e8f972907fac  lib/transcript.mjs
```

### R07

```text
d5769379f2261c5a7b86e68b4bd4cb64cb462f3ead140b4420004061c4ed9d21  LICENSE
35efd5732e7e2cedc114511c442c37070ff99f0988da3bd385726a597812acae  bin/cachetoast.mjs
446b69e413d6b638e706a8c625b31aef0557e3306158aeec0d77ba9ee51c4878  lib/claude-mod.mjs
779d3dd412dc247507a4620c331220a0942df56ee1d7fed318a96ff70f082da8  lib/idle.mjs
2f4242e1b37610825a6c78bae85d06a4ff341c3f04733efc67ad48ca29e00ce7  lib/install.mjs
bbb0dacf1fccc65c43d341f39244d7ebf0ca34e5c7e1a480dcc0d9a4c7c2cb76  lib/pi-extension.mjs
87bcbe424f0a150f0d8900dfde962abec1139c39ceb2b9999519e080d3db3ef3  lib/policy.mjs
ef89c6a49921e1abf2806d4e4838ecfb3d8f83be33c13f9903dbda007177f837  lib/runtime.mjs
d3bdd0dfa79d6ca585d82206866f9e702a07ad1ebc36b9eb3b7b608dbde9bc33  lib/storage.mjs
7bd59dcfe7b1c49f04d635fdd077f8dad556d13b4b4d6d43c514e8f972907fac  lib/transcript.mjs
```

## Probe scope

Offload ran the probes under the operator account on each target Mac and checked the reported hostname before opening any target. Discovery used Orca's non-archived local registry and Git-marked directories under the standard Orca workspace root. The inventory includes registered worktrees and filesystem candidates so the activity gaps are visible. “Live” means Orca reported a live terminal or marked that worktree active. “Registered” means Orca supplied the worktree and neither live indicator was set. Filesystem-only activity is unknown.

The probe opened only allowlisted regular runtime files, rejected symlinks, and checked file identity and timestamps during each read. Each result reflects the files read at that target. State, handoffs, transcripts, credentials and configuration were outside the read scope. The probes did not execute Cachetoast or write into target worktrees.

## Chain of Custody

- **Author and Work-Orchestrator** — Codex, `openai-codex/gpt-6.2-sol`, medium, explicit launch.
- **Dispatcher** — Cachetoast Core Gen 6.
- **Probe executor** — Codex, `openai-codex/gpt-6.2-sol`, medium, explicit launch.
- **Exact-candidate review** — OMP `@review-codex`, pinned to `anthropic/claude-opus-5-5`, high. Verdict and editorial readback travel with the private candidate receipt.

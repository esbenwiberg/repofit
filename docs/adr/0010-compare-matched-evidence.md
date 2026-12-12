# 0010. Compare matched evidence in ratchets

Proposed, implemented for review.

## Context

The [audit](../research/repofit-audit-2026-12.md) reproduced a latency
regression simply by enabling execution. The original snapshot contained only
static proxies. Checks that failed to collect evidence could disappear silently.

## Decision

Follow [ADR 0005](0005-corpus-pinning-in-baseline.md) by rebuilding each
dimension on the common set of scored, active probe IDs using today's weights
on both sides. Show the complete score separately. When recorded, different
tiers, models or timing sample counts are separate observations. Report
changed versions and weights. Keep same-ID version changes comparable so an
upgrade cannot silently clear a regression. Older snapshots have no per-probe
context, so the common ID and current recipe are the available basis.

A newly scored probe cannot improve or regress a ratchet until a human accepts
a new snapshot. Lost observations are visible. A full ratchet with no comparable
fitness fails. An error on an active probe fails enforcing gates and blocks
acceptance. Ordinary N/A remains distinct. Advisory checks still report errors.
Absolute thresholds continue to use current scores. Latency requires an actual
timing before contributing. A configured gating cap only applies with its
threshold. Zero-weight findings stay available for inspection.

## Consequences

Changing the selection can remove a comparison. Pin the CI flags, commands,
model and machine class. Review missing evidence and version notices alongside
the verdict. Recomputed averages cannot recover a historical detector's raw
data. For a detector upgrade, run both releases on the same revision and
review differences before any baseline migration. No migration runs on load.

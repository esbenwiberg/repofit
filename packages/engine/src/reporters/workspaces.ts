import { posix } from "node:path";
import type { ProbeResult } from "../runner/tiered.js";
import type { SizeStatsEvidence } from "../sdk/types.js";

type Workspace = {
  directory: string;
  manifests: string[];
  files: number;
  findings: number;
  probes: string[];
};

/** Group inventory locations by nearest project manifest, without assigning root executions to children. */
export function workspaceSummary(stats: SizeStatsEvidence, results: ProbeResult[]) {
  const roots = new Map<string, Workspace>();
  function add(directory: string) {
    if (!roots.has(directory))
      roots.set(directory, { directory, manifests: [], files: 0, findings: 0, probes: [] });
  }
  add(".");
  for (const file of stats.files) {
    if (
      file.generated ||
      !/(^|\/)(package\.json|pyproject\.toml|go\.mod|[^/]+\.csproj|Cargo\.toml)$/.test(file.path)
    )
      continue;
    const dir = posix.dirname(file.path);
    add(dir);
    roots.get(dir)?.manifests.push(file.path);
  }
  function owner(path: string) {
    let dir = posix.dirname(path);
    while (!roots.has(dir) && dir !== posix.dirname(dir)) dir = posix.dirname(dir);
    return roots.get(dir);
  }
  for (const file of stats.files) {
    const row = owner(file.path);
    if (row && !file.generated) row.files++;
  }
  for (const r of results) {
    if (r.reading.kind !== "inventory" || r.advisory) continue;
    for (const item of r.reading.items) {
      const row = owner(item.location.path);
      if (!row) continue;
      row.findings++;
      if (!row.probes.includes(r.probe.id)) row.probes.push(r.probe.id);
    }
  }
  return [...roots.values()];
}

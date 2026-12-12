import type { BranchProtectionResult, GatherContext, GithubApiEvidence } from "../../sdk/types.js";
import { detectDefaultBranch, detectGithubRemote } from "../../util/git.js";

type Mapping = Record<string, unknown>;
function mapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(values: unknown): number {
  return Array.isArray(values) ? values.length : 0;
}

function reviews(required: unknown): string {
  return typeof required === "number"
    ? `pull request (${required} required approval${required === 1 ? "" : "s"})`
    : "pull request";
}

function classicRules(data: Mapping): string[] {
  const rules: string[] = [];
  const review = data.required_pull_request_reviews;
  const status = data.required_status_checks;
  if (mapping(review)) rules.push(reviews(review.required_approving_review_count));
  if (mapping(status)) {
    const checks = Math.max(count(status.checks), count(status.contexts));
    if (checks) rules.push(`${checks} required status check${checks === 1 ? "" : "s"}`);
  }
  for (const key of [
    "required_linear_history",
    "required_signatures",
    "required_conversation_resolution",
    "lock_branch",
  ]) {
    const field = data[key];
    if (mapping(field) && field.enabled === true) rules.push(key);
  }
  if (mapping(data.restrictions)) rules.push("push restrictions");
  return rules;
}

function activeRule(rule: Mapping): string | undefined {
  const parameters = mapping(rule.parameters) ? rule.parameters : {};
  if (rule.type === "pull_request") return reviews(parameters.required_approving_review_count);
  if (rule.type === "required_status_checks") {
    const checks = count(parameters.required_status_checks);
    if (checks) return `${checks} required status check${checks === 1 ? "" : "s"}`;
    return undefined;
  }
  if (
    typeof rule.type === "string" &&
    [
      "update",
      "deletion",
      "non_fast_forward",
      "required_linear_history",
      "required_signatures",
      "required_deployments",
      "merge_queue",
      "workflows",
      "code_scanning",
    ].includes(rule.type)
  )
    return rule.type;
  return undefined;
}

export const githubApiSubsystem = {
  gather(ctx: GatherContext): GithubApiEvidence {
    return {
      async branchProtection(branch?: string): Promise<BranchProtectionResult> {
        const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
        if (!token) return { kind: "unavailable", reason: "no GITHUB_TOKEN/GH_TOKEN in env" };

        const remote = await detectGithubRemote(ctx.cwd);
        if (!remote) return { kind: "unavailable", reason: "no GitHub origin remote" };
        const url = `https://api.github.com/repos/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}`;
        const request = async (route: string): Promise<unknown> => {
          try {
            const response = await fetch(url + route, {
              signal: AbortSignal.timeout(10_000),
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
              },
            });
            return response.ok ? await response.json() : undefined;
          } catch {
            return undefined;
          }
        };
        let target = branch ?? (await detectDefaultBranch(ctx.cwd));
        if (!target) {
          const repo = await request("");
          if (!mapping(repo) || typeof repo.default_branch !== "string")
            return { kind: "unavailable", reason: "GitHub default branch unavailable" };
          target = repo.default_branch;
        }
        const name = encodeURIComponent(target);
        const [classic, active] = await Promise.all([
          request(`/branches/${name}/protection`),
          request(`/rules/branches/${name}`),
        ]);
        const details: string[] = [];
        if (mapping(classic)) {
          const rules = classicRules(classic);
          if (rules.length) details.push(`classic protection — ${rules.join(", ")}`);
        }
        if (Array.isArray(active)) {
          const rules = active.filter(mapping).map(activeRule).filter(Boolean);
          if (rules.length) details.push(`active rules — ${rules.join(", ")}`);
        }
        if (details.length) {
          if (!mapping(classic)) details.push("classic protection unknown");
          if (!Array.isArray(active)) details.push("active rules unknown");
          return { kind: "protected", detail: `${target} · ${details.join(" · ")}` };
        }
        // A 404 can also mean the token cannot inspect protection settings.
        const metadata = await request(`/branches/${name}`);
        if (
          mapping(metadata) &&
          metadata.protected === false &&
          Array.isArray(active) &&
          active.length === 0
        ) {
          return {
            kind: "unprotected",
            detail: `${target} · branch reports no protection or active rules`,
          };
        }
        return {
          kind: "unavailable",
          reason: `Cannot verify effective protection for ${target}. Check access to branch protection and rulesets.`,
        };
      },
    };
  },
};

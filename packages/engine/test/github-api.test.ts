import { afterEach, describe, expect, it, vi } from "vitest";
import { githubApiSubsystem } from "../src/evidence/subsystems/github-api.js";

vi.mock("../src/util/git.js", () => ({
  detectGithubRemote: async () => ({ owner: "team", repo: "repo" }),
  detectDefaultBranch: async () => "release/next",
}));

const api = githubApiSubsystem.gather({ cwd: "." });
function mockApi(classic: unknown, active: unknown, protectedFlag?: boolean) {
  vi.stubEnv("GITHUB_TOKEN", "test");
  const fetch = vi.fn(async (url: string) => {
    const payload = url.endsWith("/protection")
      ? classic
      : url.includes("/rules/")
        ? active
        : protectedFlag === undefined
          ? undefined
          : { protected: protectedFlag };
    return payload === undefined ? new Response(null, { status: 404 }) : Response.json(payload);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("default branch protection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("reports classic requirements alongside active rulesets", async () => {
    const fetch = mockApi(
      { required_pull_request_reviews: { required_approving_review_count: 2 } },
      [
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "ci" }] },
        },
      ],
    );
    expect(await api.branchProtection()).toEqual({
      kind: "protected",
      detail:
        "release/next · classic protection — pull request (2 required approvals) · active rules — 1 required status check",
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/team/repo/branches/release%2Fnext/protection",
      "https://api.github.com/repos/team/repo/rules/branches/release%2Fnext",
    ]);
  });
  it("reports ruleset-only protection even with no classic result", async () => {
    mockApi(undefined, [
      { type: "pull_request", parameters: { required_approving_review_count: 1 } },
    ]);
    expect(await api.branchProtection()).toMatchObject({
      kind: "protected",
      detail: expect.stringContaining("classic protection unknown"),
    });
  });
  it("cannot infer an unprotected branch from a 404", async () => {
    mockApi(undefined, []);
    expect(await api.branchProtection()).toMatchObject({ kind: "unavailable" });
  });
  it("requires explicit evidence of no protection", async () => {
    mockApi(undefined, [], false);
    expect(await api.branchProtection()).toMatchObject({ kind: "unprotected" });
  });
  it("does not mistake an empty successful response for an enforced requirement", async () => {
    mockApi({}, [], true);
    expect(await api.branchProtection()).toMatchObject({ kind: "unavailable" });
  });
});

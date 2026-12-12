const CI_PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: "GitHub Actions", pattern: /^\.github\/workflows\/[^/]+\.ya?ml$/i },
  { name: "GitLab CI", pattern: /^\.gitlab-ci\.ya?ml$/i },
  { name: "CircleCI", pattern: /^\.circleci\/config\.ya?ml$/i },
  { name: "Azure Pipelines", pattern: /^(?:\.?)azure-pipelines(?:\.[^/]+)?\.ya?ml$/i },
  { name: "Azure Pipelines", pattern: /^\.azure-pipelines\/[^/]+\.ya?ml$/i },
  { name: "Bitbucket Pipelines", pattern: /^bitbucket-pipelines\.ya?ml$/i },
  { name: "Jenkins", pattern: /^Jenkinsfile$/ },
  { name: "Travis CI", pattern: /^\.travis\.ya?ml$/i },
  { name: "Buildkite", pattern: /^\.buildkite\/pipeline\.ya?ml$/i },
  { name: "Drone", pattern: /^\.drone\.ya?ml$/i },
  { name: "AppVeyor", pattern: /^\.?appveyor\.ya?ml$/i },
  { name: "Woodpecker", pattern: /^\.woodpecker\.ya?ml$/i },
];

export function ciProvider(path: string): string | undefined {
  return CI_PATTERNS.find(({ pattern }) => pattern.test(path))?.name;
}

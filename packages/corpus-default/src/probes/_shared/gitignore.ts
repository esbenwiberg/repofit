type Rule = { sample: string; pattern: string };
type Category = { name: string; rules: Rule[]; all?: boolean };

export function ignoreCategories(paths: string[]): Category[] {
  const groups: Category[] = [
    {
      name: "local environment",
      all: true,
      rules: [
        { sample: ".env", pattern: ".env" },
        { sample: ".env.local", pattern: ".env.local" },
      ],
    },
    {
      name: "OS metadata",
      rules: [
        { sample: ".DS_Store", pattern: ".DS_Store" },
        { sample: "Thumbs.db", pattern: "Thumbs.db" },
      ],
    },
    {
      name: "local editor state",
      rules: [
        { sample: "file.swp", pattern: "*.swp" },
        { sample: ".idea/workspace.xml", pattern: ".idea/workspace.xml" },
      ],
    },
  ];
  const has = (re: RegExp) => paths.some((path) => re.test(path));
  if (has(/(^|\/)package\.json$/)) {
    groups.push({
      name: "Node dependencies",
      rules: [{ sample: "node_modules/pkg/index.js", pattern: "node_modules/" }],
    });
    groups.push({
      name: "build output",
      rules: ["dist", "build", "out"].map((dir) => ({ sample: `${dir}/x.js`, pattern: `${dir}/` })),
    });
  }
  if (has(/(^|\/)(?:pyproject\.toml|setup\.py|Pipfile)$/)) {
    groups.push({
      name: "Python bytecode",
      rules: [
        { sample: "__pycache__/x.pyc", pattern: "__pycache__/" },
        { sample: "x.pyc", pattern: "*.pyc" },
      ],
    });
  }
  if (has(/(^|\/)Cargo\.toml$/))
    groups.push({ name: "Rust output", rules: [{ sample: "target/debug/x", pattern: "target/" }] });
  return groups;
}

export function missingCategories(paths: string[], ignores: (path: string) => boolean) {
  const groups = ignoreCategories(paths);
  const missing = groups.filter(
    (group) =>
      !(group.all
        ? group.rules.every((r) => ignores(r.sample))
        : group.rules.some((r) => ignores(r.sample))),
  );
  return { missing, covered: groups.length - missing.length, total: groups.length };
}

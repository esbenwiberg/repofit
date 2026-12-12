import { defineFixer } from "@esbenwiberg/repofit/sdk";

const EDITORCONFIG = `root = true

[*]
indent_style = space
indent_size = 2
end_of_line = lf
charset = utf-8
trim_trailing_whitespace = true
insert_final_newline = true

[*.md]
trim_trailing_whitespace = false

[Makefile]
indent_style = tab
`;

export default defineFixer({
  probeId: "editorconfig.present",
  mode: "static",
  describe: "write .editorconfig",
  async plan({ evidence }) {
    let source = "proposed defaults";
    let indent = "space",
      width = 2,
      end = "lf";
    for (const path of ["biome.json", ".prettierrc", ".prettierrc.json", "package.json"]) {
      try {
        const raw =
          path === "package.json"
            ? evidence?.node_package.raw?.prettier
            : JSON.parse((await evidence?.files.readText(path)) ?? "null");
        const formatter = path === "biome.json" ? raw?.formatter : raw;
        if (!formatter || typeof formatter !== "object" || formatter.enabled === false) continue;
        if (formatter.useTabs === true || formatter.indentStyle === "tab") indent = "tab";
        const size = formatter.indentWidth ?? formatter.tabWidth;
        if (Number.isInteger(size) && size > 0 && size <= 16) width = size;
        const ending = formatter.lineEnding ?? formatter.endOfLine;
        if (["lf", "crlf", "cr"].includes(ending)) end = ending;
        source = path;
        break;
      } catch {}
    }
    const content = EDITORCONFIG.replace("style = space", `style = ${indent}`)
      .replace("size = 2", `size = ${width}`)
      .replace("line = lf", `line = ${end}`);
    return {
      notes: [
        `Review ${source} and language-specific overrides. Unspecified values use two spaces and LF. Check a sample diff before applying broadly.`,
      ],
      actions: [{ kind: "write-file", path: ".editorconfig", content, ifMissing: true }],
    };
  },
});

import { defineFixer } from "@esbenwiberg/repofit/sdk";
import { preview, scaffold } from "./scaffold.js";

export default defineFixer({
  probeId: "docs.readme-present",
  mode: "llm",
  describe: "generate README.md",
  preview,
  plan: scaffold,
});

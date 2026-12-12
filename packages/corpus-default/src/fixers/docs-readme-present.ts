import { defineFixer } from "@esbenwiberg/repofit/sdk";
import { scaffold } from "./scaffold.js";

export default defineFixer({
  probeId: "docs.readme-present",
  mode: "static",
  describe: "scaffold README.md",
  plan: scaffold,
});

import { defineFixer } from "@esbenwiberg/repofit/sdk";
import { scaffold } from "./scaffold.js";

export default defineFixer({
  probeId: "agent.guidance-present",
  mode: "static",
  describe: "scaffold project instructions",
  plan: scaffold,
});

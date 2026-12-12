import { defineFixer } from "@esbenwiberg/repofit/sdk";
import { preview, scaffold } from "./scaffold.js";

export default defineFixer({
  probeId: "agent.guidance-present",
  mode: "llm",
  describe: "generate project instructions",
  preview,
  plan: scaffold,
});

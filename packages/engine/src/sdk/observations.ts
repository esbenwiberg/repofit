export type Location = {
  path: string;
  range?: { startLine: number; endLine?: number };
};

export type Severity = "info" | "warn" | "error";

export type InventoryItem = {
  location: Location;
  severity: Severity;
  message: string;
  relatedLocations?: Location[];
};

export type CommandRun = {
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type CommandExecution = CommandRun & {
  sequence: number;
  argv: string[];
  cwd: string;
  role: "warmup" | "measured";
  /** First observed argv/cwd/environment combination in this scan, not a clean cold run. */
  firstObserved: boolean;
  diagnosticsTruncated: boolean;
};

export const JUDGE_BANDS = [0, 20, 50, 80, 100] as const;
export type JudgeBand = (typeof JUDGE_BANDS)[number];

export type JudgeRubricCriterion = {
  id: string;
  description: string;
};

export type JudgeRubric = {
  task: string;
  criteria: readonly JudgeRubricCriterion[];
};

export type JudgeRequest = {
  probeId: string;
  probeVersion: string;
  input: string;
  rubric: JudgeRubric;
  model?: string;
  /** Optional bounded locations for structured advisory findings. */
  relatedLocations?: Location[];
};

export type JudgeResult = {
  score: JudgeBand;
  perCriterion: Record<string, JudgeBand>;
  rationale: string;
  model: string;
  fromCache: boolean;
  findings?: (InventoryItem & { relatedLocations: Location[] })[];
};

export type JudgeEvidence = {
  defaultModel: string;
  score(req: JudgeRequest): Promise<JudgeResult>;
};

/**
 * What the five steps after "New Project" save: each answer in its own part of VISION.md, in the
 * person's own words. Success and timeframe have no part that keeps free text, so they go into the
 * current focus under the words of the form. NEXUS: GoPMO 1.18.7.7.23.
 */
/**
 * How long each answer may be, so that the server takes all of them at the end: there is no way back
 * in the steps to shorten one. Success and timeframe share the 5000 characters of the current focus.
 */
export const STEP_LIMITS = { mission: 5000, goals: 500, constraints: 1000, successMetrics: 200, timeframe: 500, items: 20 } as const;

export interface StepAnswers {
  mission: string;
  goals: Array<string | { title: string }>;
  constraints: string[];
  successMetrics: Array<string | { name: string }>;
  timeframe: string;
}

export function visionFromSteps(answers: StepAnswers) {
  const focus = [
    ...(answers.successMetrics.length ? ["Success looks like:", ...answers.successMetrics.map((metric) => `- ${typeof metric === "string" ? metric : metric.name}`)] : []),
    ...(answers.timeframe ? [`Timeframe: ${answers.timeframe}`] : []),
  ].join("\n");
  return {
    ...(answers.mission ? { mission: answers.mission } : {}),
    ...(answers.goals.length
      ? {
          strategicGoals: answers.goals.map((goal, i) => ({
            id: `goal-${i + 1}`,
            title: typeof goal === "string" ? goal : goal.title,
            description: "",
            priority: "medium" as const,
            metrics: [],
            status: "not-started" as const,
            progress: 0,
          })),
        }
      : {}),
    ...(answers.constraints.length ? { principles: answers.constraints } : {}),
    ...(focus ? { currentFocus: focus } : {}),
  };
}

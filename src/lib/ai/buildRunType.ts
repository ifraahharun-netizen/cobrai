// Raise this when saved insights must not be shown any more. v3: amounts in
// the right units and no guessed usage numbers.
export const PROMPT_VERSION = "ai_insights_v3";

export function buildRunType(timeframe: string, promptVersion = PROMPT_VERSION): string {
    return `ai_insights_${timeframe}_${promptVersion}`;
}
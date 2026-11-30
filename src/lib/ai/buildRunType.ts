export const PROMPT_VERSION = "ai_insights_v3";

export function buildRunType(timeframe: string, promptVersion = PROMPT_VERSION): string {
    return `ai_insights_${timeframe}_${promptVersion}`;
}
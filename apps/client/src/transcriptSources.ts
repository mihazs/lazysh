export const usageAgents = {
  claude: "Claude Code",
  codex: "Codex",
  pi: "Pi",
  omp: "OMP",
  hermes: "Hermes",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  "qoder-ide": "Qoder IDE",
  kimi: "Kimi CLI",
  jcode: "jcode",
  droid: "Factory Droid",
  cursor: "Cursor IDE",
  omo: "OmO Native",
  senpi: "Senpi",
  "devin-atif": "Devin ATIF export",
  "amp-json": "Amp JSON export",
} as const;
export const transcriptAgents = {
  ...usageAgents,
  "kimi-code": "Kimi Code",
  gemini: "Gemini CLI",
  "grok-acp": "Grok ACP records",
  "antigravity-jsonl": "Antigravity step records (explicit file)",
  "qwen-code": "Qwen Code",
  crush: "Crush",
  openclaw: "OpenClaw",
} as const;
export type TranscriptAgentId=keyof typeof transcriptAgents;
/** Sessions share one database, so a source is the file plus the session id. */
export const databaseAgents=['hermes','opencode','crush','openclaw'] as const;
export type DatabaseAgentId=(typeof databaseAgents)[number];
export const isDatabaseAgent=(agent:string):agent is DatabaseAgentId=>(databaseAgents as readonly string[]).includes(agent);
export type DiscoveredTranscript = { path: string; name: string; sessionId?: string };
export function isDiscoveredTranscript(value: unknown, sessionIdLimit: number): value is DiscoveredTranscript {
  if (!value) return false;
  const item = value as DiscoveredTranscript;
  return typeof item.path === "string" && item.path.length <= 4096
    && typeof item.name === "string" && item.name.length <= 4096
    && (item.sessionId === undefined || (typeof item.sessionId === "string" && item.sessionId.length <= sessionIdLimit));
}

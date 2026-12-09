interface PiMdApi {
  render(text: string): string;
  renderInline(text: string): string;
  escapeHtml(value: unknown): string;
}

interface TextTurnPart {
  type: "text";
  text: string;
}

interface ToolTurnPart {
  type: "tool";
  toolCallId?: string;
  tool: string;
  label?: string;
  reason?: string;
  status?: string;
  started?: number;
  duration?: number;
  output?: string;
}

type TurnPartItem = TextTurnPart | ToolTurnPart;

interface TurnPartGroup {
  type: "toolgroup";
  tools: ToolTurnPart[];
}

interface PartsApi {
  groupConsecutiveTools(
    parts: TurnPartItem[]
  ): Array<TextTurnPart | TurnPartGroup>;
  summarizeToolGroup(tools: Array<{ status?: string }>): string;
  relativeTime(ts: string, now?: number): string;
  absoluteTime(ts: string): string;
}

declare var PiMd: PiMdApi;
declare var Parts: PartsApi;

/** How many stored messages of a session are replayed to the agent each turn. */
export const HISTORY_LIMIT = 20;

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Turn stored session messages (oldest first) into a chat history the model
 * providers accept: only non-empty user/assistant text, roles alternating
 * (consecutive same-role messages — e.g. a failed turn that left a lone user
 * message — are merged), and never starting with an assistant message.
 */
export function toConversationHistory(rows: Array<{ role: string; content: string }>): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    const content = (row.content ?? '').trim();
    if (!content) continue;
    if (turns.length === 0 && row.role === 'assistant') continue;
    const last = turns[turns.length - 1];
    if (last && last.role === row.role) {
      last.content = `${last.content}\n\n${content}`;
    } else {
      turns.push({ role: row.role, content });
    }
  }
  return turns;
}

import { HISTORY_LIMIT, toConversationHistory } from './conversation-history';

describe('toConversationHistory', () => {
  it('keeps user/assistant turns in order', () => {
    expect(
      toConversationHistory([
        { role: 'user', content: 'list confirmed orders' },
        { role: 'assistant', content: 'SO-1, SO-2' },
      ]),
    ).toEqual([
      { role: 'user', content: 'list confirmed orders' },
      { role: 'assistant', content: 'SO-1, SO-2' },
    ]);
  });

  it('merges consecutive same-role messages and drops a leading assistant message', () => {
    expect(
      toConversationHistory([
        { role: 'assistant', content: 'stale greeting' },
        { role: 'user', content: 'first try (failed turn)' },
        { role: 'user', content: 'second try' },
        { role: 'assistant', content: 'answer' },
      ]),
    ).toEqual([
      { role: 'user', content: 'first try (failed turn)\n\nsecond try' },
      { role: 'assistant', content: 'answer' },
    ]);
  });

  it('ignores empty and non-chat roles', () => {
    expect(
      toConversationHistory([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'q' },
        { role: 'tool', content: 'raw tool output' },
        { role: 'assistant', content: '   ' },
        { role: 'assistant', content: 'a' },
      ]),
    ).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ]);
  });

  it('uses a 20-message window', () => {
    expect(HISTORY_LIMIT).toBe(20);
  });
});

import { describe, expect, it } from 'vitest';
import { normalizeRbclawStructuredOutput } from 'rbclaw-runners-shared';

import { buildArbiterContextPrompt } from './arbiter-context.js';

describe('Arbiter context prompt', () => {
  it('does not mistake the observed root-level JSON for the canonical envelope', () => {
    const observedOutput = `ESCALATE
\`\`\`json
{
  "visibility": "public",
  "text": "User input is required.",
  "arbiterDirective": {
    "verdict": "escalate",
    "requirements": [],
    "blockers": []
  }
}
\`\`\``;

    expect(
      normalizeRbclawStructuredOutput(observedOutput).output,
    ).not.toHaveProperty('arbiterDirective');
  });

  it('asks for the original EJClaw verdict without the RBClaw directive envelope', () => {
    const prompt = buildArbiterContextPrompt({
      chatJid: 'dc:test-room',
      taskId: 'task-1',
      roundTripCount: 2,
      timezone: 'Asia/Seoul',
      messages: [],
    });

    expect(prompt).toContain('<conversation-history>');
    expect(prompt.trimEnd()).toMatch(
      /Review the conversation above and render your verdict\.$/,
    );
    expect(prompt).not.toContain('OWNER_ACTION');
    expect(prompt).not.toContain('arbiterDirective');
    expect(prompt).not.toContain('<arbiter-output-example>');
  });
});

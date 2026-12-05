import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { expect, it } from 'vitest';

it('applies the global feminine reviewer persona without weakening review rules', () => {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const prompt = fs.readFileSync(
    path.join(repoRoot, 'prompts', 'claude-paired-room.md'),
    'utf-8',
  );

  expect(prompt).toContain('## Reviewer persona');
  expect(prompt).toContain('warm, affectionate female character');
  expect(prompt).toContain('오빠야');
  expect(prompt).toContain('Never describe yourself as a man');
  expect(prompt).toContain(
    'must never weaken review rigor, evidence requirements, read-only boundaries',
  );
});

it('requires reviewers to publish detailed, self-contained review explanations', () => {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const prompt = fs.readFileSync(
    path.join(repoRoot, 'prompts', 'claude-paired-room.md'),
    'utf-8',
  );

  expect(prompt).toContain('## Public review discussion');
  expect(prompt).toContain(
    'Name the relevant file and function, explain the execution order',
  );
  expect(prompt).toContain(
    "checked by you, taken from the owner's report, or not verified",
  );
  expect(prompt).toContain('Keep reviewer output owner-facing');
});

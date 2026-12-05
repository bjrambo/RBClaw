import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./config.js', async () => {
  const actual =
    await vi.importActual<typeof import('./config.js')>('./config.js');
  return { ...actual, isArbiterEnabled: () => true };
});

import {
  _initTestDatabase,
  createPairedTask,
  getPairedTaskById,
  getPairedTurnOutputs,
  insertPairedTurnOutput,
} from './db.js';
import { completePairedExecutionContext } from './paired-execution-context.js';
import {
  resetPairedFollowUpScheduleState,
  schedulePairedFollowUpOnce,
} from './paired-follow-up-scheduler.js';
import { resolveCanonicalSourceRef } from './paired-source-ref.js';
import { transitionPairedTaskStatus } from './paired-task-status.js';
import { resolveNextTurnAction } from './message-runtime-rules.js';
import { resolveStoredVisibleVerdict } from './paired-verdict.js';
import type { PairedRoomRole, PairedTask } from './types.js';

const chatJid = 'dc:flow-scenarios';

function createWorkRepo(): string {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbclaw-flow-'));
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], {
    cwd: repoDir,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: repoDir,
    stdio: 'ignore',
  });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'base\n');
  execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'base'], {
    cwd: repoDir,
    stdio: 'ignore',
  });
  return repoDir;
}

function createTask(overrides: Partial<PairedTask> = {}): PairedTask {
  const workDir = overrides.work_dir ?? createWorkRepo();
  const now = '2026-12-06T00:00:00.000Z';
  const task: PairedTask = {
    id: 'flow-task',
    chat_jid: chatJid,
    group_folder: 'flow-room',
    work_dir: workDir,
    owner_service_id: 'claude',
    reviewer_service_id: 'codex-review',
    owner_agent_type: 'claude-code',
    reviewer_agent_type: 'codex',
    arbiter_agent_type: 'claude-code',
    title: null,
    source_ref: resolveCanonicalSourceRef(workDir),
    plan_notes: null,
    review_requested_at: null,
    round_trip_count: 0,
    status: 'active',
    arbiter_verdict: null,
    arbiter_requested_at: null,
    completion_reason: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
  createPairedTask(task);
  return task;
}

/** Records a role output the way delivery does, then applies its completion. */
function completeTurn(role: PairedRoomRole, summary: string): PairedTask {
  const taskId = 'flow-task';
  const current = getPairedTaskById(taskId)!;
  if (role === 'reviewer' && current.status === 'review_ready') {
    // Reviewer preparation claims the review before the reviewer runs.
    transitionPairedTaskStatus({
      taskId,
      currentStatus: 'review_ready',
      nextStatus: 'in_review',
      expectedUpdatedAt: current.updated_at,
      updatedAt: new Date(Date.parse(current.updated_at) + 1).toISOString(),
    });
  }
  insertPairedTurnOutput(
    taskId,
    getPairedTurnOutputs(taskId).length + 1,
    role,
    summary,
  );
  completePairedExecutionContext({
    taskId,
    role,
    status: 'succeeded',
    summary,
  });
  return getPairedTaskById(taskId)!;
}

function nextAction(task: PairedTask) {
  const last = getPairedTurnOutputs(task.id).at(-1);
  return resolveNextTurnAction({
    taskStatus: task.status,
    lastTurnOutputRole: last?.role ?? null,
    lastTurnOutputVerdict: last
      ? resolveStoredVisibleVerdict({
          verdict: last.verdict ?? null,
          outputText: last.output_text,
        })
      : null,
    ownerFailureCount: task.owner_failure_count,
  });
}

beforeEach(() => {
  _initTestDatabase();
  resetPairedFollowUpScheduleState();
});

describe('paired turn flow: human -> owner -> reviewer -> owner finalize', () => {
  it('runs the owner finalize exactly once after reviewer approval and then completes', () => {
    createTask();

    let task = completeTurn('owner', 'TASK_DONE\nimplemented');
    expect(task.status).toBe('review_ready');
    expect(task.round_trip_count).toBe(1);
    expect(nextAction(task)).toEqual({ kind: 'reviewer-turn' });

    task = completeTurn('reviewer', 'TASK_DONE\napproved');
    expect(task.status).toBe('merge_ready');
    expect(nextAction(task)).toEqual({ kind: 'finalize-owner-turn' });

    const enqueue = vi.fn();
    const schedule = () =>
      schedulePairedFollowUpOnce({
        chatJid,
        runId: 'finalize',
        task,
        intentKind: 'finalize-owner-turn',
        enqueue,
      });
    expect(schedule()).toBe(true);
    expect(schedule()).toBe(false);
    expect(enqueue).toHaveBeenCalledOnce();

    task = completeTurn('owner', 'TASK_DONE\nfinalized');
    expect(task).toMatchObject({
      status: 'completed',
      completion_reason: 'done',
    });
    expect(nextAction(task)).toEqual({ kind: 'none' });
  });

  it('returns a rejected review to the owner, then back to the reviewer', () => {
    createTask();

    let task = completeTurn('owner', 'TASK_DONE\nfirst attempt');
    expect(task.status).toBe('review_ready');

    task = completeTurn('reviewer', 'DONE_WITH_CONCERNS\nfix the edge case');
    expect(task.status).toBe('active');
    expect(nextAction(task)).toEqual({ kind: 'owner-follow-up' });

    fs.writeFileSync(path.join(task.work_dir, 'fix.txt'), 'edge case\n');
    task = completeTurn('owner', 'TASK_DONE\nfixed the edge case');
    expect(task.status).toBe('review_ready');
    expect(task.round_trip_count).toBe(2);
    expect(nextAction(task)).toEqual({ kind: 'reviewer-turn' });
  });

  it('re-reviews when the owner changes files after approval', () => {
    createTask();
    completeTurn('owner', 'TASK_DONE\nimplemented');
    let task = completeTurn('reviewer', 'TASK_DONE\napproved');
    expect(task.status).toBe('merge_ready');

    fs.writeFileSync(path.join(task.work_dir, 'late.txt'), 'late change\n');
    task = completeTurn('owner', 'TASK_DONE\nchanged after approval');
    expect(task.status).toBe('review_ready');
    expect(nextAction(task)).toEqual({ kind: 'reviewer-turn' });
  });
});

describe('paired turn flow: arbiter verdict routing', () => {
  it.each([
    ['PROCEED', 'review_ready', { kind: 'reviewer-turn' }],
    ['REVISE', 'active', { kind: 'owner-follow-up' }],
    ['RESET', 'active', { kind: 'owner-follow-up' }],
    ['ESCALATE', 'active', { kind: 'none' }],
  ] as const)(
    '%s moves the task to %s and hands the next turn to the matching role',
    (verdict, status, expectedNextAction) => {
      createTask({ status: 'in_arbitration', round_trip_count: 3 });

      const task = completeTurn('arbiter', `${verdict}\nreason`);

      expect(task.status).toBe(status);
      expect(task.round_trip_count).toBe(0);
      expect(task.arbiter_verdict).toBe(verdict.toLowerCase());
      expect(nextAction(task)).toEqual(expectedNextAction);
    },
  );
});

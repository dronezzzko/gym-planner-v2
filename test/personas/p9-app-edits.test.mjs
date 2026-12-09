// In-app edits that break a plan rule once adopted (DESIGN.md section 9 and [SYN 2.3.10]'s `validator` row; 13.3
// "ambiguous ones asked"): the run asks a `validator` question for the value, the recommended answer gives a token, and
// the write matches the answer. Each scenario builds P1's plan in its own account and makes one edit before week 2.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { activeSessions } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const spec = loadScript('p9-app-edits');
const base = loadScript(spec.base);

function scriptFor(name, scenario) {
  const script = structuredClone(base);
  script.persona = `${spec.persona}-${name}`;
  script.weeks = { ...script.weeks, count: scenario.week, missWeeks: [], edits: [scenario], proposals: [] };
  delete script.weeks.stall;
  return script;
}

for (const [name, scenario] of Object.entries(spec.scenarios)) {
  describe(`in-app edit: ${name}`, () => {
    test(`${name}: the run asks, the recommended answer is applied and written`, async () => {
      const run = await PersonaRun.start(scriptFor(name, scenario));
      try {
        await run.build();
        const before = structuredClone(run.plan);
        let last = null;
        for (let n = 1; n <= scenario.week; n += 1) last = await run.week(n);
        const asked = last.questions.filter((q) => q.kind === 'validator' && q.session === scenario.op.session);
        assert.ok(asked.length > 0, `a validator question for session ${scenario.op.session}: questions ${JSON.stringify(last.questions.map((q) => q.kind))}`);
        assert.ok(last.applied, 'the recommended answer leads to a token and a write');
        const session = scenario.op.session;
        const problems = [];
        for (const other of activeSessions(last.after).filter((s) => s.key !== session)) {
          const was = activeSessions(before).find((s) => s.key === other.key);
          const setsOf = (plan, s) => s.slots.map((slot) => plan.prescription.tracks[slot.trackId].rx.sets);
          if (JSON.stringify(setsOf(last.before, other)) !== JSON.stringify(setsOf(last.after, other)) && was) {
            const changed = last.after.changelog.filter((c) => c.scope?.slots?.some((k) => k.startsWith(other.key)) && !['LOAD_UP', 'REPS_UP', 'CALIBRATED', 'REBASED', 'LOAD_DOWN', 'RANGE_CHANGE', 'OPTION_APPLIED'].includes(c.kind));
            if (changed.length > 0) problems.push(`${other.key}: set counts changed by an edit made in ${session}: ${JSON.stringify(changed.map((c) => c.kind))}`);
          }
        }
        assertNoProblems(`${name}: other sessions keep their sets (6c: a slot holds no set count of its own)`, problems);
      } finally {
        await run.close();
      }
    });
  });
}

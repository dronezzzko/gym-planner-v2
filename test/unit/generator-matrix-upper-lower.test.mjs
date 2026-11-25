// The generator.md 6.16 profile matrix (test list items 36 and 39), upper/lower quarter: 336 of the 1,344 profiles,
// each checked against every invariant of checkPlanInvariants, and every ok plan assembled and passed by the shared
// validator. The matrix is split by plan type across four files so the runner runs the quarters in parallel.

import { MATRIX_6_16, registerProfiles } from './generator-harness.test.mjs';

registerProfiles('generator.md 6.16 matrix: upper_lower', MATRIX_6_16.filter((o) => o.planType === 'upper_lower'));

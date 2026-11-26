import { storeKeyFromInbox } from '../hevy/key.mjs';
import { warning } from './_output.mjs';

/**
 * `key-store [--replace]` (DESIGN.md 5.2, 11.6 "paste it here"): moves the key the skill wrote to
 * `.tmp/key-inbox.txt` into `.secrets/hevy.env`; the inbox is wiped and deleted on every outcome (4.2). The output
 * carries the masked key only. While `HEVY_API_KEY` is set, the engine keeps using it, not the stored key, because
 * `loadKey` reads the variable first (D-002), so the result warns `KEY_ENV_OVERRIDES`.
 * @param {{replace?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { stored, masked } = storeKeyFromInbox(ctx.paths, { replace: flags.replace === true });
  const envKey = ctx.env.HEVY_API_KEY;
  const warnings = [];
  if (typeof envKey === 'string' && envKey.trim() !== '') {
    warnings.push(
      warning(
        'KEY_ENV_OVERRIDES',
        'The key was stored, but HEVY_API_KEY is set, and the planner keeps using that variable instead of the stored ' +
          'key until it is unset.',
      ),
    );
  }
  return { data: { stored, masked }, warnings };
}

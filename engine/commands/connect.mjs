import { hevyError } from '../hevy/errors.mjs';
import { maskKey } from '../hevy/key.mjs';
import { writeAccount } from './_hevy.mjs';
import { warning } from './_output.mjs';

/**
 * `connect` (DESIGN.md 5.2): checks the key against Hevy with one `GET /v1/user/info` and caches the account's units
 * and Pro status in `.cache/hevy/user.json` (never a user name, name, URL or id), after removing a key inbox an
 * interrupted session left behind. `HEVY_NOT_PRO` is a warning; so is `KEY_ENV_OVERRIDES` when the key in use comes
 * from `HEVY_API_KEY` while `.secrets/hevy.env` also holds a key, so a stored key never goes unused without notice.
 * Errors: the base-URL refusals and `HEVY_NO_KEY` (with `details.keyProblem`) before any request, and the client's
 * `HEVY_*` errors, each with `details.localOnlyAvailable`.
 * @param {Record<string, string | true>} _flags none
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(_flags, ctx) {
  const inbox = ctx.wipeInbox();
  const client = ctx.hevy();
  const key = ctx.loadKey();
  const account = await client.getUserInfo();
  writeAccount(ctx.paths, account, ctx.now());
  const warnings = inbox.warning === null ? [] : [inbox.warning];
  if (account.isPro !== true) {
    warnings.push(warning('HEVY_NOT_PRO', hevyError('HEVY_NOT_PRO').message, { localOnlyAvailable: true }));
  }
  if (key.source === 'env' && ctx.loadKey({ env: {} }).key !== null) {
    warnings.push(
      warning(
        'KEY_ENV_OVERRIDES',
        'The planner is using the key in HEVY_API_KEY, not the one stored in .secrets/hevy.env; unset the variable ' +
          'to use the stored key.',
      ),
    );
  }
  return {
    data: {
      mode: 'online',
      account: { weightUnit: account.weightUnit, distanceUnit: account.distanceUnit, isPro: account.isPro },
      key: { source: key.source, masked: maskKey(key.key) },
      staleKeyInboxRemoved: inbox.removed,
    },
    warnings,
  };
}

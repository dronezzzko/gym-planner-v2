import { createKeyFile } from '../hevy/key.mjs';

/**
 * `key-file` (DESIGN.md 5.2, 11.6 "store it yourself"): creates the `.secrets/hevy.env` template for the user to fill
 * in, never overwriting an existing file, after removing a key inbox an interrupted session left behind.
 * @param {Record<string, string | true>} _flags none
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(_flags, ctx) {
  const inbox = ctx.wipeInbox();
  const { created, path } = createKeyFile(ctx.paths);
  return {
    data: { created, path, staleKeyInboxRemoved: inbox.removed },
    warnings: inbox.warning === null ? [] : [inbox.warning],
  };
}

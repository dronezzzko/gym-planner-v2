/**
 * `taxonomy-terms --kind tags|muscles|patterns|items|focus` (DESIGN.md 5.2): the taxonomy's labels for mapping the
 * user's words to ids, in taxonomy order: `{terms: [{id, label, group?}]}`, `group` being a movement tag's joint
 * region, a muscle's display region or an item's group (patterns carry none). Item terms also carry the item's
 * `status` (`always`, `household`, `standard` or `varies`, [TAX 2.3]), because the interview must know what a location
 * already assumes: a commercial gym assumes every `always`, `household` and `standard` item (its preset's statuses), so
 * only a `varies` item is an extra the user confirms and a `standard` item they lack is one they exclude (Stage 6
 * P5C-01). `--kind focus` gives one term per focus alias, `{id: words[0], label: words[0], words, muscles,
 * preferEmphasis}`: alias words are unique ([TAX T1] 3), so the first word is a stable id. Nothing else of the
 * taxonomy is printed.
 * @param {{kind: 'tags' | 'muscles' | 'patterns' | 'items' | 'focus'}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const taxonomy = ctx.taxonomy();
  return { data: { terms: TERMS[flags.kind](taxonomy) } };
}

const TERMS = Object.freeze({
  tags: (t) => listOf(t.movementTags).map((x) => labelled(x, x.region)),
  muscles: (t) => listOf(t.muscles).map((x) => labelled(x, x.region)),
  patterns: (t) => listOf(t.patterns).map((x) => labelled(x)),
  items: (t) => listOf(t.items).map((x) => withStatus(labelled(x, x.group), x.status)),
  focus: (t) =>
    listOf(t.focusAliases).map((alias) => {
      const words = listOf(alias.words).filter((w) => typeof w === 'string');
      return {
        id: words[0],
        label: words[0],
        words,
        muscles: listOf(alias.muscles),
        preferEmphasis: listOf(alias.preferEmphasis),
      };
    }),
});

function labelled(x, group) {
  const term = { id: x.id, label: x.label };
  if (typeof group === 'string' && group !== '') term.group = group;
  return term;
}

function withStatus(term, status) {
  if (typeof status === 'string' && status !== '') term.status = status;
  return term;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

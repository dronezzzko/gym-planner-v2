# Evidence registry

`registry.json` lists every research and expert source the project relies on, the specific claims taken from each,
and whether an independent verifier confirmed them. The exercise database (BRIEF §5) and the coaching rules file
(BRIEF §6) cite its ids. Version 1.0.0 was generated on 2026-11-21 by merging the 24 research units of the Stage 2
evidence track; each unit's sources were checked by a separate verifier that did not find them (`verify:<unit>`).

## Rules for using it

- Only `verified` claims may back a top-tier or upper-tier exercise rating, an injury caution or a recommendation
  attributed to a named person. `unverified` and `refuted` claims are kept as a record and support nothing.
- A named attribution needs a verified claim from a source whose `expert` field names that person, and the source
  `url` must show where they said it. Otherwise cite the research principle and call it general evidence-based
  practice (BRIEF §3, DECISIONS D-017).
- Read `status_note` before reusing a claim's wording. Verifiers sometimes confirm a claim while recording a
  narrower wording, a corrected locator or a caveat there; the note wins over the claim text.
- When sources disagree, the higher evidence level wins and the other view stays in `dissent`.
- Cite a claim id (`SRC-wolf-2023#1`) when a statement rests on that claim, and a source id when citing the source
  as a whole.

## Top-level fields

| Field | Meaning |
| --- | --- |
| `registry_version` | Semantic version of this file. Suggested: patch for corrections, minor for added sources or claims, major for format changes. |
| `generated` | Date this version was written (YYYY-MM-DD). |
| `policy` | One-paragraph summary of the evidence policy: the BRIEF §3 hierarchy and what a verified claim may back. |
| `applies_to_vocabulary` | The closed list of tags allowed in a claim's `applies_to` (see below). |
| `sources` | One entry per distinct source, sorted by `id`. |

## Source fields

| Field | Meaning |
| --- | --- |
| `id` | Stable id `SRC-<first author surname>-<year>[-<suffix>]`, lowercase with hyphens. A suffix separates sources with the same author and year (`SRC-grgic-2018-rest`, `SRC-grgic-2018-frequency`). Third-party reports of an expert's views mostly use the site name (`SRC-fitnessvolt-2024-chest`). |
| `citation` | Full citation as checked by the verifier (Vancouver style for papers; `Name. Title. Site. Date.` for web pages and videos). |
| `url` | Where the source can be opened: a DOI link, PubMed or PMC page, article page or video watch page. |
| `doi` | DOI without the `https://doi.org/` prefix, or `null` (web pages and some journals have none). |
| `type` | Study or document type (list below). |
| `evidence_level` | 1 to 4 on the BRIEF §3 hierarchy (below). It reflects the evidence the source rests on, so a meta-analysis of acute studies is level 3. |
| `preprint` | `true` for a preprint that has not been peer reviewed. Always state this when citing it. |
| `expert` | One of `Eric Helms`, `Layne Norton`, `Jeff Nippard`, `Jeff Cavaliere` when a research unit recorded the source as that expert's own statement (their article, video, podcast or a paper they wrote or co-wrote); otherwise `null`. Coaches outside the four (for example Bret Contreras or Andy Morgan) and most third-party reports have `null`. |
| `access` | What the finder could read: `full-text`, `abstract-only`, `page-text` (a web page) or `video-description` (a video's public watch page: title, description, chapters). For merged sources it is the most complete access any unit had. |
| `found_in_units` | The research units that recorded the source, sorted. |
| `verification.checked_by` | Verifiers that checked the source and its claims, as `verify:<unit>`. |
| `verification.checked_on` | Date of the checks (YYYY-MM-DD). |
| `verification.opened` | URLs the verifiers recorded as opened: the evidence that the source was opened. |
| `verification.notes` | Per verifier: whether the citation, type, evidence level and preprint flag were confirmed or corrected (with the verifier's reason), plus merge notes (raw ids that were merged, other URLs the units used, which unit set `expert`). |
| `claims` | The claims taken from this source, in ascending id order. |

## Claim fields

| Field | Meaning |
| --- | --- |
| `id` | `<source id>#<n>`, unique across the registry. Never reuse or renumber a published id. |
| `claim` | What the source supports, summarised in the finder's own words. |
| `locator` | Where in the source to find it (section, table, figure, paragraph, timestamp or chapter). |
| `quote` | A short verbatim excerpt of at most 25 words that anchors the claim, or `null`. |
| `confidence` | `high`, `moderate` or `low`: how strongly the source supports the claim, given its design, size and directness. A verifier's confidence correction has already been applied (the note says so). |
| `applies_to` | Tags from `applies_to_vocabulary` naming the rules or database fields the claim can support. |
| `dissent` | A recorded disagreement (another source or expert view, or a limitation that cuts the other way), or `null`. |
| `status` | `verified`, `unverified` or `refuted` (below). |
| `status_note` | Starts with the verifier label (`verify:<unit>:`; a renumbered claim shows its raw id as `(raw id ...)`), then what the verifier checked and found. |

## Status values

| Status | Meaning |
| --- | --- |
| `verified` | A verifier that did not find the source opened it and confirmed this specific claim at the locator. |
| `unverified` | Not confirmed: the passage could not be reached, the support was indirect, or an expert statement could not be found in the expert's own words (title, description or chapters of a video, or the expert's own article, paper, post or show notes). A claim with no check is also `unverified`. |
| `refuted` | The verifier found that the source does not support the claim as written (for example a wrong number or study count, a dropped scope qualifier, or an overstated or unsupported part). Kept only as a record. |

If two checks of the same claim disagree, the stricter status wins (`refuted` over `unverified` over `verified`).

## Evidence levels

| Level | Meaning (BRIEF §3) | Typical types |
| --- | --- | --- |
| 1 | Systematic reviews, meta-analyses and position stands built on longitudinal training studies | `meta-analysis`, `systematic-review`, `position-stand`, most `guideline`, some `consensus` |
| 2 | Individual controlled trials | `rct`, `controlled-trial` |
| 3 | Acute, EMG, mechanistic and observational studies, and reviews whose included studies are of that kind | `acute-study`, `emg-study`, `mechanistic`, `cohort`, most `cross-sectional`, and a `systematic-review` or `meta-analysis` of such studies |
| 4 | Expert opinion | `expert-article`, `expert-video`, `expert-podcast`, `narrative-review`, most `consensus`, `qualitative-study`, most `other` |

The level is set per source and checked by the verifier, so a few sources sit outside the typical column; for
example the scoping review `SRC-bell-2020` was corrected to level 2.

## Source types

| Type | Sources | Meaning |
| --- | ---: | --- |
| `meta-analysis` | 79 | Systematic review with pooled statistics |
| `systematic-review` | 34 | Systematic search and appraisal without pooling |
| `scoping-review` | 1 | Systematic search that maps the literature without critical appraisal or pooled synthesis |
| `position-stand` | 9 | An organisation's official recommendations (for example ACSM) |
| `guideline` | 6 | Clinical or public-health guideline from a health body |
| `consensus` | 7 | Expert-panel consensus statement |
| `rct` | 78 | Randomised controlled trial (between or within participants) |
| `controlled-trial` | 22 | Controlled training trial whose allocation is not reported as randomised |
| `cohort` | 6 | Prospective or retrospective cohort, or single-group pre/post study |
| `cross-sectional` | 25 | Survey or one-time observational comparison |
| `acute-study` | 62 | Single-session or short-term experiment (performance, perception, RIR accuracy) |
| `emg-study` | 14 | Electromyography study |
| `mechanistic` | 4 | Physiology or biomechanics mechanism study |
| `qualitative-study` | 1 | Interviews or another qualitative design |
| `narrative-review` | 24 | Non-systematic review or commentary in a journal |
| `expert-article` | 32 | Article or blog post by a named expert or coach |
| `expert-video` | 26 | Video by a named expert or coach, read from its public watch page only |
| `expert-podcast` | 6 | Podcast episode page or show notes |
| `other` | 28 | Anything else, for example third-party reports of an expert's views, forms (PAR-Q+), perspective pieces, injury-surveillance analyses and multi-method papers |

## applies_to vocabulary

| Tag | What the claim can support |
| --- | --- |
| `premise.priorities` | The §1 priority order and adherence first: any sensible training beats none |
| `premise.injury_resilience` | The §5 working premise that injuries come mostly from load management, plus injury rates in lifting |
| `rules.volume` | §6 Volume: weekly hard sets per muscle, fractional counting, dose-response |
| `rules.frequency` | §6 Frequency: sessions per muscle per week |
| `rules.load_reps` | §6 Load and reps: %1RM and rep ranges by goal |
| `rules.effort` | §6 Effort: proximity to failure, RIR targets |
| `rules.rest` | §6 Rest: rest intervals between sets |
| `rules.supersets` | §6 Rest: supersets and other time-saving set structures |
| `rules.order_warmup` | §6 Order and warm-up: exercise order and warm-up sets |
| `rules.balance` | §6 Balance: push and pull, knee and hip, neglected areas (rear delts, upper back, hamstrings, calves, trunk) |
| `rules.focus` | §6 Focus: muscle or lift specialisation |
| `rules.progression` | §6 Progression: double progression, load steps, linear and autoregulated loading |
| `rules.recovery_deload` | §6 Recovery: planned and reactive easy weeks, tapering |
| `rules.layoff` | §6 Recovery: detraining and how to restart after a break |
| `rules.experience` | §6 Experience: beginner, intermediate and advanced differences |
| `rules.goal_mass` | §6 Goals: hypertrophy |
| `rules.goal_strength` | §6 Goals: maximal strength |
| `rules.goal_lean` | §6 Goals: keeping muscle while losing fat |
| `rules.time_budget` | §6 Time budget: session duration and time-efficient training |
| `rules.full_body` | §6 Full body every session: covering the whole body per session |
| `rules.injuries_pain` | §6 Injuries and the §10 pain rule: training around pain without diagnosing or prescribing rehab |
| `rules.screening_safety` | §7 health screen and §10 safety: red flags, medical clearance |
| `rules.special_populations` | Adjustments for groups such as older adults, young people and pregnancy |
| `rules.strength_estimation` | §7 starting weights: estimating current strength (e1RM, RIR and RPE accuracy) from logged sets |
| `rules.starting_load` | §7 starting weights: turning an estimate into a conservative first-week load |
| `db.tier_hypertrophy` | §5 Rating: hypertrophy tier and its rationale |
| `db.tier_strength` | §5 Rating: strength tier and its rationale |
| `db.long_length` | §5 Anatomy: loading the target muscle at long lengths |
| `db.joint_profile` | §5 Joint profile: stress per joint region |
| `db.cautions` | §5 Joint profile: cautions for common complaints |
| `db.swaps` | §5 Swaps: substitutes and their reasons |
| `db.cues_rom` | §5 Coaching: setup, execution cues and the range-of-motion standard |
| `db.stability_skill` | §5 Practicalities: stability and skill demand |
| `db.fatigue_cost` | §5 Practicalities: systemic fatigue cost and whether failure is low-risk |
| `db.selection_principles` | §5 General exercise-selection principles (variation, machines versus free weights, anatomy) |

Add a tag only by adding it to `applies_to_vocabulary` and to this table in the same change.

## How to add a source

1. **Open it yourself.** Read the full text where you can, otherwise the abstract. For a video, read only the
   public watch page (title, description, chapters); do not extract transcripts (D-017). Take exact citation details
   from PubMed, Europe PMC or Crossref, not from memory.
2. **Check that it is not already here.** Search by DOI (case-insensitive), then by URL, then by title and year. If
   it exists, add your claims to that entry and your label to `found_in_units` instead of creating a second one.
3. **Add the source** with the fields above. Pick a new id that is not in use, and set `type`, `evidence_level` and
   `preprint` from the source itself. Fill `expert` only if the source is one of the four experts' own words.
4. **Add the claims as `unverified`.** Use ids that continue after the highest existing number for that source. Write
   the claim in your own words, give a locator precise enough to find the passage, keep any quote to 25 words or
   fewer, and set `confidence`, `applies_to` (from the vocabulary only) and `dissent`. Set `status_note` to
   `Not yet verified.` and set `verification` to
   `{"checked_by": [], "checked_on": null, "opened": [], "notes": ""}` until the check is done.
5. **Have someone else verify it.** A person or agent who did not find the source opens it and checks the citation,
   type, evidence level, preprint flag and every claim. They set each claim's `status` and write a `status_note`
   that starts with their label (`verify:<label>:`) and says what they checked. They also add their label to
   `verification.checked_by`, set `checked_on`, list the URLs they opened in `verification.opened` and record
   confirmations or corrections in `verification.notes`. Never mark your own claims verified.
6. **Keep the file canonical and consistent:** sources sorted by id, claims in ascending id order, 2-space JSON with a
   trailing newline, and a bumped `registry_version`. Before committing, check that:
   - the JSON parses;
   - source ids and claim ids are unique, and each claim id is `<source id>#<n>`;
   - every `status` is `verified`, `unverified` or `refuted`, and every `confidence` is `high`, `moderate` or `low`;
   - every `evidence_level` is 1 to 4, `preprint` is a boolean, and `type` and `access` come from the lists above;
   - every `applies_to` tag is in `applies_to_vocabulary`;
   - every source has a URL, and every source with `expert` set names one of the four experts;
   - no quote is longer than 25 words.

## How version 1.0.0 was built

- The 24 units recorded 512 source entries and 1,208 claims. Entries were merged into one source when they shared a
  DOI (case-insensitive), a normalised URL, or a normalised title plus year; two different DOIs were never merged
  (for example the two parts of Mujika 2000 stay separate, as do a preprint and its published version).
- The clearest id was kept. Where one id had been used for two different sources it was split with a descriptive
  suffix (`SRC-grgic-2022-failure` and `SRC-grgic-2022-detraining`, `SRC-kassiano-2026-squat` and
  `SRC-kassiano-2026-overload`, `SRC-nippard-2022-deload` and `SRC-nippard-2022-muscle-loss`, `SRC-nippard-2024-sets`
  and `SRC-fitnessvolt-2024-rep-ranges`, `SRC-grgic-2018-rest`, `SRC-schoenfeld-2019-volume` and
  `SRC-schoenfeld-2019-setvolume`). `verification.notes` lists the raw ids each source absorbed.
- Verifier corrections were applied: 9 citations, 8 types, 9 evidence levels and 32 claim confidence levels.
  When the units' citations of one source differed only in detail, the corrected or most complete confirmed variant
  was used.
- Claim ids were renumbered only where needed to keep them unique and prefixed by their source id (229 claims); each
  renumbered claim's `status_note` shows its raw id. Claim text, locators, quotes, tags and dissent are unchanged.

## Changelog

- 1.1.0 (2026-11-24): added the addendum units `bodyweight-fractions` and `lift-ratios` under the 1.0.0 merge rules:
  48 new sources (16 and 32) with 65 claims (62 verified, 1 unverified, 2 refuted). No source matched an existing
  entry, the verifiers made no corrections, and no existing source or claim changed.
- 1.2.0 (2026-11-26): added one claim to an existing source: `SRC-saeterbakken-2013-shoulder#2`, the EMG results
  of seated versus standing and barbell versus dumbbell shoulder presses at 80% of 1RM, read from the PubMed
  abstract. It is `unverified` until a verifier that did not find it checks it. The Stage 4 push-vertical database
  review asked for it (finding B3-PV5-01), so that source's `found_in_units` gains `stage4d-push-vertical`. No other
  source or claim changed.

## Current counts (version 1.2.0)

| Measure | Count |
| --- | ---: |
| Sources | 464 (64 recorded by more than one unit) |
| Claims | 1,274 |
| Verified claims | 1,210 |
| Unverified claims | 43 |
| Refuted claims | 21 |
| Preprint sources | 7 |

| Evidence level | Sources |
| --- | ---: |
| 1 | 98 |
| 2 | 101 |
| 3 | 143 |
| 4 | 122 |

Named-expert claims are claims whose source has `expert` set. This includes papers an expert co-wrote that a unit
recorded for that expert's views. All 19 expert-tagged sources that have a DOI list that expert as an author in
their Crossref records (checked 2026-11-21).

| Expert | Sources | Verified | Unverified | Refuted |
| --- | ---: | ---: | ---: | ---: |
| Eric Helms | 21 | 108 | 4 | 3 |
| Jeff Nippard | 25 | 74 | 3 | 0 |
| Layne Norton | 14 | 45 | 5 | 2 |
| Jeff Cavaliere | 23 | 45 | 0 | 0 |
| **All four** | **83** | **272** | **12** | **5** |

The six anchor sources named in BRIEF §3 are present and verified: `SRC-currier-2026` (ACSM 2026 position stand),
`SRC-pelland-2026` (Pelland et al., published) with its preprint `SRC-pelland-2024`, `SRC-robinson-2024`,
`SRC-singer-2024`, `SRC-wolf-2023` and `SRC-keogh-2017`.

## Known caveats

- Third-party reports of the experts' views mostly have `expert: null` (for example the Fitness Volt, Generation Iron,
  HackMD and BarBend reports of Jeff Nippard's exercise rankings), and their claims are unverified. Three carry an
  expert's name: `SRC-fitnessvolt-2024-rep-ranges`, `SRC-helms-2024-boostcamp` and
  `SRC-norton-2024-spinal-loading`. Only `SRC-norton-2024-spinal-loading#2` is verified, from Norton's direct quotes
  in the article and his own words in `SRC-norton-2024-foundmyfitness`. Cite the FoundMyFitness source for that
  attribution.
- `SRC-huang-2025` has a disputed page range (Crossref gives 281-290; PubMed and PMC give 360-369). Cite it by DOI.

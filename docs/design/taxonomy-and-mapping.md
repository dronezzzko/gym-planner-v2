# Taxonomy and Hevy mapping

Design for the hard question `taxonomy-and-mapping`: the fine-grained muscles, movement patterns and equipment that the exercise database, the coaching rules and the validators share, how they map onto Hevy's coarse catalog, and the exact §5 coverage rule. Final version of 2026-11-21, synthesised by the judge from two independent drafts (anatomy-first and rules-first); Appendix B gives the provenance and the errors corrected.

Read for this design: `docs/BUILD-RULES.md`; `docs/BRIEF.md` §1, §2, §5 to §7, §11, §12; `docs/PLATFORM-FACTS.md` section 2, rows H-EX-1 to H-EX-7 and H-LM-2 to H-LM-5, sections 4.3 and 4.4; `docs/HEVY-API.md` (MuscleGroup, EquipmentCategory, CustomExerciseType); `docs/DECISIONS.md` D-001 to D-017; the §5, §6, §7 and §11 rows of `docs/REQUIREMENTS.md`; the final sibling designs `docs/design/strength-and-starting-load.md` (load classes, default grids, the entry fields it reads) and `docs/design/progression-and-versions.md`. Catalog facts come from the built-in entries (`is_custom: false`) of `.cache/live/2026-11-20/exercise-templates.json`, the field shapes in `.cache/live/2026-11-20/profile-summary.json`, and Hevy's public web-library snapshot `.cache/platform/templates-hevy-webapp-library-slim.json` (archived flags). No Hevy call was made and no owner data appears here; template ids and titles are Hevy's public built-ins (D-010). Every number in section 6 was computed with `node` by a scratch reference implementation (Appendix A).

## 1. Decision summary

1. **Two grains.** 19 **fine muscles** are the counting units: Hevy's 17 anatomical muscle groups with `shoulders` split into front, side and rear delts. Lats, upper back (middle and lower trapezius, rhomboids) and upper traps stay separate, as Hevy already keeps them. Biceps and brachialis share one counter, and so do abs and obliques. Chest regions, triceps long head, brachialis, obliques, rectus femoris and soleus are 6 **emphasis tags**: they steer exercise selection and never count volume. Hip flexors, rotator cuff, serratus and tibialis are not tracked, because no rule reads them and Hevy has no built-in for the last three.
2. **12 major muscles**: chest, side_delts, rear_delts, lats, upper_back, biceps, triceps, abs, glutes, quads, hamstrings and calves. These are exactly the muscles a §6 rule names: the prime movers of the four full-body slots, the full-body rotation (shoulders, arms, calves, trunk) and the commonly neglected areas. The 7 minor muscles (front_delts, traps, forearms, erectors, abductors, adductors, neck) are counted, reported and coverage-checked. A focus on a minor muscle promotes it to major for that profile.
3. **27 movement patterns**, one per entry: 8 compound patterns (horizontal and vertical push and pull, `squat`, `single_leg`, `hinge` (which also takes every back extension) and `bridge`), `carry` (loaded carries and sled work), 3 trunk patterns (flexion, rotation and side bend, bracing) and 15 isolation patterns named by joint action. Each pattern has a balance side, compound patterns have a full-body slot, and each pattern lists the muscles allowed as a primary. Laterality is a separate boolean (`unilateral`).
4. **Volume** is counted as fractional hard sets per fine muscle (a primary counts 1 and a secondary 0.5; the values live in the rules file). Warm-up and blank sets never count. A session carries a rational times-per-week, so rotations stay exact. Every roll-up (region, Hevy group) takes the largest credit inside the group for each set, so one set never counts twice toward a group.
5. **Balance** counts working sets by the pattern's side (push or pull, knee or hip), never muscle credit. The tolerance is asymmetric and settled in integers: push may exceed pull by 25 % or 2 sets, while pull may reach twice push, and knee and hip work the same way. A failing check becomes `waived` when the profile restricts a pattern on the deficient side.
6. **History fallback.** An exercise that is not in the database is credited from Hevy's groups. The primary group goes to its fine muscle at 1 and each secondary at 0.5. `shoulders` goes to a `delts_unspecified` bucket and is never guessed into a head. `full_body`, `other` or an unknown value goes to `unattributed`, while `cardio` and Hevy's "Warm Up" template are excluded. A user-confirmed override per template replaces the fallback.
7. **Equipment.** Each entry has one of 11 classes, used for coverage and swaps. Availability uses 62 items in requirement clauses. Hevy's 9-value `equipment` is kept only as a cross-check: Hevy files all 40 cable and 11 Smith built-ins, and even pull-ups, as `machine`. The location presets are commercial gym (standard items, plus "varies" items once confirmed), home gym and limited equipment (household items plus the listed ones).
8. **Load steps.** Each entry has a **load class** (`barbell`, `ez_bar`, `plate_loaded`, `dumbbell`, `kettlebell`, `machine`, `added_load`, `assistance`, `plate_held`, `none`), taken from the read-side type first (D-015) and the equipment class second. The smallest step is one step of that class's grid: the interview's answers, or else the strength design's default grids (its table 3.1), which this design does not redefine.
9. **Mapping.** An entry carries a built-in template id, the exact title, the read-side type, Hevy's metadata snapshot, the verification date and optional archived-id aliases. The build-time check has two modes: a consistency mode that needs no catalog (fresh clone, §12.1) and a catalog mode that runs on the maintainer's machine. At run time an entry resolves by id, then by a user link, then by exact title (NFC, trimmed, case-sensitive; built-ins before custom templates). A type mismatch, ambiguity or miss makes the entry unavailable.
10. **Coverage rule.** It has 46 units: the 19 fine muscles and the 27 patterns. Each unit needs at least 3 active resolved entries in at least 2 classes, among them a low-skill joint-friendly entry and a minimal-kit entry. Two scope checks require an entry in each of the brief's 8 equipment classes and at each skill level. I checked satisfiability from built-ins alone: all 46 units pass (Appendix A).
11. **The minimal kit** is a floor, a wall, a household surface (chair, step or bench), a foot anchor, resistance bands and one pair of dumbbells. A no-weights variant is reported as an advisory column, because Hevy has no weight-free built-in for 6 units.

## 2. Algorithm

### 2.1 Fine muscles

| Id | Label | Covers | Hevy group | Role | Volume tier | Region |
| --- | --- | --- | --- | --- | --- | --- |
| `chest` | Chest | pectoralis major (clavicular and sternal heads), pectoralis minor | chest | major | large | chest |
| `front_delts` | Front delts | anterior deltoid | shoulders | minor | small | shoulders |
| `side_delts` | Side delts | lateral deltoid | shoulders | major | small | shoulders |
| `rear_delts` | Rear delts | posterior deltoid | shoulders | major | small | shoulders |
| `lats` | Lats | latissimus dorsi, teres major | lats | major | large | back |
| `upper_back` | Upper back | middle and lower trapezius, rhomboids | upper_back | major | large | back |
| `traps` | Upper traps | upper trapezius, levator scapulae | traps | minor | small | back |
| `biceps` | Biceps (elbow flexors) | biceps brachii, brachialis | biceps | major | small | arms |
| `triceps` | Triceps | triceps brachii, all heads | triceps | major | small | arms |
| `forearms` | Forearms and grip | wrist and finger flexors and extensors, brachioradialis | forearms | minor | small | arms |
| `abs` | Abs (abdominal wall) | rectus abdominis, obliques, transversus abdominis | abdominals | major | small | trunk |
| `erectors` | Spinal erectors | erector spinae, multifidus, quadratus lumborum | lower_back | minor | small | trunk |
| `glutes` | Glutes | gluteus maximus | glutes | major | large | hips |
| `abductors` | Hip abductors | gluteus medius and minimus, tensor fasciae latae | abductors | minor | small | hips |
| `adductors` | Hip adductors | adductor magnus, longus and brevis, gracilis, pectineus | adductors | minor | small | hips |
| `quads` | Quadriceps | vasti, rectus femoris | quadriceps | major | large | thighs |
| `hamstrings` | Hamstrings | semitendinosus, semimembranosus, biceps femoris | hamstrings | major | large | thighs |
| `calves` | Calves | gastrocnemius, soleus | calves | major | small | calves |
| `neck` | Neck | neck flexors, extensors and lateral flexors | neck | minor | small | neck |

**Each of Hevy's 17 anatomical groups is the parent of at least one fine muscle**, and only `shoulders` has more than one. So the custom-template projection (T13) and the Hevy-group roll-up are total functions, and covering every fine muscle covers every Hevy group (T11). Hevy's other three values (`cardio`, `full_body`, `other`) parent nothing.

**Grain decisions for the question's candidates.**

| Candidate | Decision | Reason |
| --- | --- | --- |
| Front, side, rear delts | three counters | §5 names them; rear delts are a neglected area; side delts carry the full-body "shoulders" rotation; a press must never count as side- or rear-delt work |
| Lats versus upper back; traps and rhomboids | `lats`, `upper_back` (middle and lower trapezius plus rhomboids), `traps` (upper) | §5 names lats versus upper back; upper back is a neglected area; shrugs must not satisfy it; Hevy already has the three groups |
| Chest regions | one counter, emphasis tag `chest_upper` | no counting, balance or validator rule reads a region; an "upper chest" wish is a chest focus plus a preference for tagged entries |
| Biceps, brachialis | one counter `biceps`, emphasis tag `brachialis` | no rule separates them; Hevy files hammer and reverse curls under biceps; a separate counter would credit hammer curls 0.5 toward an arms focus |
| Triceps heads | one counter, emphasis tag `triceps_long_head` | every head extends the elbow; overhead work is a selection preference |
| Quads, hamstrings, glutes | three majors | knee/hip balance, full-body slots, neglected hamstrings |
| Adductors, abductors | two minors | Hevy groups (the fallback needs targets); coverage-checked; a "glutes" focus includes abductors |
| Calves | one major, emphasis tag `soleus` | neglected area and full-body rotation; seated work is a preference |
| Abs, obliques | one counter `abs`, emphasis tag `obliques` | the trunk is one neglected area; Hevy has one `abdominals` group, so a split would force the fallback to guess |
| Spinal erectors, forearms, neck | minors | Hevy groups; coverage-checked; no §6 rule requires them |
| Hip flexors, rotator cuff, serratus, tibialis | not tracked | no rule reads them; the built-in catalog has no external-rotation, tibialis or serratus (protraction) template (title searches: only "Torso Rotation", an abdominals template, matches "rotation"; only "Scapular Pull Ups", an upper-back depression exercise, matches "scapula") |

**Emphasis tags** (closed list; each belongs to one fine muscle and may be set only when that muscle is a primary of the entry): `chest_upper` (chest), `triceps_long_head` (triceps), `brachialis` (biceps), `obliques` (abs), `rectus_femoris` (quads), `soleus` (calves). Readers: the focus aliases' `preferEmphasis` and the generator's shortlist variety. They never change a count.

**Major rule.** A muscle is major when a §6 rule names it: the prime movers of the four full-body slots (chest; lats and upper_back; quads; glutes and hamstrings), the full-body rotation (side and rear delts, biceps and triceps, calves, trunk = abs) and the neglected areas (rear delts, upper back, hamstrings, calves, trunk). That gives 12. Front delts are minor: no §6 rule names them, and pressing, which loads them, is required by the full-body push slot and by push/pull balance in every plan that pulls. Major muscles get the zero check, the band check, the twice-a-week frequency warning and the full-body pair check (T10). Minor muscles get only reporting and coverage, unless a focus promotes them.

**Volume tier.** `large` covers the six prime movers of the fundamental compound patterns: chest, lats, upper_back, quads, glutes and hamstrings. Every other muscle is `small`. The rules file reads it to scale band floors (T10; evidence-dependent), and `DESIGN.md` 6a reads it for an entry's **rep class**: an isolation or trunk entry whose primary muscles are all `small` is small isolation, whose rep range may reach 30 (§6 "up to 30 for small isolation exercises"); every other entry, compounds and carries included, is capped at 15.

**Neglected groups (§6 Balance).** `rear_delts` {rear_delts}, `upper_back` {upper_back}, `hamstrings` {hamstrings}, `calves` {calves}, `trunk` {abs}. Direct work means sets in which a member is a primary muscle.

**Regions (display roll-up).** chest {chest}; shoulders {front_delts, side_delts, rear_delts, bucket delts_unspecified}; back {lats, upper_back, traps}; arms {biceps, triceps, forearms}; trunk {abs, erectors}; hips {glutes, abductors, adductors}; thighs {quads, hamstrings}; calves {calves}; neck {neck}. The regions partition the muscles.

**Full-body rotation groups** (§6 "remaining slots rotating through shoulders, arms, calves and trunk"): shoulders {side_delts, rear_delts}; arms {biceps, triceps}; calves {calves}; trunk {abs}.

**Focus aliases** (interview words to muscles; a performance focus names a lift family, never muscles): chest → chest; upper chest → chest, prefer `chest_upper`; shoulders or delts → side_delts, rear_delts; back → lats, upper_back; lats → lats; upper back → upper_back; traps → traps; arms → biceps, triceps; biceps → biceps; triceps → triceps; forearms or grip → forearms; legs → quads, hamstrings, glutes, calves; quads, hamstrings, calves → themselves; glutes → glutes, abductors; inner thighs → adductors; abs or core → abs; obliques → abs, prefer `obliques`; lower back → erectors; neck → neck.

### 2.2 Movement patterns

| Id | Label | Kind | Side | Full-body slot | Allowed primary | Typical members |
| --- | --- | --- | --- | --- | --- | --- |
| `push_horizontal` | Horizontal push | compound | push | upper_push | chest, triceps, front_delts | bench press (flat, decline, incline up to 45°), push-up, chest press, dips |
| `push_vertical` | Vertical push | compound | push | upper_push | front_delts, side_delts, triceps | overhead and machine shoulder press, pike push-up, landmine press steeper than 45° |
| `pull_horizontal` | Horizontal pull | compound | pull | upper_pull | upper_back, lats, rear_delts | barbell, dumbbell, cable, machine, chest-supported, inverted and suspension rows |
| `pull_vertical` | Vertical pull | compound | pull | upper_pull | lats, upper_back, biceps | pull-ups, chin-ups, pulldowns, assisted pull-ups |
| `squat` | Squat (bilateral, knee-dominant) | compound | knee | knee_dominant | quads, glutes, adductors | back, front, goblet, Smith, hack and belt squats, leg press |
| `single_leg` | Single-leg (unilateral, knee-dominant) | compound | knee | knee_dominant | quads, glutes, adductors | split and Bulgarian split squats, lunges, step-ups, pistols, lateral lunges, single-leg press |
| `hinge` | Hip hinge and back extension | compound | hip | hip_dominant | hamstrings, glutes, erectors, adductors | deadlifts, Romanian deadlifts (single-leg too), good mornings, pull-throughs, kettlebell swings, 45° and 90° back extensions, supermans, back-extension machine |
| `bridge` | Bridge and hip thrust | compound | hip | hip_dominant | glutes, hamstrings | hip thrusts, glute bridges (single-leg too), frog pumps |
| `carry` | Loaded carry and sled | carry | none | none | forearms, traps, abs, quads, glutes, hamstrings, calves | farmer's walk, suitcase carry, sled push, sled pull |
| `trunk_flexion` | Trunk flexion | trunk | none | none | abs | crunches, sit-ups, leg and knee raises, cable and machine crunches, V-ups, oblique crunches |
| `trunk_rotation` | Trunk rotation and side bend | trunk | none | none | abs | cable twists and woodchops, Russian twists, landmine 180, torso-rotation machine, side bends |
| `trunk_bracing` | Trunk bracing (anti-movement) | trunk | none | none | abs | planks, side planks, dead bugs, bird dogs, Pallof presses, ab-wheel rollouts, hollow holds, L-sits |
| `elbow_flexion` | Curl | isolation | none | none | biceps, forearms | curls of every grip |
| `elbow_extension` | Triceps extension | isolation | none | none | triceps | pushdowns, skull crushers, overhead extensions, kickbacks, bench dips |
| `shoulder_abduction` | Lateral raise | isolation | none | none | side_delts | lateral raises, upright rows |
| `shoulder_flexion` | Front raise | isolation | push | none | front_delts | front raises, plate raises |
| `shoulder_horizontal_abduction` | Rear-delt fly and face pull | isolation | pull | none | rear_delts, upper_back | reverse flys, face pulls, band pull-aparts, Y raises |
| `shoulder_horizontal_adduction` | Chest fly | isolation | push | none | chest | flys, pec deck, cable crossovers |
| `shoulder_extension` | Straight-arm pull | isolation | pull | none | lats | straight-arm pulldowns, pullovers |
| `scapular_elevation` | Shrug | isolation | none | none | traps | shrugs |
| `knee_extension` | Knee extension | isolation | knee | none | quads | leg extensions, sissy squats, wall sits |
| `knee_flexion` | Leg curl | isolation | hip | none | hamstrings | lying, seated and standing leg curls, Nordic curls, glute-ham raises |
| `hip_extension_isolation` | Hip-extension isolation | isolation | hip | none | glutes, hamstrings | glute kickbacks (machine, cable, floor), reverse hyperextensions |
| `hip_abduction_adduction` | Hip abduction and adduction | isolation | none | none | abductors, adductors | abduction and adduction machines and cables, band walks, clamshells, fire hydrants, side-lying leg raises |
| `plantar_flexion` | Calf raise | isolation | none | none | calves | standing, seated, single-leg and leg-press calf raises |
| `wrist_and_grip` | Wrist and grip | isolation | none | none | forearms | wrist curls, reverse wrist curls, wrist roller, dead hangs |
| `neck` | Neck | isolation | none | none | neck | lying neck curls and extensions |

**How the question's pattern list maps.** The four upper-body compound patterns are the first four rows. Knee-dominant is `squat` plus `single_leg` (single-leg means unilateral knee-dominant work); hip-dominant is `hinge` plus `bridge`, and single-leg hinges and bridges keep their pattern with `unilateral: true`. Carries are `carry`. The trunk patterns are the three `trunk_*` rows, and the isolation patterns are the last 15 rows. Abduction and adduction share one pattern because Hevy has only two adduction-isolation built-ins (cable and machine). Adductor coverage is enforced at muscle level (T11), where Lateral Lunge is an honest adductor prime mover. All back extensions are `hinge`, because Hevy's four lower-back built-ins (three back extensions and the superman) cannot fill a separate pattern unless curators coach two of them in different ways.

**Balance sides follow the shoulder and the knee** (§5's "balanced work around each joint"). Push patterns load the front of the shoulder (`push_horizontal`, `push_vertical`, `shoulder_flexion`, `shoulder_horizontal_adduction`). Pull patterns load the back of the shoulder (`pull_horizontal`, `pull_vertical`, `shoulder_horizontal_abduction`, `shoulder_extension`). Knee patterns extend the knee (`squat`, `single_leg`, `knee_extension`), and hip patterns extend the hip or flex the knee (`hinge`, `bridge`, `knee_flexion`, `hip_extension_isolation`). Every other pattern is neutral: arm-only work, lateral raises, shrugs, calves, frontal-plane hip work, trunk, carries, wrist and neck.

**Full-body slots.** `knee_dominant` {squat, single_leg}, `hip_dominant` {hinge, bridge}, `upper_push` {push_horizontal, push_vertical}, `upper_pull` {pull_horizontal, pull_vertical}. Isolation patterns never fill a slot: a leg curl counts on the hip side for balance, but it is not "a hip-dominant lower-body lift". One entry fills at most one slot, so the smallest exercise count that covers all four slots is 4.

**Classification rules for ambiguous exercises** (review checklist items):

1. A press at up to 45° above horizontal is `push_horizontal`; a steeper one is `push_vertical`. Landmine presses go by their angle.
2. Parallel-bar and ring dips are `push_horizontal`; bench dips are `elbow_extension`.
3. Every back extension (45° or 90°, weighted or not), the back-extension machine and supermans are `hinge`; reverse hyperextensions are `hip_extension_isolation`.
4. Upright rows are `shoulder_abduction`; face pulls and Y raises are `shoulder_horizontal_abduction`.
5. Sled push and sled pull are `carry`.
6. Wall sits and sissy squats are `knee_extension`; Nordic curls and glute-ham raises are `knee_flexion`.
7. Lateral lunges, step-ups and the single-leg press are `single_leg`; single-leg Romanian deadlifts are `hinge` and single-leg bridges are `bridge`, both with `unilateral: true`.
8. Dead hangs are `wrist_and_grip`; pullovers are `shoulder_extension`; renegade rows are `pull_horizontal`.
9. Leg raises, knee raises and oblique crunches are `trunk_flexion`; side bends are `trunk_rotation`; side planks and Pallof presses are `trunk_bracing`.
10. Kettlebell swings and cable pull-throughs are `hinge`; frog pumps are `bridge`; inverted rows are `pull_horizontal`; chin-ups are `pull_vertical`.
11. Olympic lifts, complexes, jumps, plyometrics and cardio are not database entries. History counts them through the fallback (T7).

**Lift families** (optional `liftFamily`, read by §6's performance focus, "the lift and its close variations"): `squat` → squat; `bench_press` → push_horizontal; `deadlift` → hinge; `overhead_press` → push_vertical; `pull_up` → pull_vertical; `row` → pull_horizontal; `hip_thrust` → bridge. An entry's family must agree with its pattern.

### 2.3 Equipment

**How Hevy files equipment** (the 451 built-ins of 2026-11-20). The `equipment` values are machine 145, none 105, barbell 74, dumbbell 70, other 16, kettlebell 13, resistance_band 13, plate 8 and suspension 7. All 40 titles that contain "Cable" and all 11 that contain "Smith" are `machine`. So are 22 bodyweight stations typed `reps_only`, `bodyweight_weighted` or `bodyweight_assisted` (Pull Up, Chin Up, Chest and Triceps Dip and their variants, Inverted Row, both 45° back extensions, Glute Ham Raise, the parallel-bar raises, Muscle Up), as are 11 cardio machines and 61 others: selectorised and plate-loaded machines, plus cable exercises whose titles do not say so (Face Pull BE640BA0, Triceps Pushdown 93A552C6). Kneeling Pulldown (band) D82EA543 and Wrist Roller 0E4523F4 are `machine`; Pull Up (Band) 56808FD2 is `resistance_band`. Dead Hang, the hanging raises, Nordic Hamstrings Curls and Ring Dips are `none`. Bench Dip, Ring Pull Up, Decline Push Up, Step Up, Wall Sit, Farmers Walk, Sled Push and Sled Pull are `other`. Hevy's value therefore cannot filter a gym (H-EX-4). The database states its own equipment, and Hevy's value is a soft cross-check (T3).

**Equipment class** (exactly one per entry; read by coverage C2, by the swap tag "same stimulus with different equipment" and by the default load class). The class is the implement that supplies most of the resistance or, on a machine, guides the path. A bodyweight exercise stays `bodyweight` when a belt, vest, held weight or band adds or removes load; a machine-assisted pull-up is `machine`. Gymnastic rings and suspension straps are `suspension`.

| Class | Covers | Hevy values accepted by the cross-check | Hevy default (custom-template projection) | Default load class |
| --- | --- | --- | --- | --- |
| `barbell` | straight bar, EZ bar, trap bar, landmine | barbell | barbell | `barbell` (`ez_bar` or `plate_loaded` set per entry) |
| `dumbbell` | dumbbells | dumbbell | dumbbell | `dumbbell` |
| `kettlebell` | kettlebells | kettlebell | kettlebell | `kettlebell` |
| `cable` | pulley with a weight stack: crossover, functional trainer, pulldown or low-row station | machine | machine | `machine` |
| `machine` | selectorised, plate-loaded and lever machines, assisted machines | machine | machine | `machine` (`plate_loaded` set per entry) |
| `smith` | Smith machine | machine | machine | `plate_loaded` |
| `bodyweight` | body weight on the floor, a bar, a bench, a box or a dip station, including weighted and band-assisted versions | none, machine, other | none | `added_load` for weight types |
| `band` | elastic resistance | resistance_band, machine | resistance_band | `none` |
| `suspension` | suspension straps, gymnastic rings | suspension, other, none | suspension | `none` |
| `plate` | a single held plate is the whole load | plate | plate | `plate_held` |
| `other` | ab wheel, sled, sandbag, medicine ball, wrist roller, farmer's handles | other, none, machine | other | required per entry |

**Items** (62), which decide availability. Each has a group and a status. `always` items are present everywhere. `household` items are present in every home preset and have gym equivalents. A commercial gym is assumed to have its `standard` items, while a `varies` item is unavailable until the user confirms it, and the skill asks only when the generator wants an exercise that needs one. `implies` is closed transitively.

| Group | Items (status; implies) |
| --- | --- |
| always | `floor`, `wall` |
| household | `household_surface` (a sturdy chair, step, box or bench at about knee height), `foot_anchor` (something heavy to hook the feet under: sofa, bed frame, partner) |
| band | `resistance_bands` (varies; loop, mini-loop and tube bands with a door anchor) |
| free weight | `dumbbells`, `kettlebells`, `barbell` (implies `weight_plates`), `weight_plates`, `ez_bar` (all standard); `trap_bar`, `landmine`, `dip_belt`, `farmers_handles` (varies) |
| bench and station | `flat_bench` (implies `household_surface`), `adjustable_bench` (implies `flat_bench`), `rack` (power rack, squat rack or stands), `pull_up_bar`, `dip_station`, `back_extension_bench`, `preacher_bench`, `plyo_box` (implies `household_surface`) (all standard); `ghd`, `leg_ext_curl_attachment` (home bench attachment) (varies) |
| suspension | `suspension_trainer` (varies; straps or rings) |
| cable | `cable_station` (adjustable pulleys), `pulldown_row_station` (fixed high and low pulley) (standard) |
| smith | `smith_machine` (standard) |
| machine, standard | `leg_press` (the 45-degree or vertical sled), `leg_extension_machine`, `leg_curl_lying`, `leg_curl_seated`, `hip_abduction_machine`, `hip_adduction_machine`, `calf_raise_standing_machine`, `calf_raise_seated_machine`, `chest_press_machine`, `pec_deck`, `shoulder_press_machine`, `row_machine`, `assisted_pull_up_machine` |
| machine, varies | `leg_press_horizontal` (the seated horizontal press, a separate machine from the sled, so an entry on it never counts as available where only the sled stands), `hack_squat_machine`, `belt_squat_machine`, `leg_curl_standing`, `hip_thrust_machine`, `incline_press_machine`, `lateral_raise_machine`, `t_bar_row`, `pulldown_machine`, `ab_crunch_machine`, `back_extension_machine`, `glute_kickback_machine`, `biceps_curl_machine`, `triceps_machine`, `torso_rotation_machine`, `reverse_hyper_machine` |
| other | `ab_wheel`, `wrist_roller`, `medicine_ball`, `sandbag`, `sled` (all varies) |

An entry's `requires` is a list of clauses that must all hold; each clause lists alternative items, and one present item satisfies it. Barbell back squat: `[["barbell"], ["rack"]]`. Inverted row: `[["rack", "smith_machine"], ["barbell", "smith_machine"]]` (a bar set in a rack, or a Smith bar). Floor work is `[["floor"]]`. Cable attachments (handles, rope, bar, ankle strap) come with the cable items. Adding an item is a minor taxonomy version.

**Location presets** (the §7 location answers):

| Preset | Inventory |
| --- | --- |
| `commercial_gym` | always ∪ household ∪ every `standard` item ∪ the user's confirmed items, minus the user's exclusions |
| `home_gym` | always ∪ household ∪ the user's listed items (a checklist of common home items), minus exclusions |
| `limited_equipment` | always ∪ household ∪ the items picked from a short menu (resistance bands, dumbbells, kettlebells, pull-up bar, suspension trainer, flat bench); "nothing" or "not sure" leaves always ∪ household |

**Kits.** The `minimal` kit is {floor, wall, household_surface, foot_anchor, resistance_bands, dumbbells}; coverage condition C4 uses it. The `noWeights` kit is the minimal kit without dumbbells; it fills only the advisory coverage column.

**Load classes and the smallest load step.** The strength design owns the grids and the rounding: its table 3.1 for the defaults and J3 and J4 for interview answers, rounding direction and minimums. This design assigns each entry its load class and defines the smallest step on that grid. Steps are in the exercise's own unit and never in converted kilograms (H-LM-2).

| Load class | Applies to | Smallest step | Default grid, kg | Default grid, lb |
| --- | --- | --- | --- | --- |
| `barbell` | straight and trap bars | 2 × smallest plate | min 20, step 2.5 | min 45, step 5 |
| `ez_bar` | EZ-bar entries | 2 × smallest plate | min 10, step 2.5 | min 25, step 5 |
| `plate_loaded` | Smith machine, plate-loaded machines, landmine, sled | 2 × smallest plate | min 0, step 2.5 | min 0, step 5 |
| `dumbbell` | each dumbbell | next dumbbell minus the current one | 2.5 to 50 by 2.5 | 5 to 120 by 5 |
| `kettlebell` | each bell | next bell minus the current one | 4, 6, 8, 12, 16, 20, 24, 28, 32 | 10 to 50 by 5, 53, 62, 70 |
| `machine` | selectorised machines and cable stacks | stack step (finer when the user reports an add-on weight) | min 5, step 5 | min 10, step 10 |
| `added_load` | weighted bodyweight (belt, vest, held weight) | smallest plate, or the next held dumbbell or kettlebell | by the entry's kit, the first of plates, dumbbells and kettlebells the inventory holds and the entry can carry (an item its `requires` lists, or any of them on a listed dip belt the user has; `DESIGN.md` 4.7, 4.16 `addedLoadKit`): plates min 0, step 1.25; a held dumbbell or kettlebell its list with 0 first; nothing to add `[0]` | plates min 0, step 2.5; otherwise as in kg |
| `assistance` | assisted bodyweight (machine or band labels); a step removes assistance | stack step | min 0, step 5, rounds up | min 0, step 10, rounds up |
| `plate_held` | a single held plate | next plate minus the current one | 1.25, 2.5, 5, 10, 15, 20, 25 | 2.5, 5, 10, 25, 35, 45 |
| `none` | unloaded bodyweight, bands, suspension | none: progress by reps, time, band or angle | no weight | no weight |

`plate_held` is the one class the strength design's table lacks; its rounding (J4, down) applies unchanged to a list grid (open question 4).

### 2.4 Entry fields owned by this design, and the authoring rules

The entry fields this design owns are `muscles.primary` (1 to 3 fine muscles), `muscles.secondary` (0 or more), `muscles.emphasis` (tags), `movementPattern`, `unilateral` (boolean; per-side sets count once), `liftFamily` (nullable), `equipment.class`, `equipment.requires`, `equipment.loadClass` (required when the class is `other` and for plate-loaded machines, EZ bars and landmines; otherwise derived), `skill` (`low`, `moderate`, `high`), `joints` (the 8 §5 regions, each 0 none, 1 low, 2 moderate, 3 high), `status` (`active`, `retired`) and the `hevy` block (section 4.2). The coverage rule reads `skill` and `joints`, so their scales are fixed here. The strength design's fields (`implements`, `bodyweightFraction`, `proxies`, `loadModel`, `durationKind`) and the other §5 fields belong to their own designs.

**Primary and secondary are set by function, not by activation alone:**

- **Primary** (direct, credit 1): a prime mover that the exercise is chosen to train and that limits the set. The set ends because this muscle, or it and at most two others, cannot continue. An isolation pattern has exactly one primary, and every primary must be in the pattern's allowed list.
- **Secondary** (indirect, credit 0.5): a muscle that moves a joint through a meaningful range under load without limiting the set. Stabilisers and isometric bracers are not listed.
- **Where a longitudinal training study contradicts activation intuition, the study wins.** Squat entries credit glutes and adductors, not hamstrings. In Kubo et al. 2019 (PMID 31230110), 10 weeks of squat training increased knee-extensor, adductor and gluteus maximus volume, while rectus femoris and hamstring volume did not change (n = 17; low to moderate confidence). The registry decides how it is cited.
- Emphasis tags go only on a primary muscle. A deliberate disagreement with Hevy's metadata (Clamshell is filed under glutes, but its prime movers are the abductors) is recorded once with `reviewOk` (T3).

### 2.5 Procedures

Every function is pure and deterministic. Collections are walked in sorted-id order, and ties go to the smaller id.

**T1. Taxonomy self-check** (part of the §5 validation script; exits 1 on any violation):

1. Ids are unique within each list and match `^[a-z][a-z0-9_]*$`.
2. Every muscle's `hevyGroup` is one of Hevy's 17 anatomical groups, and every one of the 17 parents at least one muscle. The fallback map covers all 20 MuscleGroup values, each with a muscle id, `@delts_unspecified`, `@unattributed` or `@excluded`.
3. `role` ∈ {major, minor}, `volumeTier` ∈ {large, small}, and each region exists. The regions partition the muscles. Every emphasis tag, bucket, neglected group, rotation group and focus alias names valid muscles and tags, and alias words are unique.
4. Each pattern has `kind` ∈ {compound, carry, trunk, isolation}, `side` ∈ {push, pull, knee, hip, none}, a `slot` that is a slot id or null (non-null only for compound patterns), and a non-empty `allowedPrimary` of valid muscles. Each slot's pattern list is exactly the set of patterns naming it, and every listed pattern has the matching side (upper_push with push, upper_pull with pull, knee_dominant with knee, hip_dominant with hip). Every muscle is in some pattern's `allowedPrimary`.
5. Each class has `hevyDefault` among Hevy's 9 equipment values and `hevyAccepted` as a subset of the 9, and its default load class is known (null only for `other`). Items name known items in `implies` with no cycle, and kits and presets name known items.
6. `coverage.briefClasses` ⊆ classes; `jointRegions` are the 8 §5 regions.

**T2. Entry checks** (schema level; exit 1, naming the entry and the check):

```text
E1  1 <= |primary| <= 3; primary ∩ secondary = ∅; every id is a fine muscle
E2  movementPattern exists; every primary ∈ pattern.allowedPrimary; kind isolation ⇒ |primary| == 1
E3  every emphasis tag exists and its muscle ∈ primary
E4  unilateral is a boolean; liftFamily is null or a family whose pattern equals movementPattern
E5  equipment.class exists; requires is a non-empty list of non-empty lists of known items;
    loadClassFor(e) (T6) is known, and is consistent with hevy.type:
      reps_only, duration ⇒ none;  bodyweight_weighted ⇒ added_load;  bodyweight_assisted ⇒ assistance;
      a weight type (weight_reps, weight_duration, short_distance_weight) ⇒ not assistance, and
      none only for the band and suspension classes (the weight stays empty; the band is named in the note)
E6  skill ∈ {low, moderate, high}; joints has the 8 regions, each an integer 0..3; status ∈ {active, retired}
E7  hevy.status resolved   ⇒ templateId (non-empty string, never format-checked), title, type, verifiedAt, snapshot
                              {equipment, primary, secondary[]}; aliases[] of strings; reviewOk[] of {check ∈ {muscles,
                              equipment}, reason non-empty}
    hevy.status unresolved ⇒ no templateId; customTitle, type, reason
    hevy.type ∈ plannable read-side types {weight_reps, reps_only, bodyweight_weighted, bodyweight_assisted, duration,
                                           short_distance_weight, weight_duration}
E8  at most one entry per templateId; at most one unresolved entry per normalised customTitle
```

**T3. Build-time mapping check** (part of the §5 script). It runs in **consistency mode** by default, which needs no catalog, so a fresh clone passes it (§12.1). It runs in **catalog mode** with `--catalog <synced built-in list> --library <web-library snapshot>`, both in the git-ignored cache. A release needs both modes to exit 0 on the maintainer's machine. `norm(s)` is NFC followed by trimming outer whitespace, case-sensitive; `normType` maps the create-side names `bodyweight_reps` and `bodyweight_assisted_reps` to `bodyweight_weighted` and `bodyweight_assisted` (D-015).

```text
for each entry e, sorted by id:
  h = e.hevy
  h.type not plannable                                        → ERROR
  if h.status == unresolved:
    catalog mode and exactly one non-archived built-in has norm(title) == norm(h.customTitle)
                                                              → ERROR "flagged unresolved but built-in <id> exists"
    continue
  another entry has h.templateId                              → ERROR "template already used by <id>"
  for al in h.aliases:    al is any entry's templateId, or another entry lists al → ERROR
                          catalog mode: al is not a built-in of the library snapshot → ERROR;
                                        al is active (not archived) → WARN "history under it counts as this entry"
  h.templateId ∈ taxonomy archivedBuiltins (4377A52A, 50C613D9, 7757171F, F2FCE72D) → ERROR "maps to archived template"
  meta = h.snapshot
  if catalog mode:
    t = catalog.byId[h.templateId]
    if !t: hits = non-archived built-ins with norm(title) == norm(h.title)
           → ERROR (|hits| == 1 ? "stale id; exact title matches <id>: update templateId"
                                : "id not in catalog and no unique exact-title match"); continue
    t.is_custom → ERROR;  library marks it archived → ERROR
    normType(t.type) != h.type → ERROR "type differs"
    t.title !== h.title → ERROR "title drift: keep the id, update the stored title"
    (t.equipment, t.primary_muscle_group, set of t.secondary_muscle_groups) != h.snapshot
                 → WARN "Hevy metadata changed: re-verify, update snapshot and verifiedAt"
    meta = t's metadata;  unknown muscle, equipment or type strings in t → WARN "unknown Hevy value"
  unless h.reviewOk has check "muscles":
    meta.primary ∈ {full_body, other, cardio} → INFO "overlap check skipped"
    else P = Hevy groups of e.primary; A = Hevy groups of e.primary ∪ e.secondary; H = {meta.primary} ∪ meta.secondary
         P ∩ H == ∅          → ERROR "no overlap: probably the wrong template (or acknowledge with reviewOk)"
         meta.primary ∉ A    → WARN  "Hevy primary not among the entry's muscles"
  unless h.reviewOk has check "equipment": meta.equipment ∉ class(e).hevyAccepted → WARN
exit 1 when any ERROR was printed; WARN and INFO never fail
```

The mapping is authored against the library snapshot, which needs no key: find the non-archived built-in, then store its id, exact title, read-side type (translated from the snapshot's create-side names), metadata snapshot and `verifiedAt`. An archived built-in under which old history may sit goes into `aliases` (Box Squat (Barbell) 38FC1AB9 lists the archived Box Squat F2FCE72D). Title drift is reported and never remapped silently (PLATFORM-FACTS 4.3).

**T4. Run-time resolution** (per user, after each catalog sync; the result is cached with the catalog):

```text
C = the user's synced catalog (built-in and custom), every type passed through normType
typeOk(t, e) ⇔ t.type == e.hevy.type and t.type is plannable
for each entry e, sorted by id:
  1. resolved and C.byId[templateId] = t exists:
       typeOk ? available {via: id, titleDrift: norm(t.title) != norm(h.title) ? {stored, live} : null}
              : unavailable {reason: type_changed}                       (no fallthrough: load maths depend on the type)
  2. else links.entries[e.id] = id with C.byId[id] typeOk           → available {via: user_link}
  3. else hits = C where norm(title) == norm(resolved ? h.title : h.customTitle)
          pool = built-ins among hits if any, else hits
          |pool| == 0 → unavailable {not_found};  |pool| > 1 → unavailable {ambiguous_title, candidates}
          !typeOk(pool[0]) → unavailable {type_mismatch};  else available {via: title_builtin | title_custom}
duplicates: when two available entries hold one template, the entry resolved via id keeps it, then the smaller entry id;
            the other becomes unavailable {duplicate_template, keptBy}
templateToEntry = available entries' templates ∪ each available entry's hevy.aliases ∪ links.aliases
                  (an earlier source wins; aliases never take a template an entry already holds)
```

Unavailable entries are never shortlisted or prescribed. Custom template ids live only in per-user files, never in shared data (H-EX-5). **Local-only mode** (no key or no catalog): resolved entries are `available_unverified`, because built-in ids are global (H-EX-5, confirmed live), and unresolved entries are unavailable. A history template missing from the cache triggers one catalog refresh. If it is still missing, the client fetches it by id (H-EX-7); a 404 leaves it unattributed with the workout's title kept for the report.

**T5. Inventory and availability:**

```text
inventory(p) = closure(always ∪ household ∪ (p.location == commercial_gym ? standard ∪ p.confirmed : p.items))
               minus p.exclude                                       (exclusion is applied after closure and wins)
available(e, inv) ⇔ every clause of e.equipment.requires has an item in inv;  missing(e, inv) = the unmet clauses
usable(e) ⇔ resolution available ∧ available(e, inv) ∧ not excluded by the user ∧ kept by the injury filter
```

Titles are never parsed for equipment (H-EX-4). Unknown item ids in a profile are rejected by code, and the skill maps free text to known ids.

**T6. Load class and smallest step:**

```text
loadClassFor(e): reps_only, duration → none;  bodyweight_weighted → added_load;  bodyweight_assisted → assistance;
                 otherwise e.equipment.loadClass ?? defaultLoadClass[e.equipment.class]
smallestStep(loadClass, grid, current?):
  none → {ordinal}
  list grid (dumbbell, kettlebell, plate_held) → current given: next listed value above current minus current,
                                                  or {capped} at the top; no current: the smallest gap in the list
  step grid → grid.step
grid = the strength design's grid for that class in the exercise's unit (interview answers, else table 3.1)
```

At `capped`, the rules switch to reps, tempo or a harder variation. The relative step (step ÷ working load) feeds the progression rule that widens the rep range first (§6; progression design).

**T7. Contribution vectors** (one shape for plans and history):

```text
vector(x):                                      // x = one exercise of a planned session or a logged workout
  id = x.entryId ?? templateToEntry[x.templateId]
  id → from the entry: primary at credit.direct (direct), secondary at credit.indirect; side and slot from its pattern
  else links.overrides[x.templateId] (user-confirmed {primary, secondary, pattern}) → the same; source override
  else x.templateId ∈ nonTrainingTemplates (79EF4E4F "Warm Up") → excluded
  else template metadata t (synced catalog, or GET by id) → Hevy fallback:
       t.primary == cardio                       → excluded
       primary: anatomical group                 → its fine muscle at credit.direct (direct)
                shoulders                        → bucket delts_unspecified at credit.direct
                full_body, other or unknown      → bucket unattributed (the whole set count)
       each distinct secondary: anatomical group → its fine muscle at credit.indirect; shoulders → delts_unspecified
                                at credit.indirect; anything else ignored
       a muscle listed twice keeps the larger credit; side none; no slot; source hevy_fallback
  else → unattributed, title kept
```

A user-insisted exercise outside the database is counted through an override when the user confirmed one, and otherwise through the fallback. Without an override it has no pattern, so it can neither fill a full-body slot nor count toward balance.

**T8. Volume counting and roll-ups:**

```text
setWeight(s, mode): warmup 0; normal 1; failure 1; dropset setWeight.dropset; unknown type 0 (reported);
                    in history mode a set with no reps, duration or distance above 0 weighs 0
countWeek(sessions, mode):
  D = lcm of the denominators of every session's timesPerWeek ([1, 1] when absent; history: every workout once)
  for session s with k_s = num × D / den, for each exercise x with v = vector(x) and n = Σ setWeight over x's sets:
    perSession[s][m] += n × v.w[m];  scaled[m] += k_s × n × v.w[m];  direct[m] += k_s × n for m in v.direct
    directByGroup[G] += k_s × n when some primary of v is in G (neglected groups);  buckets[b] += k_s × n × v.bucket[b]
    sides[v.side] += k_s × n unless v.side is none;  slots[s] ∪= {v.slot}
    every roll-up group G (regions, Hevy groups): byGroup[G] += k_s × n × max(0, max over m ∈ G of v.w[m], v.bucket[G's bucket])
  trained(m, s) ⇔ perSession[s][m] >= trainedMin;   sessionsTrained[m] = Σ k_s over sessions where trained(m, s)
  a weekly value is scaled / D; every comparison is made scaled ("weekly >= x" ⇔ scaled >= x × D)
history: totals over [asOf − 7 × W days, asOf); weekly average = total / W
```

Credits of 1 and 0.5 and integer set weights make every per-session sum a multiple of 0.5, which is exact in binary floating point. Scaling by `D` keeps rotations exact: three sessions over five days are 5/3 a week each. If the rules file chooses other credits, compare with a tolerance of 1e-9. Weekly values are shown to one decimal. Fractional sets are never summed across muscles for a group: one row set credits upper back 1 and lats 1, yet the back region gets 1. Hevy's own "Sets per Muscle Group" statistic counts warm-ups and uses its coarse groups (PLATFORM-FACTS 4.3), so the skills explain the difference and never validate against it.

**T9. Balance** (push against pull and knee against hip, both scaled by `D`):

```text
balance(a, b, [nA, dA], [nB, dB]):          // a = push or knee sets, b = pull or hip sets
  a == 0 and b == 0                                          → "n/a"
  ok(x over y, [n, d]) ⇔ d × x <= max(d × (y + slack × D), n × y)
  ok(a over b, [nA, dA]) and ok(b over a, [nB, dB])          → "pass"
  the profile restricts a pattern on the deficient side (the side with fewer sets) → "waived", with the reason
  otherwise                                                  → "fail"
```

The defaults are a slack of 2 sets, push over pull at most 5/4, pull over push at most 2/1, knee over hip at most 5/4 and hip over knee at most 2/1. The asymmetry is deliberate. The neglected-area rule adds rear-delt, upper-back and hamstring work, all on the pull or hip side, and a plan that obeys it must not fail balance for doing so. A press-heavy plan is the shoulder-unfriendly direction. The waiver applies §1's priority order: an injury restriction (safety, a hard constraint) outranks balance (optimality), and "keep training everything that is unaffected" (§6) forbids cutting the healthy side to match.

**T10. Validator hooks.** This design supplies these definitions; band values, severities and messages belong to the validator and the rules file.

```text
checked(m) ⇔ (m is major, or m is a focus muscle) and m is not excluded by the profile or the injury handling
             and m is not a neglected area the user opted out of
zero:       checked(m) and scaled[m] == 0                                         → block
band:       checked(m): scaled[m] against the profile's band × D; the floor is scaled by
            bandFloorMultiplier[volumeTier(m)] (evidence-dependent: sourced in the rules file)
frequency:  two or more training days a week and sessionsTrained[m] < frequencyTarget × D → warning naming m
neglected:  each neglected group G not opted out: directByGroup[G] < neglectedDirectMin × D → block
full body (only when selected):
  slots:  every session has an exercise from each slot's patterns; a missing slot whose patterns are all restricted is "waived"
  pairs:  one session → it trains every checked major; n >= 2 → for every unordered pair {Si, Sj} and checked major m:
          trained(m, Si) or trained(m, Sj)   (all pairs: sessions are interchangeable, so this covers every consecutive
          pair and the wrap-around from the last session to the first)
  count:  fewer than 4 exercises per session cannot cover the 4 slots → finding proposing 4
```

**T11. The §5 coverage rule, exactly:**

```text
units      = {muscle m : every fine muscle (19)} ∪ {pattern p : every pattern (27)}            = 46 units
options(U) = { e : e.status == active, e.hevy.status == resolved,
               and (U is a muscle ? U ∈ e.muscles.primary : e.movementPattern == U) }          (unresolved entries never count)
JF(e)      ⇔ max over regions of e.joints <= 2 and at most one region equals 2
kit        = closure(minimal kit)
C1  |options(U)| >= 3                       (distinct entries, hence distinct Hevy templates by E8)
C2  |{e.equipment.class : e ∈ options(U)}| >= 2
C3  some e ∈ options(U) has e.skill == low and JF(e)
C4  some e ∈ options(U) has available(e, kit)
U passes ⇔ C1 ∧ C2 ∧ C3 ∧ C4                 (one entry may meet both C3 and C4)
scope S1  each of barbell, dumbbell, cable, machine, smith, bodyweight, band, kettlebell has an active resolved entry
scope S2  each skill level (low, moderate, high) has an active resolved entry
exit 1 when any unit or scope check fails, printing each failing unit with its options, classes and missing conditions
report per unit: options, classes, the first C3 and C4 witnesses by entry id, and an advisory no-weights witness
(available(e, closure(noWeights kit)); never fails)
```

The rule is monotone in the option set, and every Hevy anatomical group parents a fine muscle (T1). So passing for every fine muscle implies the same four conditions for every Hevy muscle group, and the rule holds at both grains. C4 also implies a low-equipment option inside every "every major muscle group and movement pattern" of §5's scope sentence.

**T12. Equipment pre-fill from history** (§7 "equipment actually used"; returns aggregates only):

```text
for each workout in the last 90 days, oldest first:
  items = for each exercise: database entry → the single-item clauses of its requires;
          otherwise Hevy equipment → barbell: barbell, dumbbell: dumbbells, kettlebell: kettlebells,
          resistance_band: resistance_bands, suspension: suspension_trainer, plate: weight_plates,
          machine: @machine (a gym signal, no item), none and other: nothing
  evidence[item] += 1 per workout;  gymSignal = some item is @machine or belongs to the cable, smith or machine groups
locationGuess = commercial_gym when gym-signal workouts are at least half of the last 12 (or of all, if fewer); else home_gym
return {locationGuess, gymSessions, of, items: evidence without always and household items}   → defaults to confirm
```

**T13. Custom-template projection** (used only when the user consents to create a custom exercise for an unresolved entry, H-EX-6):

```text
title = e.hevy.customTitle;  exercise_type = create-side name of e.hevy.type (bodyweight_weighted → bodyweight_reps,
bodyweight_assisted → bodyweight_assisted_reps, others unchanged);  equipment_category = class(e).hevyDefault;
muscle_group = hevyGroup(primary[0]);  other_muscles = sorted distinct hevyGroup of the other primaries and the
secondaries, without muscle_group.  After the POST: re-list templates, find the new custom template by exact title,
store links.entries[e.id] = its id.
```

## 3. Parameters

| Name | Default | Unit | Kind | Rationale |
| --- | --- | --- | --- | --- |
| `credit.direct` | 1 | fractional set per set | evidence-dependent: sourced in the rules file | brief §6 |
| `credit.indirect` | 0.5 | fractional set per set | evidence-dependent: sourced in the rules file | brief §6 (fractional counting) |
| `setWeight.warmup` | 0 | set | engineering | brief §6: warm-ups are never volume |
| `setWeight.normal`, `setWeight.failure` | 1 | set | engineering | working sets |
| `setWeight.dropset` | 1 per logged drop row | set | evidence-dependent: sourced in the rules file | how much a drop row is worth is a research question |
| `trainedMin` | 1.0 | fractional sets in one session | engineering (the rules file may replace it) | one effective set: one direct set or two indirect sets |
| `frequencyTarget` | 2 | sessions per week | evidence-dependent: sourced in the rules file | brief §6 Frequency |
| `neglectedDirectMin` | 2 | direct sets per week | engineering | "direct work" made checkable |
| `bandFloorMultiplier` | large 1, small 1/2 | × band floor | evidence-dependent: sourced in the rules file | small muscles collect indirect credit; a uniform floor makes small plans infeasible (open question 1) |
| `maxPrimary` | 3 | muscles | engineering | limits double counting on compounds |
| isolation primaries | exactly 1 | muscles | engineering | a single-joint pattern has one target |
| `balance.slack` | 2 | sets per week (× D) | engineering | small plans do not fail on rounding-sized gaps |
| `balance.pushOverPull` | 5/4 | ratio | engineering | press-heavy is the shoulder-unfriendly direction |
| `balance.pullOverPush` | 2/1 | ratio | engineering | neglected-area work adds pull sets |
| `balance.kneeOverHip` | 5/4 | ratio | engineering | mirrors push |
| `balance.hipOverKnee` | 2/1 | ratio | engineering | neglected hamstring work adds hip sets |
| balance waiver | on | — | engineering | §1 priority order |
| major list | the 12 of 2.1 | muscles | engineering | the muscles §6 rules name |
| volume tiers | the 6 large of 2.1 | muscles | engineering | prime movers of the fundamental compound patterns |
| neglected groups | rear_delts, upper_back, hamstrings, calves, trunk {abs} | — | brief §6 | fixed list |
| `coverage.minOptions`, `coverage.minClasses` | 3, 2 | entries, classes | brief §5 | fixed by the brief |
| low-skill test | `skill == low` | — | engineering | §5 "low-skill" |
| joint-friendly test | no region at 3 and at most one region at 2 | 0..3 scale | engineering | an entry with two moderate regions is not joint-friendly |
| minimal kit | floor, wall, household_surface, foot_anchor, resistance_bands, dumbbells | items | engineering | the commonest limited setup; 6 units have no weight-free built-in |
| no-weights kit | the minimal kit without dumbbells | items | engineering | advisory column only |
| commercial membership | "standard" and "varies" per item (2.3) | — | engineering | never assume a "varies" machine |
| load grids | the strength design's table 3.1, plus `plate_held` (2.3) | display unit | engineering | one source for grids |
| `historyWindowWeeks` | 4 | weeks | engineering | recent enough to describe current training |
| pre-fill window, sessions, share | 90 days, last 12 sessions, ≥ 1/2 | — | engineering | a default to confirm, not a decision |
| title normalisation | NFC, trim outer whitespace, case-sensitive | — | engineering | §5 "exact title"; never fuzzy |
| catalog refresh | older than 7 days, or a history template id missing | — | engineering | cheap: at most 5 GETs of 100 |
| archived built-ins | 4377A52A, 50C613D9, 7757171F, F2FCE72D | template ids | platform fact (PLATFORM-FACTS 4.3) | never mapped; usable as aliases |
| non-training templates | 79EF4E4F ("Warm Up") | template ids | platform fact (PLATFORM-FACTS 4.4) | never counted |

## 4. Data structures

### 4.1 `data/taxonomy.json` (versioned with the database; read by the validation script, the engine and the shortlist scripts)

Arrays show one element; the file holds every element of section 2.

```json
{
  "schemaVersion": 1,
  "taxonomyVersion": "1.0.0",
  "muscles": [{ "id": "side_delts", "label": "Side delts", "covers": "lateral deltoid", "hevyGroup": "shoulders",
                "role": "major", "volumeTier": "small", "region": "shoulders" }],
  "emphasisTags": [{ "id": "chest_upper", "label": "Upper chest (clavicular head)", "muscle": "chest" }],
  "buckets": [{ "id": "delts_unspecified", "hevyGroup": "shoulders" }],
  "patterns": [{ "id": "hinge", "label": "Hip hinge and back extension", "kind": "compound", "side": "hip",
                 "slot": "hip_dominant", "allowedPrimary": ["hamstrings", "glutes", "erectors", "adductors"] }],
  "fullBodySlots": { "knee_dominant": ["squat", "single_leg"], "hip_dominant": ["hinge", "bridge"],
                     "upper_push": ["push_horizontal", "push_vertical"], "upper_pull": ["pull_horizontal", "pull_vertical"] },
  "fullBodyRotation": { "shoulders": ["side_delts", "rear_delts"], "arms": ["biceps", "triceps"], "calves": ["calves"], "trunk": ["abs"] },
  "neglectedGroups": [{ "id": "trunk", "muscles": ["abs"] }],
  "regions": { "shoulders": { "muscles": ["front_delts", "side_delts", "rear_delts"], "buckets": ["delts_unspecified"] } },
  "focusAliases": [{ "words": ["upper chest"], "muscles": ["chest"], "preferEmphasis": ["chest_upper"] }],
  "liftFamilies": { "bench_press": "push_horizontal" },
  "equipmentClasses": [{ "id": "cable", "hevyDefault": "machine", "hevyAccepted": ["machine"], "defaultLoadClass": "machine" }],
  "items": [{ "id": "adjustable_bench", "label": "Adjustable bench", "group": "bench_station", "status": "standard", "implies": ["flat_bench"] }],
  "presets": { "commercial_gym": { "statuses": ["always", "household", "standard"], "plus": "confirmed" },
               "home_gym": { "statuses": ["always", "household"], "plus": "items" },
               "limited_equipment": { "statuses": ["always", "household"], "plus": "items",
                                      "menu": ["resistance_bands", "dumbbells", "kettlebells", "pull_up_bar", "suspension_trainer", "flat_bench"] } },
  "kits": { "minimal": ["dumbbells", "floor", "foot_anchor", "household_surface", "resistance_bands", "wall"],
            "noWeights": ["floor", "foot_anchor", "household_surface", "resistance_bands", "wall"] },
  "loadClasses": [{ "id": "plate_held", "grid": { "kg": { "values": [1.25, 2.5, 5, 10, 15, 20, 25] }, "lb": { "values": [2.5, 5, 10, 25, 35, 45] } } }],
  "jointRegions": ["shoulder", "elbow", "wrist", "neck", "lower_back", "hip", "knee", "ankle"],
  "jointStressLevels": { "0": "none", "1": "low", "2": "moderate", "3": "high" },
  "coverage": { "minOptions": 3, "minClasses": 2, "lowSkill": "low", "jointFriendly": { "maxLevel": 2, "maxRegionsAtMax": 1 },
                "kit": "minimal", "advisoryKit": "noWeights",
                "briefClasses": ["barbell", "dumbbell", "cable", "machine", "smith", "bodyweight", "band", "kettlebell"],
                "skillLevels": ["low", "moderate", "high"] },
  "hevy": {
    "muscleGroups": ["abdominals", "shoulders", "biceps", "triceps", "forearms", "quadriceps", "hamstrings", "calves", "glutes", "abductors",
                     "adductors", "lats", "upper_back", "traps", "lower_back", "chest", "cardio", "neck", "full_body", "other"],
    "equipment": ["none", "barbell", "dumbbell", "kettlebell", "machine", "plate", "resistance_band", "suspension", "other"],
    "typeAliases": { "bodyweight_reps": "bodyweight_weighted", "bodyweight_assisted_reps": "bodyweight_assisted" },
    "plannableTypes": ["weight_reps", "reps_only", "bodyweight_weighted", "bodyweight_assisted", "duration", "short_distance_weight", "weight_duration"],
    "fallback": { "shoulders": "@delts_unspecified", "lower_back": "erectors", "abdominals": "abs", "quadriceps": "quads",
                  "cardio": "@excluded", "full_body": "@unattributed", "other": "@unattributed" },
    "equipmentToItem": { "barbell": "barbell", "dumbbell": "dumbbells", "kettlebell": "kettlebells", "resistance_band": "resistance_bands",
                         "suspension": "suspension_trainer", "plate": "weight_plates", "machine": "@machine", "none": null, "other": null },
    "nonTrainingTemplates": ["79EF4E4F"],
    "archivedBuiltins": ["4377A52A", "50C613D9", "7757171F", "F2FCE72D"],
    "titleMatch": { "normalize": "NFC", "trim": true, "caseSensitive": true }
  }
}
```

The `fallback` object lists the non-identity rows; every other anatomical group maps to the fine muscle of the same name.

### 4.2 Database entry (the fields this design owns)

```json
{
  "id": "lat_pulldown_cable",
  "status": "active",
  "muscles": { "primary": ["lats"], "secondary": ["upper_back", "biceps"], "emphasis": [] },
  "movementPattern": "pull_vertical",
  "unilateral": false,
  "liftFamily": "pull_up",
  "equipment": { "class": "cable", "requires": [["pulldown_row_station", "cable_station"]], "loadClass": null },
  "skill": "low",
  "joints": { "shoulder": 2, "elbow": 1, "wrist": 0, "neck": 0, "lower_back": 0, "hip": 0, "knee": 0, "ankle": 0 },
  "hevy": {
    "status": "resolved", "templateId": "6A6C31A5", "title": "Lat Pulldown (Cable)", "type": "weight_reps",
    "verifiedAt": "2026-11-20",
    "snapshot": { "equipment": "machine", "primary": "lats", "secondary": ["upper_back", "biceps", "forearms"] },
    "aliases": [], "reviewOk": []
  }
}
```

An unresolved entry has `"hevy": {"status": "unresolved", "customTitle": "Adductor Side Plank", "type": "duration", "reason": "no built-in adductor side plank"}`. It never counts for coverage and is planned only when the user's catalog resolves it (T4). A deliberate disagreement with Hevy is recorded once, for example on a dumbbell-row entry aimed at the upper back: `"reviewOk": [{"check": "muscles", "reason": "the entry targets the upper back; Hevy files this row under lats"}]`. The strength design reads `movementPattern` with this design's ids: its example value `horizontal_press` is `push_horizontal` here.

### 4.3 Per-user inputs (git-ignored)

- **Catalog cache** (Hevy client; for example `.cache/hevy/exercise-templates.json`): `{"fetchedAt": "...", "templates": [{"id", "title", "type", "primary_muscle_group", "secondary_muscle_groups", "equipment", "is_custom", "thumbnail_url"}]}`, read-side names (H-EX-1, H-EX-2).
- **Links**, stored as user data rather than a cache, so that clearing `.cache/` keeps the confirmations (`plans/exercise-links.json`): `{"entries": {"<entryId>": "<templateId>"}, "aliases": {"<templateId>": "<entryId>"}, "overrides": {"<templateId>": {"primary": ["side_delts"], "secondary": [], "pattern": "shoulder_abduction", "confirmedAt": "2026-11-21"}}}`. `entries` are the custom templates the user created or confirmed for unresolved entries. `aliases` make history under the user's own template count as an entry; they are proposed from a deterministic shortlist (same Hevy primary group and type, titles equal ignoring case) or by the skill's judgement, and always confirmed by the user. `overrides` give a non-database template the user's confirmed anatomy and are validated by T2's E1 to E3.
- **Inventory** (from the interview; the load grids live in the strength design's `profile.equipment`): `{"location": "home_gym", "items": ["dumbbells", "adjustable_bench", "resistance_bands", "pull_up_bar"], "confirmed": [], "exclude": []}`.
- **Sessions to count:** `[{"id": "A", "timesPerWeek": [3, 2], "exercises": [{"entryId": "back_squat" | null, "templateId": "D04AC939", "title": "...", "sets": [{"type": "normal", "reps": 8, "duration_seconds": null, "distance_meters": null}]}]}]`. Workouts carry only `exercise_template_id` and `title` per exercise, with no muscle or equipment fields, so every history exercise goes through the database, a link or the catalog.

### 4.4 Outputs

- **Resolution** (cached with the catalog): `{"taxonomyVersion", "dbVersion", "catalogFetchedAt", "entries": {"<entryId>": {"status": "available" | "available_unverified" | "unavailable", "via": "id" | "user_link" | "title_builtin" | "title_custom", "templateId", "reason", "titleDrift": {"stored", "live"} | null, "candidates": [], "keptBy"}}, "templateToEntry": {"<templateId>": "<entryId>"}}`.
- **Volume report:** `{"basis": "plan" | "history", "taxonomyVersion", "D", "muscles": {"<m>": {"scaled", "weekly", "direct", "sessionsTrained", "role", "source": {"database", "override", "hevy_fallback"}}}, "buckets": {"delts_unspecified", "unattributed"}, "byRegion": {}, "byHevyGroup": {}, "directByGroup": {}, "sides": {"push", "pull", "knee", "hip"}, "balance": {"pushPull": "pass" | "fail" | "waived" | "n/a", "kneeHip": "..."}, "fullBody": {"slotsMissing": {"<s>": []}, "pairFailures": [{"pair": [], "missing": []}]}, "excluded": [{"templateId", "reason", "sets"}], "unattributed": [{"templateId", "title", "sets"}], "unknownSetTypes": 0}`.
- **Coverage report:** `{"pass", "units": [{"unit": "muscle:side_delts", "options", "classes": [], "lowSkillJointFriendly": "<entryId>" | null, "minimal": "<entryId>" | null, "noWeights": "<entryId>" | null, "pass", "failures": []}], "scope": {"classes": {"<class>": count}, "skills": {"<level>": count}}}`.
- **Availability:** `{"<entryId>": {"available": false, "missing": [["barbell"], ["rack"]], "reason": null | "<resolution reason>"}}`.
- **Pre-fill:** `{"locationGuess", "gymSessions", "of", "items": {"<item>": sessions}}`.

## 5. Edge cases

| Case | Handling |
| --- | --- |
| Fresh clone: no catalog and no library snapshot | T3 consistency mode passes on stored data; coverage reads stored `hevy.status`; each user's T4 is the live check |
| Stored id missing from the user's catalog, exact title present | resolves `title_builtin` (or `title_custom` when only a custom template matches); drift reported for the maintainer |
| Title differs only in case, spacing inside or wording | unavailable `not_found`; never fuzzy; an alias may be proposed for confirmation |
| Title drift on an id that resolves (Palloff to Pallof) | resolved by id, `titleDrift` reported; the catalog-mode build check asks to update the stored title |
| Type changed on the stored id (or on a title match) | unavailable `type_changed` (`type_mismatch`); load maths never run on a changed type |
| Create-side type spelling in a catalog or the library snapshot | normalised before comparison (D-015) |
| Unknown type, `distance_duration`, `floors_duration`, `steps_duration` | not plannable; history still counts their sets through the fallback (cardio primary: excluded) |
| Entry mapped to an archived or custom template | ERROR at build time; archived ids belong in `aliases` |
| Built-in title moved to a new id (Sled Push: archived 7757171F, live AC0A1BF3) | the old id misses; exact title finds the new id; the type check decides (here the types differ, so the entry is unavailable until a maintainer updates it) |
| Two custom templates share the wanted title | unavailable `ambiguous_title` with candidates; the skill may ask the user to rename one |
| Custom template titled like a built-in | the built-in wins the title match; the custom template matches only when no built-in has that title |
| Two entries resolve to one template | the id-resolved entry keeps it, then the smaller id; the other is `duplicate_template` |
| History under an archived built-in (Box Squat F2FCE72D) | counted as the entry that lists it in `aliases`; otherwise GET by id and the fallback |
| History template unknown to the catalog and to GET by id | `unattributed`, workout title kept for the report |
| Hevy `shoulders` (primary or secondary) | `delts_unspecified`; never credited to a head; included in the shoulders roll-ups; an override can replace it |
| `full_body` or `other` primary (Kettlebell Swing, Power Clean) | the set count is `unattributed`; secondaries still credit their muscles (Kettlebell High Pull credits traps) |
| `cardio` primary, or the Warm Up template | excluded from hard sets and from the exercise count |
| The primary group repeated among the secondaries | larger credit kept, never summed |
| Long Hevy secondary lists (Deadlift (Barbell) has 6) | 0.5 each, as Hevy's own statistic does; history is informational (risk noted in open question 6) |
| Empty secondary list (199 of 451 built-ins) | normal; only the primary is credited |
| Warm-up set; working set with no reps, duration or distance in history; unknown set type | not counted; unknown types reported |
| Drop sets | each logged drop row weighs `setWeight.dropset` |
| Duration (plank, wall sit, dead hang) and distance sets (carries) | counted as sets |
| Unilateral work prescribed per side | one set per prescribed row; a user who logs each side as a set is counted as logged |
| Rotation that is not a whole number of times a week | rational `timesPerWeek`; integer comparisons after scaling by `D` |
| Push and pull both zero (a lower-body session plan) | balance `n/a` |
| Deficient side restricted by an injury or exclusion | `waived`, reported; never `fail` |
| Every pattern of a full-body slot restricted | slot `waived`; the generator may use a same-side isolation exercise |
| User opts out of a neglected area | that muscle skips the zero, band, frequency, direct-work and pair checks; the summary says so |
| Focus on a minor muscle | promoted to major for the profile; coverage guarantees options (every fine muscle is a unit) |
| User insists on an exercise outside the database | counted through a confirmed override, else the fallback; no side or slot without an override; the skill explains |
| Commercial gym lacks a standard item | the user's `exclude` list |
| Commercial gym has a "varies" item | unavailable until confirmed; the skill asks only when the generator wants it |
| Unknown item id in an inventory | rejected by code; the skill maps free text to known ids |
| Heaviest dumbbell, bell or plate reached | `capped`; the rules progress reps, tempo or the variation |
| Bands, unloaded bodyweight, suspension | load class `none`: no weight, ordinal progression |
| Hevy adds a muscle group, equipment value or type | fallback `unattributed` or no item at run time, never a crash; catalog mode warns; T1 fails only when the taxonomy's own lists are invalid |
| Entry flagged unresolved while a built-in has its exact title | ERROR in catalog mode |
| Localised titles (if the API ever returns them) | id resolution unaffected; a title fallback may fail, which is the safe outcome |

## 6. Worked examples

Each example is a unit test. Inputs are synthetic apart from Hevy's public built-in ids, titles and metadata; muscle lists on entries are test inputs, not database decisions. Parameters are the defaults of section 3: credits 1 and 0.5, `trainedMin` 1.0, and balance slack 2 with ratios 5/4 and 2/1.

**Entries used by examples 1, 2 and 4** (`id`, template, pattern, primary; secondary):

| Entry | Template | Pattern | Primary | Secondary |
| --- | --- | --- | --- | --- |
| `back_squat` | D04AC939 Squat (Barbell) | squat | quads, glutes | adductors, erectors |
| `bench_press_barbell` | 79D0BB3A Bench Press (Barbell) | push_horizontal | chest | triceps, front_delts |
| `cable_row_bar` | F1D60854 Seated Cable Row - Bar Grip | pull_horizontal | upper_back, lats | biceps, rear_delts |
| `lat_pulldown_cable` | 6A6C31A5 Lat Pulldown (Cable) | pull_vertical | lats | upper_back, biceps |
| `rdl_barbell` | 2B4B7310 Romanian Deadlift (Barbell) | hinge | hamstrings, glutes | erectors, adductors |
| `lateral_raise_dumbbell` | 422B08F1 Lateral Raise (Dumbbell) | shoulder_abduction | side_delts | none |
| `seated_leg_curl` | 11A123F3 Seated Leg Curl (Machine) | knee_flexion | hamstrings | none |
| `standing_calf_raise_machine` | E05C2C38 Standing Calf Raise (Machine) | plantar_flexion | calves | none |
| `overhead_press_dumbbell` | 6AC96645 Overhead Press (Dumbbell) | push_vertical | front_delts | side_delts, triceps |
| `cable_crunch` | 23A48484 Cable Crunch | trunk_flexion | abs | none |
| `rear_delt_fly_cable` | C315DC2A Rear Delt Reverse Fly (Cable) | shoulder_horizontal_abduction | rear_delts | upper_back |
| `triceps_rope_pushdown` | 94B7239B Triceps Rope Pushdown | elbow_extension | triceps | none |
| `biceps_curl_dumbbell` | 37FCC2BB Bicep Curl (Dumbbell) | elbow_flexion | biceps | forearms |
| `leg_press` | C7973E0E Leg Press (Machine) | squat | quads | glutes, adductors |
| `hip_thrust_barbell` | D57C2EC7 Hip Thrust (Barbell) | bridge | glutes | hamstrings |
| `cable_row_v` | 0393F233 Seated Cable Row - V Grip (Cable) | pull_horizontal | upper_back | lats, rear_delts, biceps |
| `goblet_squat` | 3D0C7C75 Goblet Squat | squat | quads, glutes | adductors |
| `back_extension_45` | 4F5866F8 Back Extension (Hyperextension) | hinge | glutes, erectors | hamstrings |
| `push_up` | 392887AA Push Up | push_horizontal | chest | triceps, front_delts |
| `chest_supported_row_db` | 914F3A96 Chest Supported Incline Row (Dumbbell) | pull_horizontal | upper_back | lats, rear_delts, biceps |
| `plank` | C6C9B8A0 Plank | trunk_bracing | abs | none |
| `face_pull` | BE640BA0 Face Pull | shoulder_horizontal_abduction | rear_delts | upper_back |
| `rdl_dumbbell` | 72CFFAD5 Romanian Deadlift (Dumbbell) | hinge | hamstrings, glutes | erectors |
| `crunch` | DCF3B31B Crunch | trunk_flexion | abs | none |
| `single_leg_calf_raise` | 238BA231 Single Leg Standing Calf Raise | plantar_flexion | calves | none |

**E1. A two-session week (plan mode): counts, roll-ups, balance, frequency, full-body checks.** Session A: `back_squat` 1 warm-up + 3, `bench_press_barbell` 3, `cable_row_bar` 3, `lateral_raise_dumbbell` 3, `seated_leg_curl` 2, `cable_crunch` 2. Session B: `rdl_barbell` 3, `overhead_press_dumbbell` 3, `lat_pulldown_cable` 3, `leg_press` 3, `rear_delt_fly_cable` 3, `standing_calf_raise_machine` 3, `biceps_curl_dumbbell` 2, `triceps_rope_pushdown` 2. Both are done once a week.

| Muscle | Weekly | Direct | Sessions trained |
| --- | --- | --- | --- |
| chest | 3 | 3 | 1 |
| front_delts | 4.5 | 3 | 2 |
| side_delts | 4.5 | 3 | 2 |
| rear_delts | 4.5 | 3 | 2 |
| lats | 6 | 6 | 2 |
| upper_back | 6 | 3 | 2 |
| biceps | 5 | 2 | 2 |
| triceps | 5 | 2 | 2 |
| forearms | 1 | 0 | 1 |
| abs | 2 | 2 | 1 |
| erectors | 3 | 0 | 2 |
| glutes | 7.5 | 6 | 2 |
| adductors | 4.5 | 0 | 2 |
| quads | 6 | 6 | 2 |
| hamstrings | 5 | 5 | 2 |
| calves | 3 | 3 | 1 |
| traps, abductors, neck | 0 | 0 | 0 |

- **Roll-ups (largest credit per set).** Regions: shoulders 12, back 7.5, arms 10, trunk 5, hips 7.5, thighs 11, chest 3, calves 3. The three delt heads sum to 13.5, but each overhead-press set counts once. Lats plus upper back would sum to 12, yet the back region is 7.5. `byHevyGroup.shoulders` is also 12.
- **Sides:** push 6 (bench 3, overhead press 3), pull 9 (row 3, pulldown 3, rear-delt fly 3), knee 6 (squat 3, leg press 3), hip 5 (RDL 3, leg curl 2). The lateral raise, crunch, calf raise, curl and pushdown count on no side. Push/pull is `pass` (9 ≤ max(6 + 2, 2 × 6) = 12; 6 ≤ max(11, 11.25)), and knee/hip is `pass` (6 ≤ max(5 + 2, 6.25) = 7).
- **Frequency warnings** (sessions trained below 2): abs, calves, chest. No major is at zero.
- **Full body.** Session A's slots are knee_dominant, upper_pull and upper_push, so `hip_dominant` is missing: the leg curl counts on the hip side for balance but fills no slot. If the profile restricted both `hinge` and `bridge`, A would report `hip_dominant:waived`. The pair check passes: the one pair {A, B} trains every major in at least one session.
- **Warm-up invariance:** deleting the warm-up set leaves every count identical.

**E2. Rotations stay exact.** (a) E1's sessions A and B alternate over three days a week, so each has `timesPerWeek` [3, 2]. Then D = 2: chest is scaled 9, which is 4.5 a week, and calves likewise 4.5. Chest is trained in A only, so its sessions trained are scaled 3, which is 1.5 a week, below 2: a frequency warning. Hamstrings: scaled 6, which is 3 a week. Sides scaled: push 18, pull 27, knee 18, hip 15, so push/pull is `pass` (27 ≤ max(18 + 4, 36)). (b) E4's fixed three sessions over five days a week, each [5, 3]. Then D = 3: quads are scaled 45, which is 15 a week, and calves 25, which is 8.33 a week. In floating point, 2 sets × 5/3 is 3.3333333333333335, so a test comparing float weekly values would be fragile, while scaled integers are exact.

**E3. Balance tolerance** (push over pull at most 5/4, pull over push at most 2/1, slack 2; knee and hip the same):

| Input | Result | Why |
| --- | --- | --- |
| push 18, pull 24 | pass | 24 ≤ max(20, 36) |
| push 12, pull 24 | pass | 24 ≤ max(14, 24) |
| push 12, pull 25 | fail | 25 > 24 |
| push 16, pull 12 | fail | 16 > max(14, 15) |
| push 15, pull 12 | pass | 15 ≤ 15 |
| push 25, pull 20 | pass | 25 ≤ 25 |
| push 26, pull 20 | fail | 26 > 25 |
| push 8, pull 6 | pass | 8 ≤ 6 + 2 (slack) |
| push 9, pull 6 | fail | 9 > max(8, 7.5) |
| push 2, pull 0 | pass | slack; the zero checks catch a plan with no pulling |
| push 3, pull 0 | fail | 3 > 2 |
| push 0, pull 0 | n/a | |
| knee 6, hip 12 | pass | 12 ≤ 12 |
| knee 6, hip 13; knee 6, hip 15 | fail, or `waived` when the profile restricts a knee pattern | 13 > 12 |
| D = 3: push 45, pull 55 | pass | |
| D = 3: push 56, pull 45 | pass | 4 × 56 = 224 ≤ max(4 × 51, 5 × 45 = 225) |
| D = 3: push 57, pull 45 / push 61, pull 45 | fail | 228 > 225; 244 > 225 |

The integer form avoids decimal traps: 0.2 × 24 evaluates to 4.800000000000001 in JavaScript.

**E4. A three-session full-body week.** Session A: `back_squat` 3, `rdl_barbell` 3, `bench_press_barbell` 3, `lat_pulldown_cable` 3, `lateral_raise_dumbbell` 2. Session B: `leg_press` 3, `hip_thrust_barbell` 3, `overhead_press_dumbbell` 3, `cable_row_v` 3, `standing_calf_raise_machine` 3. Session C: `goblet_squat` 3, `back_extension_45` 3, `push_up` 3, `chest_supported_row_db` 3, `plank` 2, `face_pull` 2.

| Per session (majors) | abs | biceps | calves | chest | glutes | hamstrings | lats | quads | rear_delts | side_delts | triceps | upper_back |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 0 | 1.5 | 0 | 3 | 6 | 3 | 3 | 3 | 0 | 2 | 1.5 | 1.5 |
| B | 0 | 1.5 | 3 | 0 | 4.5 | 1.5 | 1.5 | 3 | 1.5 | 1.5 | 1.5 | 3 |
| C | 2 | 1.5 | 0 | 3 | 6 | 1.5 | 1.5 | 3 | 3.5 | 0 | 1.5 | 4 |

- Every session has all four slots; the back extension is a `hinge` and fills C's hip slot.
- Pair failures: exactly **{A, B} missing abs** and **{A, C} missing calves**.
- Sides: push 9, pull 11, knee 9, hip 9, so both balance checks pass.
- **Fix:** add `crunch` 2 to A and `plank` 2 to B, and replace C's plank with `single_leg_calf_raise` 2. There are then no pair failures. The weekly majors are abs 4, biceps 4.5, calves 5, chest 6, glutes 16.5, hamstrings 6, lats 6, quads 9, rear_delts 5, side_delts 3.5, triceps 4.5, upper_back 8.5. The direct sets are abs 4, biceps 0, calves 5, chest 6, glutes 15, hamstrings 3, lats 3, quads 9, rear_delts 2, side_delts 2, triceps 0, upper_back 6. Sessions trained are 2 for abs, calves, chest, rear_delts and side_delts and 3 for the rest. The sides are unchanged. Glutes collect credit from every lower-body lift (16.5 against a beginner band of 6 to 10); whether that is above the band is the validator's call (T10).
- **Order independence (four sessions).** S1: `back_squat` 3, `rdl_barbell` 3, `bench_press_barbell` 3, `lat_pulldown_cable` 3, `standing_calf_raise_machine` 2. S2: `leg_press` 3, `hip_thrust_barbell` 3, `push_up` 3, `cable_row_v` 3, `crunch` 2. S3: `goblet_squat` 3, `rdl_dumbbell` 3, `overhead_press_dumbbell` 3, `chest_supported_row_db` 3, `plank` 2. S4: `back_squat` 3, `hip_thrust_barbell` 3, `bench_press_barbell` 3, `lat_pulldown_cable` 3, `standing_calf_raise_machine` 2. The failures are exactly {S1, S2} side_delts; {S1, S4} abs, rear_delts, side_delts; {S2, S3} calves; and {S2, S4} side_delts. The last pair is not adjacent in any order, so only the all-pairs rule catches it; {S1, S3} passes.

**E5. History fallback over a 4-week window** (history mode). Only Cable Crunch 23A48484 is a database entry here. Two synthetic custom templates exist: "My Lateral Raise" (shoulders; no secondaries; the user confirmed the override `{primary: [side_delts], pattern: shoulder_abduction}`) and "Bench (gym 2)", aliased by the user to `bench_press_barbell`. The logs are:

- Hex Press (Dumbbell) BE89C631 (chest; shoulders, triceps): 2 warm-ups + 12 sets
- Arnold Press (Dumbbell) A69FF221 (shoulders; triceps): 8
- Lateral Band Walks EC02979E (glutes; abductors): 6
- Kettlebell Swing F8A0FCCA (full_body): 10
- Kettlebell High Pull 9B13BA4B (full_body; traps): 4
- Treadmill 243710DE (cardio): 4
- Warm Up 79EF4E4F: 4
- Deadlift (Barbell) C6272009 (glutes; hamstrings, quadriceps, lower_back, upper_back, lats, traps): 8
- Cable Crunch: 6 + 1 set with 0 reps
- "My Lateral Raise": 9
- "Bench (gym 2)": 5
- an id unknown to the catalog and to GET by id, logged as "Old exercise (deleted)": 2

Outputs:

- 4-week totals: chest 17, glutes 14, triceps 12.5, side_delts 9, abs 6, traps 6, erectors 4, hamstrings 4, lats 4, quads 4, upper_back 4, abductors 3, front_delts 2.5.
- Buckets: `delts_unspecified` 14 (Hex Press 12 × 0.5 + Arnold Press 8 × 1), `unattributed` 16 (Kettlebell Swing 10, Kettlebell High Pull 4, the unknown id 2, title kept).
- Excluded: Treadmill 4 (cardio), Warm Up 4 (non-training). The warm-up sets and the 0-rep set count nothing.
- Direct: chest 17, glutes 14, side_delts 9, abs 6. Sides: push 5, from the aliased bench only; fallback exercises have no side.
- `byHevyGroup.shoulders` = 25.5 (Hex Press 6 + Arnold Press 8 + override 9 + the aliased bench's front delts 2.5).
- Weekly averages (÷ 4): chest 4.25, triceps 3.125, glutes 3.5, side_delts 2.25, abs 1.5, traps 1.5, erectors, hamstrings, lats, quads and upper_back 1 each, abductors 0.75, front_delts 0.625; the buckets are 3.5 and 4.

*Test:* `front_delts`, `side_delts` and `rear_delts` receive nothing from Hex Press or Arnold Press. Lateral Band Walks credit glutes, following Hevy's filing, until the user confirms an override.

**E6. Coverage on a toy database** (minimal kit; JF as in T11).

- **(a)** Inputs: Lateral Raise (Cable) BE289E45 (cable, low, shoulder 1, `cable_station`), Lateral Raise (Machine) D5D0354D (machine, low, shoulder 1), Upright Row (Barbell) 7AB9A362 (barbell, moderate, shoulder 3), Seated Leg Curl (Machine) 11A123F3 and Lying Leg Curl (Machine) B8127AD1 (machine, low, knee 1), Squat (Barbell) D04AC939 (barbell, moderate; lower back, hip and knee 2), Front Squat 5046D0A9 (barbell, high; wrist 3, knee 2), Squat (Smith Machine) DDCC3821 (smith, low, knee 2), plus an unresolved custom "Goblet Squat (custom)" (dumbbell, low).
  - `muscle:side_delts`: 3 options, classes barbell, cable, machine; C3 witness `lateral_raise_cable`; **fails C4**.
  - `pattern:knee_flexion`: 2 options, 1 class; **fails C1, C2 and C4**.
  - `pattern:squat`: 3 options (the unresolved entry is not counted), classes barbell and smith; C3 witness `squat_smith`; **fails C4**.
- **(b)** Adding Lateral Raise (Band) DF200976 (band, low, `resistance_bands`) and Nordic Hamstrings Curls 108D7A14 (bodyweight, high, knee 2, `foot_anchor`) gives:
  - `muscle:side_delts` passes: 4 options, 4 classes, C3 and C4 witness `lateral_raise_band`.
  - `pattern:knee_flexion` passes: 3 options, bodyweight and machine; C3 witness `lying_leg_curl`, C4 witness `nordic_curl`.
  - `pattern:squat` still fails C4.
- **JF:** squat_barbell false (three regions at 2), nordic_curl true (one region at 2), upright_row false (shoulder 3), front_squat false (wrist 3).

**E7. Availability.** A home gym listing {dumbbells, adjustable_bench, resistance_bands, pull_up_bar} closes to {adjustable_bench, dumbbells, flat_bench, floor, foot_anchor, household_surface, pull_up_bar, resistance_bands, wall}.

| Entry (requires) | Home | Commercial, Smith excluded | Same, hack squat confirmed | Limited, nothing listed | Minimal kit |
| --- | --- | --- | --- | --- | --- |
| barbell bench `[[barbell],[flat_bench],[rack]]` | no (missing `[[barbell],[rack]]`) | yes | yes | no | no |
| incline dumbbell press `[[dumbbells],[adjustable_bench]]` | yes | yes | yes | no | no |
| band pulldown `[[resistance_bands]]` | yes | **no** (bands vary) | no | no | yes |
| cable pulldown `[[pulldown_row_station, cable_station]]` | no | yes | yes | no | no |
| pull-up `[[pull_up_bar]]` | yes | yes | yes | no | no |
| push-up `[[floor]]` | yes | yes | yes | yes | yes |
| inverted row `[[rack, smith_machine],[barbell, smith_machine]]` | no | yes | yes | no | no |
| Nordic curl `[[foot_anchor]]` | yes | yes | yes | yes | yes |
| hack squat `[[hack_squat_machine]]` | no | **no** (varies) | yes | no | no |
| Smith squat `[[smith_machine]]` | no | **no** (excluded) | no | no | no |
| dumbbell Bulgarian split squat `[[dumbbells],[household_surface]]` | yes | yes | yes | no | yes |

With a rack and a pull-up bar but no barbell, the inverted row is **unavailable**: the second clause fails.

**E8. Load classes and smallest steps** (default grids unless stated).

- Load class from type and class:
  - Squat (Barbell) → `barbell`; an EZ-bar curl → `ez_bar`; Lat Pulldown (Cable) → `machine`; a plate-loaded leg press → `plate_loaded`; Squat (Smith Machine) → `plate_loaded`.
  - Pull Up (Weighted) → `added_load`; Pull Up (Assisted) and Pull Up (Band) → `assistance`; Push Up and Plank → `none`; Lateral Raise (Band) (`weight_reps`, band) → `none`.
  - Sissy Squat (Weighted) (`weight_reps`, bodyweight) → `added_load`; Farmers Walk (`short_distance_weight`, dumbbell) → `dumbbell`; Russian Twist (Weighted) (plate) → `plate_held`; Sled Push (other, stated) → `plate_loaded`.
- Steps:
  - Barbell: 2.5 kg; with 0.5 kg plates 1 kg; 5 lb; with 1.25 lb plates 2.5 lb. `plate_loaded`: 2.5 kg.
  - Added load: 1.25 kg and 2.5 lb. Machine: 5 kg; with an add-on reported as a 2.5 kg step, 2.5 kg; 10 lb. Assistance: 5 kg.
  - Dumbbell, default list: 2.5 kg with no current load and at 10 kg; 5 lb at 25 lb. With the user's list 2, 4, 6, 8, 10, 12.5, 15, 17.5, 20: 2.5 kg at 10 and `capped` at 20.
  - Kettlebell: 2 kg at 4, 4 kg at 16, `capped` at 32, 3 lb at 50 (the next bell is 53). Held plate: 5 kg at 5 (next 10), 10 lb at 25 (next 35). `none`: ordinal.
- Relative step: 2.5 / 5 = 0.5 for a 5 kg lateral raise (the brief's widen-the-range case), 2.5 / 30 ≈ 0.0833 for a 30 kg dumbbell press, 5 / 20 = 0.25 for a 20 kg cable exercise.

**E9. Run-time resolution against a synthetic user catalog.** The catalog holds the built-ins 422B08F1 "Lateral Raise (Dumbbell)", CC55119B "Cable Core Pallof Press", B5D3A742 "Bulgarian Split Squat (Dumbbell)", 729237D1 "Pull Up (Weighted)" typed with the create-side `bodyweight_reps`, F5DEF1EB "Sissy Squat (Weighted)" (`weight_reps`) and 38FC1AB9 "Box Squat (Barbell)". Built-in D04AC939 is absent. The custom templates are "Cable External Rotation", two "Adductor Side Plank", "Rev Nordic (my version)" and "Squat (Barbell)". `links.entries = {reverse_nordic: <Rev Nordic id>}` and `links.aliases = {<Cable External Rotation id>: lateral_raise_dumbbell, <c-my-raise>: lateral_raise_dumbbell}`.

| Entry (stored) | Result |
| --- | --- |
| `lateral_raise_dumbbell` 422B08F1, same title | available via id, no drift |
| `pallof_press_cable` CC55119B, stored "Cable Core Palloff Press" | available via id; `titleDrift` stored "Cable Core Palloff Press", live "Cable Core Pallof Press" |
| `bulgarian_split_squat_db` stale id 0000AAAA, "Bulgarian Split Squat (Dumbbell)" | available via `title_builtin` → B5D3A742 |
| `split_squat_lowercase` stale id, "bulgarian split squat (dumbbell)" | **unavailable** `not_found` (case-sensitive) |
| `pull_up_weighted` 729237D1, `bodyweight_weighted` | available via id (create-side spelling normalised) |
| `sissy_squat` F5DEF1EB stored `bodyweight_weighted` | **unavailable** `type_changed` |
| `external_rotation_cable` unresolved, "Cable External Rotation", `weight_reps` | available via `title_custom` |
| `adductor_side_plank` unresolved, "Adductor Side Plank" | **unavailable** `ambiguous_title`, two candidates |
| `reverse_nordic` unresolved, "Reverse Nordic" | available via `user_link` |
| `back_squat` D04AC939 (absent), "Squat (Barbell)" | available via `title_custom` (no built-in has the title) |
| `box_squat_barbell` 38FC1AB9, aliases [F2FCE72D] | available via id |

`templateToEntry` maps F2FCE72D → `box_squat_barbell` (the database alias) and `c-my-raise` → `lateral_raise_dumbbell`. The user alias on the "Cable External Rotation" template is ignored, because `external_rotation_cable` already holds that template. **Duplicates:** an entry `bss_db_current` stored as B5D3A742 resolves via id and keeps the template, so `bulgarian_split_squat_db` (title match) becomes `duplicate_template` with `keptBy` `bss_db_current`. **Local-only mode:** `lateral_raise_dumbbell` is `available_unverified`, and `external_rotation_cable` is unavailable (`no_catalog`).

**E10. Build-time mapping check** (catalog mode uses the real built-in metadata; the library marks F2FCE72D archived and spells 729237D1's type `bodyweight_reps`).

| Entry | Consistency mode | Catalog mode |
| --- | --- | --- |
| `face_pull` BE640BA0, rear_delts; upper_back; cable | clean | clean |
| `pallof_press_cable` CC55119B stored "Cable Core Palloff Press" | clean | ERROR title drift: keep the id, update the stored title |
| `box_squat_old` F2FCE72D "Box Squat" | ERROR maps to archived template | the same |
| `lateral_raise_typo` 75A4F6C4 (Leg Extension (Machine)) with primary side_delts | ERROR no overlap ({shoulders} vs {quadriceps}) | the same |
| `farmers_walk` 50C613D0, forearms, traps; abs; dumbbell | INFO overlap skipped (Hevy primary full_body); WARN class dumbbell vs Hevy `other` | the same |
| `dumbbell_row_upper_back` F1E57334, upper_back; rear_delts, biceps | WARN Hevy primary lats not among the entry's muscles | the same |
| `pull_up_weighted` 729237D1 `bodyweight_weighted` | clean | clean (create-side spelling normalised) |
| `face_pull_stale` stored id DEADBEEF, title "Face Pull" | clean | ERROR stale id; exact title matches BE640BA0: update templateId |
| `adductor_side_plank` unresolved | clean | clean (no built-in has the title) |
| `glute_bridge_flagged` unresolved, customTitle "Glute Bridge" | clean | ERROR flagged unresolved but built-in CDA23948 has this exact title |
| `treadmill_walk` 243710DE `distance_duration` | ERROR type not plannable; INFO overlap skipped (cardio) | the same |

Variants:

- `dumbbell_row_upper_back` with `reviewOk` muscles → nothing printed.
- `farmers_walk` with `reviewOk` equipment → only the INFO line.
- Two entries on 422B08F1 → ERROR on the second: template already used by the first.
- `face_pull` whose stored snapshot lists no secondaries → WARN: stored snapshot differs from catalog metadata.
- `box_squat_barbell` 38FC1AB9 with alias F2FCE72D → clean. With alias D04AC939 → WARN: the alias is an active built-in ("Squat (Barbell)"), so history under it counts as this entry.

**E11. Entry anatomy checks (T2).**

| Entry | Result |
| --- | --- |
| a lateral raise (`shoulder_abduction`) with primary chest | `primary chest not allowed for shoulder_abduction` |
| a curl (`elbow_flexion`) with primaries biceps, forearms | `isolation pattern elbow_flexion needs exactly 1 primary, has 2` |
| a row (`pull_horizontal`) with primaries upper_back, lats, rear_delts, biceps | `primary count 4 outside 1..3`; `primary biceps not allowed for pull_horizontal` |
| an incline press with primary front_delts and tag `chest_upper` | `emphasis chest_upper needs primary chest` |
| a squat listing quads as primary and secondary | `quads is both primary and secondary` |
| a hanging leg raise (`trunk_flexion`), primary abs, secondary forearms | passes |
| an incline press, primary chest, secondary front_delts, triceps, tag `chest_upper` | passes |

**E12. Equipment pre-fill (T12).** In the context, Goblet Squat requires `[[dumbbells, kettlebells]]`, Push Up `[[floor]]`, Lat Pulldown (Band) `[[resistance_bands]]`, Dumbbell Row `[[dumbbells], [flat_bench, household_surface]]` and Leg Press (Machine) `[[leg_press]]`. Bicep Curl (Barbell) A5AC6449 and Chest Press (Machine) 7EB3F7C3 are not in the context, so they fall back to Hevy's equipment. A home workout logs Goblet Squat, Push Up, Lat Pulldown (Band), Dumbbell Row and Bicep Curl (Barbell). A gym workout logs Leg Press, Chest Press (Machine) and Dumbbell Row.

- Six home and two gym workouts: `locationGuess` home_gym; gymSessions 2 of 8; items: dumbbells 8, barbell 6, resistance_bands 6, leg_press 2, @machine 2.
- Two home and six gym workouts: commercial_gym; 6 of 8; items: dumbbells 8, @machine 6, leg_press 6, barbell 2, resistance_bands 2.

The goblet squat's two-item clause gives no evidence; floor and household items are never listed.

## 7. Test list

Each test is a `node --test` unit test unless marked; R-ids name the requirement it serves.

1. T1 passes on the shipped taxonomy and fails, naming the rule, on: a duplicate id; a muscle with an unknown Hevy group; a Hevy anatomical group with no fine muscle; a slot listing a pattern of the wrong side; an implication cycle; a region overlap; a fallback map missing one of the 20 values.
2. T2: each row of E11; an unknown item in `requires`; an empty clause; `loadClass` none on a `weight_reps` dumbbell entry; `reps_only` with `added_load`; a resolved entry without `snapshot` or `verifiedAt`; two entries sharing a template id (R-05-012, R-05-015, R-05-016, R-05-019, R-05-020, R-05-081).
3. T3 consistency mode: every E10 row in the consistency column, run with no catalog files present (§12.1).
4. T3 catalog mode: every E10 row and variant in the catalog column, including the create-side type normalisation (R-05-013, R-05-014, R-05-067, R-05-070 to R-05-072, R-05-092, R-05-093).
5. T4: every E9 row; the duplicate rule; local-only mode; an unknown or `floors_duration` type in the catalog marks the entry unavailable without throwing (R-05-068, R-05-069, R-05-073, R-05-074, R-05-076, R-05-077).
6. T4 never format-checks ids: an 8-character non-hex built-in id (32HKJ34K Walking Lunge) and a 36-character custom id both resolve (H-EX-5).
7. T5: every E7 cell; exclusion applied after closure; the inventory rejects an unknown item (R-01-024, R-07-056).
8. T6: every E8 value, in kg and lb, including `capped` (R-05-027, R-06-055, R-07-105).
9. T7 and T8: E1 (every number), warm-up invariance (R-06-038), E5 (every number), blank and unknown set types, a secondary repeated as primary, `full_body` with a secondary (R-05-078, R-06-005 to R-06-007, R-11-070).
10. T8 exactness: E2 (a) and (b) with strict equality on scaled values.
11. T9: every E3 row, including the waiver (R-06-039, R-06-040, R-11-058, R-11-059).
12. T10 frequency: E1's warnings for abs, calves and chest; E2 (a)'s chest warning; no warning on a one-day plan (R-06-013 to R-06-015).
13. T10 neglected work: a plan without face pulls or reverse flys fails `rear_delts` direct work; the same plan with the rear-delt opt-out passes (R-06-041 to R-06-046).
14. T10 zero check: a plan with no hamstring-primary or hamstring-secondary sets is blocked unless hamstrings are excluded (R-11-057).
15. T10 full body: E1's missing slot and its waiver; E4's exact pair failures and the fix; the four-session all-pairs case; a one-session plan missing calves; a profile with 3 exercises per session gets the "use 4" finding (R-06-087 to R-06-095, R-06-097 to R-06-099, R-11-060, R-11-071).
16. T11: every E6 line; one test per condition, each with a database missing exactly that condition (R-05-083 to R-05-088); scope S1 fails when no Smith entry exists, and S2 fails when no high-skill entry exists (R-05-003, R-05-004).
17. T11 monotonicity: for random subsets of a passing toy database, a unit's pass never turns to fail when entries are added.
18. T12: both E12 cases; a history of only dumbbell and bodyweight exercises pre-fills only those items (R-07-010).
19. T13: the projection of an unresolved `bodyweight_weighted` entry has `exercise_type` `bodyweight_reps`, `muscle_group` from its first primary, and sorted `other_muscles` without the primary's group.
20. Overrides and aliases: a confirmed override changes credits, side and slot; an alias makes history count as the entry; an alias never takes a template an entry holds (E9).
21. Command: the §5 validation script, in consistency mode, exits 0 on the shipped database from a fresh clone; in catalog mode on the maintainer's machine it exits 0 and prints the coverage report (R-05-079, R-05-080, §12.1, §12.2).
22. Review (not automated): the shipped database's tight units (section 9 and Appendix A) still pass, and the anatomy of every entry used as a C3 or C4 witness is reviewed by a non-author.

## 8. Alternatives considered

1. **A finer counting grain: 22 muscles with brachialis, obliques and a credit-only hip-flexor counter** (anatomy-first). Not chosen: no rule reads the extra counters. Hammer curls would credit an arms focus only 0.5, and Hevy's single `biceps` and `abdominals` groups would force the fallback to guess splits. Emphasis tags keep the distinctions where they matter, in selection.
2. **Hevy's 17 groups only, with no delt split.** Not chosen: §5 requires front, side and rear delts, and rear delts are a neglected area.
3. **A joint-action layer (42 actions) checking every entry's muscles against its pattern** (anatomy-first). Replaced by per-pattern `allowedPrimary` lists, which catch the same gross errors (E11) with far less data to curate.
4. **A single `isolation` pattern, single-leg as a field only, carries inside trunk bracing** (rules-first). Not chosen: the question and R-05-002 name single-leg, carries and isolation patterns. One isolation pattern makes the §5 rule vacuous for isolation work. Per-joint-action isolation patterns cost little, since most duplicate a muscle unit that is already covered.
5. **A separate spinal-extension pattern.** Not chosen: Hevy has only four lower-back built-ins (three back extensions and the superman), so splitting them by coaching nuance would let coverage hinge on curation. All back extensions are `hinge`, and the erectors stay covered as a muscle unit.
6. **Signature rules for Hevy's `shoulders` group** (anatomy-first: press, upright row and posterior heuristics, 27 of 29 right on built-ins). Not chosen for counting. All 12 lateral- and front-raise built-ins have empty secondaries, so any default split credits the wrong head half the time, and the heuristics misread Kettlebell Halo, Shoulder Taps and Clamshell. A guessed credit could also hide a real zero for a user-insisted exercise. The skill may still use such signatures to propose an override, which the user confirms.
7. **A symmetric balance tolerance** (anatomy-first: max ≤ 1.5 × min + 2). Not chosen: it lets push reach 1.5 times pull, which is the shoulder-unfriendly direction, and it has no injury waiver.
8. **A strict minimal kit without weights** (rules-first: bands and a step). Not chosen: 6 units (traps, forearms, carry, shrug, straight-arm pull, wrist and grip) have no weight-free built-in, so the rule could only pass with custom templates, which H-EX-6 says to avoid. The no-weights column stays as advice.
9. **Coverage for major muscles only** (rules-first). Not chosen: §5's validation sentence says "every muscle group". Covering all 19 fine muscles implies covering every Hevy group, and it is satisfiable (Appendix A).
10. **Several entries per template** (equipment variants of one Hevy exercise). Not chosen: history attribution must be unique, and "three options" should mean three exercises.
11. **A `commercial_machines` umbrella item and a 2.5 kg cable default** (rules-first). Not chosen: the umbrella would prescribe machines a gym may lack, and a 2.5 kg default may prescribe stack loads that do not exist. The standard and varies split and the strength design's 5 kg / 10 lb stack grid are the conservative choices.
12. **A function-coverage advisory** (anatomy-first: "quads: no knee-extension work") and **an RPE floor for hard sets.** Not adopted in version 1: no §6 rule reads them. Emphasis tags and the stored `rpe` make both addable later.
13. **`trainedMin` 1.5** (rules-first). The default is 1.0, one effective set, which is easier to explain. The rules file may raise it.

## 9. Open questions

1. **How the band applies to small majors** (side and rear delts, biceps, triceps, calves, abs). A uniform floor on all 12 majors makes small plans infeasible: E4's fixed 49-set week leaves side_delts at 3.5 and rear_delts at 5. This is evidence-dependent: sourced in the rules file. **Safe default until settled:** `bandFloorMultiplier` large 1, small 1/2, so the time cap (§1 priority 2) is not broken to chase small-muscle floors.
2. **`trainedMin` for the full-body pair and frequency checks.** R-06-013's test expects the generator to give each major *direct* work in two sessions, while the validator counts fractional credit. **Safe default:** the validator uses 1.0 fractional sets, and the generator aims for direct work; the rules file may raise the threshold.
3. **The joint-stress scale** must match the database schema's. **Default:** this design's 0 to 3 per §5 region; if the schema uses another scale, JF becomes "no region at the top level, at most one at the level below".
4. **Held-plate grid.** The strength design's default grid table has no row for a single held plate. **Default:** the `plate_held` list of section 2.3, rounding down per the strength design's J4. The lead should add the row to that design when merging DESIGN.md.
5. **Commercial-gym membership** ("standard" versus "varies") is judgement. **Safe default:** a doubtful item is "varies" and is asked about before use; persona runs and users' exclusions refine the list.
6. **Generous Hevy secondary lists** (Deadlift (Barbell) has 6) inflate fallback credit for non-database exercises. **Default:** 0.5 each, as Hevy's own statistic does. History volume is informational and never decides a validator check, except for a user-insisted exercise without an override.

Cross-design note for the lead (not a question): the strength design's example `movementPattern: "horizontal_press"` and its `unilateral` boolean refer to this design's `movementPattern` (id `push_horizontal`) and `unilateral` fields.

## Appendix A. Evidence

**Catalog facts** (the 451 built-ins of `.cache/live/2026-11-20/exercise-templates.json`, `is_custom: false`; archived flags from the web-library snapshot):

- Primary groups: quadriceps 54, chest 49, abdominals 46, full_body 46, shoulders 43, biceps 33, glutes 29, triceps 27, upper_back 26, lats 26, cardio 24, calves 12, hamstrings 12, forearms 6, traps 5, lower_back 4, neck 4, abductors 2, adductors 2, other 1.
- 199 built-ins have an empty secondary list. Equipment and filing are as in section 2.3.
- 53 built-ins list `shoulders` as a secondary. All but five have a chest or triceps primary; the five are Bird Dog, Cable Core Pallof Press, Landmine 180, Overhead Dumbbell Lunge and Wrist Roller. All 6 lateral raises and all 6 front raises have empty secondaries. Kettlebell High Pull is the only `full_body` built-in with a secondary (traps).
- Absent: no external-rotation, tibialis, Copenhagen, slider-curl or band-shrug template; Hammer Curl (Band) is the only band curl.
- Thin groups: the only carries are Farmers Walk 50C613D0 and Suitcase Carry (Dumbbell) 7593855D, plus Sled Push AC0A1BF3 and Sled Pull 7D1BD41D. The adductor and abductor primaries are only the cable and machine templates, though Lateral Lunge F2A37357 exists.
- Archived: 4377A52A Stair Machine, F2FCE72D Box Squat, 50C613D9 Farmers Walk (Distance Duration), 7757171F Sled Push (Duration). The 22 templates flagged `hundred_percent_bodyweight_exercise` match PLATFORM-FACTS 4.3. Every template id cited in either draft exists among the built-ins or is a deliberate synthetic or archived id.

**Fallback over all 451 built-ins** (T7): 337 credit a fine muscle as primary, 43 send the primary to `delts_unspecified`, 46 are `unattributed` (45 with no credit, and Kettlebell High Pull, which credits traps), and 25 are excluded (24 cardio and Warm Up).

**Coverage feasibility.** I labelled 148 candidate built-ins (distinct templates) with a pattern, primaries, class, skill, joint ratings and requirements. The labels are my judgement, made before the database exists, and the database's own ratings decide. Run through T11, **46 of 46 units pass**. The tight units, with exactly 3 options or only 2 classes, are `muscle:adductors` (3: Hip Adduction (Machine), Hip Adduction (Cable), Lateral Lunge), `muscle:neck` and `pattern:neck` (bodyweight and plate), `pattern:carry` (dumbbell and other; it needs both sled entries), `pattern:knee_extension` and `pattern:knee_flexion` (bodyweight and machine). The units with no weight-free option are traps, forearms, carry, scapular_elevation, shoulder_extension and wrist_and_grip.

**Literature.** Kubo K, Ikebukuro T, Yata H. Effects of squat training with different depths on lower limb muscle volumes. Eur J Appl Physiol 2019, PMID 31230110, doi 10.1007/s00421-019-04181-y. I opened the abstract through the Europe PMC REST API on 2026-11-21. The specific claim: knee-extensor volume increased (4.9 % full, 4.6 % half squat), adductor and gluteus maximus volume increased (6.2 % and 6.7 % in the full-squat group), and "that of rectus femoris and hamstring muscles did not change in either group". n = 17 men.

**Commands** (run from `.tmp/judge-taxonomy-and-mapping/` with `node`; the scripts were deleted afterwards, as build rule 7 requires):

- Catalog tallies over the built-ins (equipment, type, primary, empty secondaries, cable and Smith filing, bodyweight stations, shoulders secondaries, raises, absent templates, thin groups), and an id check of both drafts.
- `node feasibility.mjs` printed "candidates 148; distinct templates 148; label problems 0" and "units 46; pass 46; overall true", exit 0.
- `node examples.mjs` exits 0; every number in section 6 is its output. It uses the scratch reference implementation `ref.mjs` of T2 to T12.
- Fallback tally: `{"primary_to_fine_muscle":337,"excluded:cardio":24,"primary_to_delts_bucket":43,"unattributed":45,"unattributed_primary_with_secondary_credit":1,"excluded:non_training":1}`.
- `curl` of `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=EXT_ID:31230110%20AND%20SRC:MED&resultType=core&format=json` (the abstract above).

**Not verified:**

- Coverage for the real database, which does not exist yet.
- The commercial membership of each item.
- Whether built-in ids, titles and the type vocabulary stay as of 2026-11-20 (T3 catalog mode and T4 report drift).
- The strength design's default grids, which are its own engineering choice.

## Appendix B. Provenance and corrections

**Kept from the rules-first draft:**

- The frame: every distinction is read by a rule or check.
- The counting grain, the `delts_unspecified` bucket with user-confirmed overrides and aliases, and the asymmetric balance tolerance with the injury waiver.
- Exact rational arithmetic for rotations.
- The build-time check with `reviewOk`, the local-only mode, lift families and the equipment pre-fill.

**Kept from the anatomy-first draft:**

- The pattern vocabulary (single-leg, carry, trunk and isolation patterns).
- Equipment items with standard and varies status, and the kits, including the minimal kit with dumbbells and the no-weights advisory.
- The largest-credit-per-set roll-ups and the joint-friendly definition.
- The consistency mode for fresh clones and the catalog-backed feasibility check.

**Corrections made here:**

1. The anatomy-first draft classified sled push and pull as carries, but its own anatomy check would reject their real prime movers (quads, glutes) as carry primaries. Here `carry` allows them.
2. The anatomy-first draft defined a class as "the main resistance source" yet made `suspension` a class for bodyweight straps. The class rule (2.3) resolves this.
3. The anatomy-first draft's shoulder fallback split raises 0.5 and 0.5 between front and side delts, although no raise built-in has a secondary. The bucket replaces it.
4. The anatomy-first draft listed Sissy Squat (Weighted), a held-load template, as a no-weights witness; here the no-weights witness is Wall Sit.
5. The anatomy-first draft's adductor coverage relied on sumo squats listing adductors as a primary. Here the minimal witness is Lateral Lunge, and the unit is flagged as tight.
6. The rules-first draft dropped single-leg, carry and isolation patterns, contrary to the question and R-05-002. They are restored.
7. The rules-first draft covered only major muscles, and its bands-only kit was never checked against the catalog (6 units have no weight-free built-in). Here every fine muscle is covered, and feasibility is checked.
8. The rules-first draft's mapping check needed the git-ignored catalog, so the §5 script could not pass on a fresh clone (§12.1). Consistency mode was added.
9. The rules-first draft's 2.5 kg cable default and `commercial_machines` umbrella were less conservative. Both are replaced.
10. Both drafts' dumbbell default (2 kg steps) and the anatomy-first kettlebell list differed from the final strength design's grids. They are aligned to it.
11. The rules-first draft's `trunk_flexion` also held twists and side bends; they are now `trunk_rotation`.
12. Neither draft mapped history under archived built-ins to an entry, which the strength design's `aliases` expect. Database-level `aliases` were added.

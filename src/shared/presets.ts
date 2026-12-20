import type { CanovaccioPacket } from "./types.js";

/**
 * Built-in presets grounded directly in the repository's /idea/ specification files:
 * - "The Spare Key" from 02.Schemas_Prompts.md & 03.Playwright.md
 * - "The Farm at Dusk" from 06.WhiteWords_Integration.md (Wizard of Oz demo DB)
 */
export const PRESET_PACKETS: CanovaccioPacket[] = [
  {
    id: "spare-key",
    title: "The Spare Key",
    scene_slug: "the-spare-key",
    source_format: "standalone",
    format_mode: "Screenplay",
    spine:
      "Elena drops by Marco's apartment late in the rain to verify whether he found out she entered his flat on Tuesday; both hide what they actually know while testing the other's nerve.",
    start_polarity: "Polite Guardedness",
    end_polarity: "Exposed Suspicion",
    soft_beats: [
      "Elena enters deflecting with small talk while concealing her soaked shoes and nerves.",
      "Marco probes about her commute or the spare key without revealing he knows about Tuesday.",
      "One sharp pivot or silent standoff exposes that both know more than they are admitting.",
      "Scene buttons on an unanswered accusation or concrete threat around the key.",
    ],
    continuity_warnings: [
      "Neither sibling admits aloud what was taken on Tuesday.",
      "The ceramic frog is on the porch outside — nobody can grab it from inside the kitchen.",
    ],
    opening_description:
      "Heavy rain drums on the skylight. Marco stands by the window with his back to the room. Elena sits at the kitchen table in a wet coat, holding nothing. A half-full whiskey bottle rests on the table. Elena keeps the spare keys hidden in her coat pocket.",
    value_turn: {
      value: "trust",
      from: "guarded truce",
      to: "open suspicion",
      plot: "main",
    },
    actors: [
      {
        id: "elena",
        name: "Elena",
        story_role: "Protagonist",
        voice_profile: "Clipped, alert, covers panic with brisk sarcasm and sideways pivots.",
        super_objective: "Protect her secret about what happened on Tuesday night before Marco goes to Rome.",
        scene_objective: "Find out whether Marco knows she used the spare key — without tipping her hand.",
        hidden_secret: "She let herself into Marco's apartment on Tuesday using the spare key from the porch frog, and she still has the keys in her coat pocket.",
        friction: 8,
        tactic_ladder: ["DEFLECT", "CHARM", "ACCUSE", "INTIMIDATE", "WITHDRAW"],
        entry_state: "Out of breath, soaked boots, hands slightly trembling.",
        initial_position: "kitchen_table",
        knowledge: [
          "Marco claims he was in Rome on Tuesday.",
          "The whiskey bottle is half-empty and she knows he only drinks when nervous.",
          "The spare keys are inside her own coat pocket right now.",
        ],
      },
      {
        id: "marco",
        name: "Marco",
        story_role: "Antagonist",
        voice_profile: "Flat, unhurried, lets silence do the heavy lifting, never answers a question straight.",
        super_objective: "Keep Elena from discovering why he lied about being in Rome.",
        scene_objective: "Force Elena to reveal whether she went into his apartment while keeping his own composure icy.",
        hidden_secret: "He was NOT out of contact on Tuesday — he saw muddy prints near the sink and suspects Elena took the keys.",
        friction: 9,
        tactic_ladder: ["PROBE", "WITHDRAW", "DEFLECT", "INTIMIDATE", "ACCUSE"],
        entry_state: "Watching the rain streak the window, tapping cigarette ash into the sink.",
        initial_position: "window",
        knowledge: [
          "He always kept the spare key under the ceramic frog on the porch.",
          "Elena's boots are soaked and mud-streaked from somewhere farther than a cab.",
          "Clean glasses are in the left cupboard.",
        ],
      },
    ],
    relationships: [
      {
        id: "elena-marco",
        name: "Elena & Marco",
        characters: ["elena", "marco"],
        perspectives: {
          elena: {
            label: "Marco",
            feeling: "Loves him, never trusts him when money or family history is involved.",
            type: "family",
            strength: -0.3,
            secret: false,
          },
          marco: {
            label: "Elena",
            feeling: "Protects her by keeping her in the dark; quietly furious she keeps digging.",
            type: "family",
            strength: -0.5,
            secret: true,
          },
        },
        tension_note: "Both are protecting secrets about Tuesday; whoever speaks directly first loses leverage.",
        history_note: "Two estranged siblings circling the same unspoken betrayal.",
      },
    ],
    stage: {
      location_slug: "marcos-apartment",
      location_name: "MARCO'S APARTMENT",
      int_ext: "INT.",
      place: "KITCHEN",
      time_of_day: "NIGHT",
      zones: ["window", "kitchen_table", "sink", "left_cupboard", "doorway"],
      initial_props: {
        whiskey_bottle: { location: "kitchen_table", state: "half_full, capped" },
        spare_keys: { location: "elena_pocket", state: "hidden" },
        ceramic_frog: { location: "porch_outside", state: "unreachable from inside" },
        wet_coat: { location: "elena_shoulders", state: "soaked" },
      },
      atmosphere: "Heavy rain drumming on the skylight. Streetlights smear across wet glass.",
      world_rules: [
        "Realistic contemporary apartment — no hidden weapons or supernatural exits.",
        "The ceramic frog is outside on the porch, not inside the kitchen.",
        "Whiskey bottle is capped until an actor explicitly uncaps it.",
      ],
      offstage_pressures: [
        "Radiator clanks violently every few minutes.",
        "Sirens drift down the wet avenue two blocks away.",
        "A neighbor's footsteps could pass the hallway door at any moment.",
      ],
    },
  },
  {
    id: "farm-at-dusk",
    title: "The Farm at Dusk",
    scene_slug: "the-farm-at-dusk",
    source_format: "white_words",
    format_mode: "Screenplay",
    spine:
      "Dorothy tests whether Aunt Em can imagine leaving Kansas — asking indirectly whether it is allowed to want out — while Em refuses the emotional question with practical duty until the conversation closes on the dog.",
    start_polarity: "home",
    end_polarity: "wandering",
    soft_beats: [
      "Dorothy opens gently from the table, testing whether Em will turn around from the stove.",
      "Dorothy asks an oblique question about being somewhere else; Em deflects into chores or the mortgage.",
      "The gap widens: Dorothy wants reassurance of belonging, Em returns obligation and quiet endurance.",
      "Turning point: Em names the dog or an immediate farm task instead of answering, ending the plea.",
    ],
    continuity_warnings: [
      "Aunt Em never cries in front of Dorothy.",
      "The bank has written twice about the mortgaged farm — Em shields Dorothy from panic, never begging.",
      "Dorothy does not yet know about Oz or the cyclone arriving.",
    ],
    opening_description:
      "The kitchen is small and clean and everything in it has been used too long. Pale dusk presses against the screen door. Aunt Em stands at the stove with her back to the room. Dorothy sits at the table with Toto's leash coiled by her elbow and a dented tin cup.",
    value_turn: {
      value: "home",
      from: "home",
      to: "wandering",
      plot: "main",
    },
    actors: [
      {
        id: "dorothy",
        name: "Dorothy",
        story_role: "Protagonist",
        voice_profile: "Direct, earnest but watchful, uses small concrete questions to hide bigger loneliness.",
        super_objective: "Belong somewhere, and be somebody there.",
        scene_objective: "Get back to being seen by Aunt Em — find out whether it is allowed to want more than the farm.",
        hidden_secret: "She already saw the second letter from the bank on the sideboard and fears she is a burden keeping Em tied here.",
        friction: 7,
        tactic_ladder: ["CHARM", "PROBE", "ACCUSE", "WITHDRAW"],
        entry_state: "Restless at dusk, tracing the grain of the worn kitchen table.",
        initial_position: "table",
        knowledge: [
          "The farm is mortgaged and the bank has written twice.",
          "Aunt Em never cries in front of her.",
          "She has nowhere else in Kansas to go.",
        ],
      },
      {
        id: "aunt-em",
        name: "Aunt Em",
        story_role: "Supporting",
        voice_profile: "Spare, rhythmic, bone-tired warmth expressed strictly through work and dry understatement.",
        super_objective: "Keep the farm standing and keep Dorothy fed without breaking.",
        scene_objective: "Finish supper and steer Dorothy away from impossible daydreams without sounding cruel.",
        hidden_secret: "She loves Dorothy fiercely and secretly dreads that the wind or the bank will eventually take the girl away.",
        friction: 8,
        tactic_ladder: ["DEFLECT", "WITHDRAW", "INTIMIDATE", "CHARM"],
        entry_state: "Hands busy at the stove, shoulders stiff against the twilight.",
        initial_position: "stove",
        knowledge: [
          "The bank's second notice is folded in her apron pocket.",
          "The windmill outside hasn't stopped groaning all afternoon.",
          "If she looks at Dorothy too long right now, her voice will shake.",
        ],
      },
    ],
    relationships: [
      {
        id: "dorothy-aunt-em",
        name: "Dorothy & Aunt Em",
        characters: ["dorothy", "aunt-em"],
        perspectives: {
          dorothy: {
            label: "Aunt Em",
            feeling: "Wants Em to look up and tell her she is wanted here, not merely fed and kept.",
            type: "family",
            strength: 0.7,
            secret: false,
          },
          "aunt-em": {
            label: "Dorothy",
            feeling: "Terrified the girl will ask a question about the farm or about leaving that she cannot survive answering.",
            type: "family",
            strength: 0.9,
            secret: true,
          },
        },
        tension_note: "Dorothy offers a feeling; Em returns an obligation.",
        history_note: "Years of quiet Kansas dust have taught Em to speak with her hands rather than her throat.",
      },
    ],
    stage: {
      location_slug: "gale-farm",
      location_name: "GALE FARM",
      int_ext: "INT.",
      place: "KITCHEN",
      time_of_day: "DUSK",
      zones: ["stove", "table", "screen_door", "sideboard", "window"],
      initial_props: {
        bank_letter: { location: "aunt_em_apron", state: "folded, hidden" },
        tin_cup: { location: "table", state: "empty, dented" },
        kettle: { location: "stove", state: "simmering low" },
        dog_leash: { location: "table", state: "coiled" },
      },
      atmosphere: "Dry Kansas dusk settling orange-grey across the screen door. Faint creak of the yard windmill.",
      world_rules: [
        "1930s Depression-era Kansas farmhouse — plain wooden furniture, iron stove, zero modern tech.",
        "Aunt Em does not cry or deliver sentimental speeches.",
        "The bank letter stays tucked in Em's apron pocket unless deliberately pulled out.",
      ],
      offstage_pressures: [
        "Dry wind rattles the screen door latch.",
        "Toto whimpers softly near the porch steps.",
        "The iron windmill groans louder as the sky turns flat.",
      ],
    },
  },
];

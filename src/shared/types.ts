export type ImpulseType = "SPEAK" | "SILENT_ACTION" | "INTERRUPT" | "WORLD_BEAT" | "START";

export type TacticType =
  | "DEFLECT"
  | "CHARM"
  | "PROBE"
  | "ACCUSE"
  | "INTIMIDATE"
  | "WITHDRAW"
  | "CONFESS";

export type DirectorCommand = "LET_PLAY" | "SIDE_COACH" | "WORLD_CUE" | "REWIND_TO" | "CUT";

export interface ActorPacket {
  id: string; // slug e.g. "elena", "dorothy"
  name: string; // display name e.g. "Elena"
  story_role?: string;
  voice_profile: string;
  super_objective: string;
  scene_objective: string;
  hidden_secret: string;
  friction: number; // 1-10 stubbornness
  tactic_ladder: string[];
  entry_state: string;
  initial_position: string;
  knowledge: string[];
}

export interface RelationshipPerspective {
  label: string;
  feeling: string;
  type:
    | "ally"
    | "enemy"
    | "family"
    | "romantic"
    | "professional"
    | "mentor"
    | "rival"
    | "custom"
    | "neutral";
  strength: number; // -1.0 to 1.0
  secret: boolean;
}

export interface RelationshipPacket {
  id: string;
  name: string;
  characters: [string, string];
  perspectives: Record<string, RelationshipPerspective>;
  tension_note: string;
  history_note: string;
}

export interface WorldStageConfig {
  location_slug: string;
  location_name: string;
  int_ext: "INT." | "EXT." | "INT./EXT." | "EST.";
  place: string;
  time_of_day: "DAY" | "NIGHT" | "DUSK" | "DAWN" | "CONTINUOUS" | "LATER" | "UNSPECIFIED";
  zones: string[];
  initial_props: Record<string, { location: string; state: string }>;
  atmosphere: string;
  world_rules: string[];
  offstage_pressures: string[];
}

export interface ValueTurnSpec {
  value: string;
  from: string;
  to: string;
  plot?: string;
}

export interface CanovaccioPacket {
  id: string;
  title: string;
  scene_slug: string;
  source_format: "standalone" | "white_words";
  format_mode: "Screenplay" | "Stage Play";
  spine: string;
  start_polarity: string;
  end_polarity: string;
  soft_beats: string[];
  continuity_warnings: string[];
  opening_description: string;
  value_turn?: ValueTurnSpec;
  actors: ActorPacket[];
  relationships: RelationshipPacket[];
  stage: WorldStageConfig;
}

export interface StageStateSnapshot {
  positions: Record<string, string>;
  props: Record<string, { location: string; state: string }>;
  atmosphere: string;
}

export interface SystemOnePulse {
  next_actor: {
    choice: string;
    probabilities: Record<string, number>;
    confidence: number;
  };
  impulse_type: {
    choice: Exclude<ImpulseType, "START">;
    probabilities: Record<string, number>;
    confidence: number;
  };
  tension: {
    score: number; // 0.0 to 3.0
    probabilities: Record<string, number>;
    legend: Record<string, string>;
    confidence: number;
  };
  folded_too_early: {
    noul: number; // 0.0 to 1.0
    confidence: number;
  };
  director_gate: {
    choice: "LET_PLAY" | "INTERVENE" | "CUT_READY";
    probabilities: Record<string, number>;
    confidence: number;
  };
  trigger_reason?: string;
}

export interface DirectorDecision {
  tension_score: number; // 1-10
  completed_beats: number[];
  diagnosis: string;
  command: DirectorCommand;
  target_actor: string | null;
  instruction: string | null;
  rewind_to_beat_id: string | null;
  escalated_from_system_one: boolean;
}

export interface PhysicsCheckResult {
  valid_probability: number;
  action_approved: boolean;
  resolved_action: string;
  state_patches: Array<{ entity: string; attribute: string; new_value: string }>;
  ambient_event: string | null;
  escalated_to_world_llm: boolean;
}

export interface BeatNode {
  beat_id: string;
  parent_id: string | null;
  branch_name: string;
  speaker_id: string; // ActorPacket.id or "WORLD"
  speaker_name: string;
  impulse_type: ImpulseType;
  private_subtext: string | null;
  tactic: TacticType | null;
  resolved_action: string | null;
  dialogue: string | null;
  /** Stored on the interrupting node so parent take stays 100% immutable! */
  interrupted_dialogue_override: string | null;
  ambient_event: string | null;
  world_state: StageStateSnapshot;
  consumed_whisper: string | null;
  pulse?: SystemOnePulse;
  physics_check?: PhysicsCheckResult;
  director_decision?: DirectorDecision;
  created_at: string;
}

export interface TakeTreeState {
  nodes: Record<string, BeatNode>;
  head_id: string;
  take_counter: number;
  seq: number;
  current_branch_name: string;
  whispers: Record<string, string>; // actor_id -> queued private whisper
  rewinds_used: number;
  completed_beats: number[];
  status: "idle" | "running" | "cut" | "halted";
}

export interface PlaywrightOutput {
  editorial_plan: string;
  fountain_full: string;
  fountain_body: string;
  fountain_body_clean: string;
  heading: string;
  branch_head_id: string;
  branch_name: string;
  generated_at: string;
}

export interface ProjectedMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StepBeatResponse {
  tree: TakeTreeState;
  committed_beat: BeatNode;
  pulse: SystemOnePulse;
  director_decision?: DirectorDecision;
  did_rewind?: boolean;
  did_cut?: boolean;
  system_one_saved_director: boolean;
  system_one_saved_world: boolean;
}

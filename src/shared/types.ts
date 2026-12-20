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
  /** Optional Director/Arbiter-only free-text pacing arc describing how rhythm should evolve across the scene. */
  rhythm_arc?: string;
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
  /** Optional live pacing guidance evolved by the Director and inherited along the active branch. */
  rhythm_note?: string | null;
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

export type EditMode = "fork" | "in_place";

export interface BeatRevision {
  dialogue: string | null;
  resolved_action: string | null;
  ambient_event: string | null;
  private_subtext: string | null;
  tactic: TacticType | null;
  instruction: string;
  revised_at: string;
}

export interface ContinuityWarning {
  category: "prop" | "position" | "knowledge" | "tone";
  severity: "warning" | "high";
  detail: string;
  source_beat_id: string;
}

export type BridgeOverlapConflictType =
  | "dialogue_echo"
  | "action_duplicate"
  | "preempts_beat"
  | "same_speaker_redundant"
  | "missing_anchor";

export interface BridgeNote {
  target_tail_beat_id: string;
  target_actor: string;
  impulse_type: Exclude<ImpulseType, "START">;
  instruction: string;
  rationale: string;
  refined_after_overlap?: boolean;
  overlap_conflict_type?: BridgeOverlapConflictType | null;
  overlap_conflict_detail?: string | null;
  created_at: string;
}

export interface BridgeReadiness {
  ready: boolean;
  confidence_label: "Low" | "Medium" | "High";
  reason: string;
  suggested_next_focus: string | null;
  missing_anchors?: string[];
  evaluated_at: string;
}

export interface SectionRetakeState {
  active: boolean;
  mode: EditMode;
  prefix_beat_id: string;
  original_start_beat_id: string;
  original_end_beat_id: string;
  original_branch_head_id: string;
  original_branch_name: string;
  locked_tail_beat_ids: string[];
  objective: string;
  preserve_elements?: string[];
  branch_name: string;
  generated_beat_ids: string[];
  bridge_readiness: BridgeReadiness | null;
}

export type SuggestionStatus = "proposed" | "accepted" | "rejected";

export interface SceneSuggestion {
  id: string;
  action: "refine_beat" | "retake_section";
  target_beat_id: string | null;
  section_start_beat_id: string | null;
  section_end_beat_id: string | null;
  instruction: string;
  preserve_elements?: string[];
  reason: string;
  status: SuggestionStatus;
  created_at: string;
}

export interface SceneEvaluation {
  objective: string;
  objective_status: "active" | "needs_revision" | "reached";
  diagnosis: string;
  recommended_action: "refine_beat" | "retake_section" | "none";
  target_beat_id: string | null;
  section_start_beat_id: string | null;
  section_end_beat_id: string | null;
  suggested_instruction: string | null;
  suggestions?: SceneSuggestion[];
  evaluated_head_id: string;
  created_at: string;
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
  echo_warning?: string | null;
  pulse?: SystemOnePulse;
  physics_check?: PhysicsCheckResult;
  director_decision?: DirectorDecision;
  revision_history?: BeatRevision[];
  refined_from_beat_id?: string | null;
  bridge_note?: BridgeNote | null;
  continuity_warnings?: ContinuityWarning[];
  is_locked_tail_copy?: boolean;
  is_retake_beat?: boolean;
  original_beat_number?: number;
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
  section_retake?: SectionRetakeState | null;
  scene_evaluation?: SceneEvaluation | null;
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
  echo_warning?: string | null;
  system_one_saved_director: boolean;
  system_one_saved_world: boolean;
}

export interface RefineBeatResponse {
  tree: TakeTreeState;
  refined_beat: BeatNode;
  warnings_count: number;
}

export interface EvaluateSceneResponse {
  tree: TakeTreeState;
  evaluation: SceneEvaluation;
}

export interface BridgeReadinessResponse {
  tree: TakeTreeState;
  readiness: BridgeReadiness;
}

export interface BridgeBeatResponse {
  tree: TakeTreeState;
  bridge_beat: BeatNode;
  warnings_count: number;
}

export interface CheckContinuityResponse {
  tree: TakeTreeState;
  warnings_count: number;
}

export type InferenceProvider = "gemini" | "llama" | "openai_compat";
export type ArbiterProvider = "auto" | "gemini" | "kev" | "openai_compat";
export type RuntimeTarget = "node" | "python_env";
export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface LoraOverride {
  idx: number;
  scale: number;
}

export interface ServiceEndpoints {
  llamaBaseUrl: string;
  kevBaseUrl: string;
  openAiCompatBaseUrl: string;
  pythonBackendUrl: string;
}

export type CoreRoleKey = "arbiter" | "actor" | "world" | "director" | "playwright";

export interface ModelParams {
  contextSize: number;
  thinkingLevel: ThinkingLevel;
  temperature: number;
  topP: number;
  repeatPenalty: number;
  maxTokens: number;
}

export interface RoleModelConfig {
  model: string;
  params: ModelParams;
  lora?: LoraOverride | null;
}

export interface ActorProfileOverride {
  label?: string;
  model?: string;
  params?: Partial<ModelParams>;
  lora?: LoraOverride | null;
}

export interface EngineSettings {
  provider: InferenceProvider;
  arbiterProvider: ArbiterProvider;
  runtimeTarget: RuntimeTarget;
  endpoints: ServiceEndpoints;
  /** Per-core-role model & parameter configuration */
  roleConfigs: Record<CoreRoleKey, RoleModelConfig>;
  /** Named actor overrides keyed by slugified actor ID/name (pre-registrable before actors exist in scene data) */
  actorProfiles: Record<string, ActorProfileOverride>;
  /** Legacy mirrors kept synced for compatibility */
  roleModels: {
    arbiter: string;
    actorDefault: string;
    world: string;
    director: string;
    playwright: string;
  };
  actorModelOverrides: Record<string, string>;
  actorLoraOverrides: Record<string, LoraOverride>;
  params: ModelParams;
  limits: {
    maxAutoSteps: number;
    maxRewinds: number;
    forceDirectorEvery: number;
  };
  thresholds: {
    directorSkipConfidence: number;
    foldedTooEarlyMax: number;
    physicsAutoApproveMin: number;
  };
  guardrails: {
    echoGuardEnabled: boolean;
    echoThreshold: number;
    interruptCutRatio: number;
  };
  playwright: {
    defaultIncludeAnchors: boolean;
    defaultBodyOnly: boolean;
  };
  llama: {
    useKvSlots: boolean;
    cachePrompt: boolean;
    useGbnfGrammars: boolean;
    slotSavePath: string;
  };
}

export interface DiscoveredModel {
  id: string;
  label?: string;
  kind?: "generation" | "decision" | "unknown";
  provider: InferenceProvider | "kev";
  note?: string;
}

export interface DiscoveryResponse {
  provider: InferenceProvider | "kev";
  source: "env_endpoint" | "catalog";
  models: DiscoveredModel[];
  error?: string;
}

export interface HealthStatus {
  ok: boolean;
  hasGeminiKey: boolean;
  hasLlamaUrl: boolean;
  hasKevUrl: boolean;
  hasOpenAiCompatUrl: boolean;
  hasOpenAiCompatKey: boolean;
  hasPythonBackendUrl: boolean;
  activeRuntime: "node" | "python";
}


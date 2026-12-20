import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Eye,
  EyeOff,
  GitMerge,
  Loader2,
  MessageSquare,
  PencilLine,
  RotateCcw,
  Scissors,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wind,
  X,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  composeSceneHeading,
  formatBeatNumber,
  formatShortBeatNumber,
  getActiveRhythmNote,
  getAllNodeDisplayNumberMap,
  getBeatDisplayNumberMap,
  getBranch,
  getEffectiveDialogue,
  humanizeBeatRefs,
} from "../shared/engineHelpers.js";
import type {
  BeatNode,
  CanovaccioPacket,
  EditMode,
  SceneSuggestion,
  SystemOnePulse,
  TakeTreeState,
} from "../shared/types.js";

interface RehearseViewProps {
  presets: CanovaccioPacket[];
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  isBusy: boolean;
  busyAction?: null | "step" | "refine" | "evaluate" | "readiness" | "bridge" | "pulse" | "continuity";
  isAutoRunning: boolean;
  lastPulse: SystemOnePulse | null;
  savedStats: { director: number; world: number };
  maxRewinds?: number;
  onSelectPreset: (id: string) => void;
  onStepBeat: (options?: { forceDirectorCheck?: boolean }) => void;
  onPulseOnly: () => void;
  onResetScene: () => void;
  onQueueWhisper: (actorId: string, note: string) => void;
  onInjectWorldCue: (note: string) => void;
  onUpdateProp: (propName: string, location: string, state: string) => void;
  onRewindTo: (beatId: string, targetActor: string | null, note: string) => void;
  onRefineBeat: (
    targetBeatId: string,
    instruction: string,
    mode: EditMode,
    preserveElements?: string[]
  ) => Promise<boolean>;
  onEvaluateScene: () => Promise<void>;
  onCheckContinuity: () => Promise<void>;
  continuityStatus?: {
    warningsCount: number;
    beatsChecked: number;
    checkedAt: string;
  } | null;
  onDismissContinuityStatus?: () => void;
  onDismissContinuityWarning: (beatId: string, warningIndex: number) => void;
  onAcceptSuggestion: (suggestion: SceneSuggestion) => Promise<void>;
  onRejectSuggestion: (suggestionId: string) => void;
  onDeleteSuggestion: (suggestionId: string) => void;
  onStartSectionRetake: (
    startBeatId: string,
    endBeatId: string,
    objective: string,
    mode: EditMode,
    preserveElements?: string[]
  ) => void;
  onCancelSectionRetake: () => void;
  onCheckBridgeReadiness: () => Promise<void>;
  onBridgeBeat: () => Promise<void>;
  onInspectBeat: (beat: BeatNode) => void;
}

export function RehearseView({
  presets,
  packet,
  tree,
  isBusy,
  busyAction = null,
  isAutoRunning,
  lastPulse,
  savedStats,
  maxRewinds = 3,
  onSelectPreset,
  onStepBeat,
  onPulseOnly,
  onResetScene,
  onQueueWhisper,
  onInjectWorldCue,
  onUpdateProp,
  onRewindTo,
  onRefineBeat,
  onEvaluateScene,
  onCheckContinuity,
  continuityStatus = null,
  onDismissContinuityStatus,
  onDismissContinuityWarning,
  onAcceptSuggestion,
  onRejectSuggestion,
  onDeleteSuggestion,
  onStartSectionRetake,
  onCancelSectionRetake,
  onCheckBridgeReadiness,
  onBridgeBeat,
  onInspectBeat,
}: RehearseViewProps) {
  const [showSubtext, setShowSubtext] = useState(true);
  const [whisperActor, setWhisperActor] = useState(packet.actors[0]?.id ?? "");
  const [whisperText, setWhisperText] = useState("");
  const [worldCueText, setWorldCueText] = useState("");
  const [rewindBeatId, setRewindBeatId] = useState<string | null>(null);
  const [rewindNote, setRewindNote] = useState("");
  const [rewindActor, setRewindActor] = useState<string>(packet.actors[0]?.id ?? "");
  const [refineBeatId, setRefineBeatId] = useState<string | null>(null);
  const [refineNote, setRefineNote] = useState("");
  const [refineMode, setRefineMode] = useState<EditMode>("fork");
  const [sectionPickerOpen, setSectionPickerOpen] = useState(false);
  const [retakeStartId, setRetakeStartId] = useState("");
  const [retakeEndId, setRetakeEndId] = useState("");
  const [retakeObjective, setRetakeObjective] = useState("");
  const [retakePreserve, setRetakePreserve] = useState("");
  const [retakeMode, setRetakeMode] = useState<EditMode>("fork");
  const [editingProp, setEditingProp] = useState<string | null>(null);
  const [propStateDraft, setPropStateDraft] = useState("");
  const [propLocDraft, setPropLocDraft] = useState("");
  const [expandedSuggestionIds, setExpandedSuggestionIds] = useState<Set<string>>(
    () => new Set()
  );

  const toggleSuggestionExpand = (id: string) => {
    setExpandedSuggestionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    const firstId = packet.actors[0]?.id ?? "";
    if (!packet.actors.some((a) => a.id === whisperActor)) setWhisperActor(firstId);
    if (!packet.actors.some((a) => a.id === rewindActor)) setRewindActor(firstId);
  }, [packet.actors, whisperActor, rewindActor]);

  const branch = getBranch(tree);
  const numMap = getBeatDisplayNumberMap(branch);
  const allNumMap = getAllNodeDisplayNumberMap(tree);
  const nonRootBeats = branch.filter((b) => b.impulse_type !== "START");
  const latestNode = branch[branch.length - 1];
  const heading = composeSceneHeading(packet);
  const activeRhythmNote = getActiveRhythmNote(branch);
  const retakeSession = tree.section_retake?.active ? tree.section_retake : null;
  const lockedTailBeats = retakeSession
    ? retakeSession.locked_tail_beat_ids.map((id) => tree.nodes[id]).filter(Boolean)
    : [];
  const totalContinuityWarnings = branch.reduce(
    (sum, b) => sum + (b.continuity_warnings?.length ?? 0),
    0
  );
  const evaluation = tree.scene_evaluation ?? null;
  const suggestions: SceneSuggestion[] = evaluation
    ? evaluation.suggestions && evaluation.suggestions.length > 0
      ? evaluation.suggestions
      : evaluation.suggestions
        ? []
        : evaluation.recommended_action !== "none" && evaluation.suggested_instruction
          ? [
              {
                id: `legacy_${evaluation.evaluated_head_id}`,
                action: evaluation.recommended_action,
                target_beat_id: evaluation.target_beat_id,
                section_start_beat_id: evaluation.section_start_beat_id,
                section_end_beat_id: evaluation.section_end_beat_id,
                instruction: evaluation.suggested_instruction,
                reason: evaluation.diagnosis,
                status: "proposed",
                created_at: evaluation.created_at,
              },
            ]
          : []
    : [];
  const proposedCount = suggestions.filter((s) => s.status === "proposed").length;
  const rejectedCount = suggestions.filter((s) => s.status === "rejected").length;

  const pickerStartIdx = nonRootBeats.findIndex((b) => b.beat_id === retakeStartId);
  const pickerEndIdx = nonRootBeats.findIndex((b) => b.beat_id === retakeEndId);
  const pickerValid = pickerStartIdx >= 0 && pickerEndIdx >= pickerStartIdx;
  const replacingIds = new Set(
    sectionPickerOpen && pickerValid
      ? nonRootBeats.slice(pickerStartIdx, pickerEndIdx + 1).map((b) => b.beat_id)
      : []
  );

  const tensionData = branch
    .filter((b) => b.pulse)
    .map((b) => ({
      beat: formatShortBeatNumber(b.beat_id, numMap),
      tension: Number((b.pulse?.tension.score ?? 0).toFixed(2)),
    }));

  const handleSendWhisper = () => {
    if (!whisperText.trim()) return;
    const target = packet.actors.some((a) => a.id === whisperActor)
      ? whisperActor
      : packet.actors[0]?.id;
    if (!target) return;
    onQueueWhisper(target, whisperText.trim());
    setWhisperText("");
  };

  const handleSendCue = () => {
    if (!worldCueText.trim()) return;
    onInjectWorldCue(worldCueText.trim());
    setWorldCueText("");
  };

  const handleConfirmRewind = () => {
    if (!rewindBeatId) return;
    onRewindTo(
      rewindBeatId,
      rewindActor || null,
      rewindNote.trim() || "Hold friction longer — don't concede early."
    );
    setRewindBeatId(null);
    setRewindNote("");
  };

  const handleConfirmRefine = async () => {
    if (!refineBeatId || !refineNote.trim()) return;
    const ok = await onRefineBeat(refineBeatId, refineNote.trim(), refineMode);
    if (ok) {
      setRefineBeatId(null);
      setRefineNote("");
    }
  };

  const openSectionPicker = (defaultStart?: string, defaultEnd?: string, defaultGoal?: string) => {
    if (nonRootBeats.length === 0) return;
    const start =
      defaultStart && nonRootBeats.some((b) => b.beat_id === defaultStart)
        ? defaultStart
        : nonRootBeats[Math.max(0, nonRootBeats.length - 2)].beat_id;
    const end =
      defaultEnd && nonRootBeats.some((b) => b.beat_id === defaultEnd)
        ? defaultEnd
        : nonRootBeats[nonRootBeats.length - 1].beat_id;
    setRetakeStartId(start);
    setRetakeEndId(end);
    setRetakeObjective(defaultGoal ?? "");
    setSectionPickerOpen(true);
    setRefineBeatId(null);
    setRewindBeatId(null);
  };

  const handleConfirmStartRetake = () => {
    if (!pickerValid) return;
    const preserveList = retakePreserve
      .split(/[\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    onStartSectionRetake(
      retakeStartId,
      retakeEndId,
      retakeObjective,
      retakeMode,
      preserveList.length > 0 ? preserveList : undefined
    );
    setSectionPickerOpen(false);
    setRetakeObjective("");
    setRetakePreserve("");
  };

  const startPropEdit = (propName: string, loc: string, state: string) => {
    setEditingProp(propName);
    setPropLocDraft(loc);
    setPropStateDraft(state);
  };

  const savePropEdit = () => {
    if (!editingProp) return;
    onUpdateProp(editingProp, propLocDraft.trim(), propStateDraft.trim());
    setEditingProp(null);
  };

  const activePulse = lastPulse ?? latestNode?.pulse ?? null;

  return (
    <div className="space-y-4">
      {/* Scene Title Strip & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-[#141618] border border-white/12 px-5 py-4 rounded-[2px]">
        <div className="space-y-1 max-w-3xl">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#8A929A] font-mono">
            <span className="text-[#E6E8EA]">{heading}</span>
            <span aria-hidden="true">·</span>
            <span>{tree.current_branch_name}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{branch.length - 1} beats</span>
            {tree.status === "cut" && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#E03131] font-semibold">Cut called</span>
              </>
            )}
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-[-0.02em] text-white">
            {packet.title}
          </h1>
          <p className="text-xs text-[#8A929A] leading-relaxed">
            <span className="text-[#E6E8EA]">{packet.start_polarity} → {packet.end_polarity}</span>
            <span className="mx-2 text-white/20" aria-hidden="true">·</span>
            {packet.spine}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={packet.id}
            onChange={(e) => onSelectPreset(e.target.value)}
            aria-label="Select scene preset"
            className="px-3 py-2 font-mono text-[11px] bg-[#090A0B] border border-white/15 rounded-[2px] text-[#E6E8EA] focus:outline-none focus:border-[#E03131]"
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                Scene: {p.title}
              </option>
            ))}
          </select>

          <button
            onClick={() => onStepBeat()}
            disabled={isBusy || isAutoRunning}
            className="inline-flex items-center gap-1.5 px-4 py-2 font-mono text-xs font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 hud-glow"
          >
            {busyAction === "step" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            Step Beat
          </button>

          <button
            onClick={() => onStepBeat({ forceDirectorCheck: true })}
            disabled={isBusy || isAutoRunning}
            className="px-3 py-2 font-mono text-[11px] font-medium text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            Ask Director
          </button>

          <button
            onClick={onEvaluateScene}
            disabled={isBusy || isAutoRunning || nonRootBeats.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 font-mono text-[11px] font-medium text-[#E6E8EA] bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {busyAction === "evaluate" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <ClipboardCheck className="w-3 h-3" />
            )}
            {busyAction === "evaluate" ? "Evaluating…" : "Evaluate Scene"}
          </button>

          <button
            onClick={onCheckContinuity}
            disabled={isBusy || isAutoRunning || nonRootBeats.length < 2}
            className="inline-flex items-center gap-1.5 px-3 py-2 font-mono text-[11px] font-medium text-[#E6E8EA] bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {busyAction === "continuity" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <ShieldCheck className="w-3 h-3" />
            )}
            {busyAction === "continuity" ? "Checking…" : "Check Continuity"}
          </button>

          <button
            onClick={onResetScene}
            disabled={isBusy || isAutoRunning}
            className="px-3 py-2 font-mono text-[11px] font-medium text-[#8A929A] bg-[#090A0B] border border-white/12 rounded-[2px] hover:text-white hover:border-white/25 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Main 2-column Studio Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
        {/* LEFT: Rehearsal Beat Transcript */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-white/12 bg-[#1B1E21]">
            <div className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Rehearsal transcript
              <span className="ml-3 font-normal text-[10px] tracking-normal normal-case text-[#8A929A] tabular-nums">
                {savedStats.director} director saved · {savedStats.world} world saved · {tree.rewinds_used}/{maxRewinds} rewinds
                {totalContinuityWarnings > 0 && (
                  <span className="ml-2 text-[#F59F00]">
                    · {totalContinuityWarnings} continuity{" "}
                    {totalContinuityWarnings === 1 ? "warning" : "warnings"}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center gap-4">
              {!retakeSession && (
                <button
                  onClick={() =>
                    sectionPickerOpen ? setSectionPickerOpen(false) : openSectionPicker()
                  }
                  disabled={isBusy || isAutoRunning || nonRootBeats.length === 0}
                  className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#A2B5CD] hover:text-white disabled:opacity-40 whitespace-nowrap"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  {sectionPickerOpen ? "Close range picker" : "Retake section"}
                </button>
              )}
              <button
                onClick={() => setShowSubtext((s) => !s)}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#8A929A] hover:text-white whitespace-nowrap"
              >
                {showSubtext ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" /> Hide subtext
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" /> Show subtext
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Continuity Check Result Feedback Strip */}
          {continuityStatus && (
            <div
              className={`flex items-center justify-between gap-3 px-4 py-2 border-b text-[11px] font-mono ${
                continuityStatus.warningsCount === 0
                  ? "bg-[#7BE0AD]/[0.08] border-[#7BE0AD]/30 text-[#7BE0AD]"
                  : "bg-[#F59F00]/[0.08] border-[#F59F00]/35 text-[#F59F00]"
              }`}
            >
              <span className="flex items-center gap-1.5">
                {continuityStatus.warningsCount === 0 ? (
                  <Check className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                {continuityStatus.warningsCount === 0
                  ? `Continuity check complete — no issues found across ${continuityStatus.beatsChecked} ${continuityStatus.beatsChecked === 1 ? "beat" : "beats"}.`
                  : `Continuity check complete — ${continuityStatus.warningsCount} ${continuityStatus.warningsCount === 1 ? "issue" : "issues"} flagged across ${continuityStatus.beatsChecked} beats.`}
              </span>
              {onDismissContinuityStatus && (
                <button
                  type="button"
                  onClick={onDismissContinuityStatus}
                  aria-label="Dismiss continuity status"
                  className="text-white/60 hover:text-white shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Section Retake Range Picker */}
          {sectionPickerOpen && !retakeSession && nonRootBeats.length > 0 && (
            <div className="px-5 py-3.5 bg-[#090A0B] border-b border-white/12 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-white">
                  Select section to replace (variable length)
                </span>
                {pickerValid && (
                  <span className="font-mono text-[11px] text-[#8A929A] tabular-nums">
                    Prefix: {pickerStartIdx} · Replacing: {pickerEndIdx - pickerStartIdx + 1} · Locked tail:{" "}
                    {nonRootBeats.length - pickerEndIdx - 1}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="font-mono text-[10px] text-[#8A929A]">Start beat</span>
                  <select
                    value={retakeStartId}
                    onChange={(e) => setRetakeStartId(e.target.value)}
                    className="w-full px-2.5 py-1.5 font-mono text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px]"
                  >
                    {nonRootBeats.map((b) => (
                      <option key={b.beat_id} value={b.beat_id}>
                        {formatBeatNumber(b.beat_id, numMap)} · {b.speaker_name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-mono text-[10px] text-[#8A929A]">End beat</span>
                  <select
                    value={retakeEndId}
                    onChange={(e) => setRetakeEndId(e.target.value)}
                    className="w-full px-2.5 py-1.5 font-mono text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px]"
                  >
                    {nonRootBeats.map((b) => (
                      <option key={b.beat_id} value={b.beat_id}>
                        {formatBeatNumber(b.beat_id, numMap)} · {b.speaker_name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <input
                type="text"
                value={retakeObjective}
                onChange={(e) => setRetakeObjective(e.target.value)}
                placeholder="Section goal / what to change (e.g. Condense the glove-peeling exchange to raise tension.)"
                className="w-full px-3 py-1.5 text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#E03131]"
              />
              <input
                type="text"
                value={retakePreserve}
                onChange={(e) => setRetakePreserve(e.target.value)}
                placeholder="Must preserve (optional props/anchors, comma-separated — e.g. wet leather glove on table)"
                className="w-full px-3 py-1.5 text-xs bg-[#141618] border border-white/12 text-[#C1C7CD] rounded-[2px] focus:outline-none focus:border-[#7BE0AD]"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-0.5 bg-[#141618] border border-white/12 rounded-[2px] font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => setRetakeMode("fork")}
                    className={`px-2.5 py-1 rounded-[2px] whitespace-nowrap ${
                      retakeMode === "fork"
                        ? "bg-white/12 text-white font-semibold"
                        : "text-[#8A929A] hover:text-white"
                    }`}
                  >
                    Fork new take
                  </button>
                  <button
                    type="button"
                    onClick={() => setRetakeMode("in_place")}
                    className={`px-2.5 py-1 rounded-[2px] whitespace-nowrap ${
                      retakeMode === "in_place"
                        ? "bg-white/12 text-white font-semibold"
                        : "text-[#8A929A] hover:text-white"
                    }`}
                  >
                    Update in place
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSectionPickerOpen(false)}
                    className="px-3 py-1.5 font-mono text-xs text-[#8A929A] hover:text-white"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmStartRetake}
                    disabled={!pickerValid}
                    className="px-3 py-1.5 font-mono text-xs font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] disabled:opacity-40 whitespace-nowrap"
                  >
                    Start Retake
                  </button>
                </div>
              </div>
              {!pickerValid && (
                <p className="font-mono text-[11px] text-[#F59F00]">
                  End beat must be at or after the start beat.
                </p>
              )}
            </div>
          )}

          {/* Active Variable-Length Section Retake Banner */}
          {retakeSession && (
            <div className="px-5 py-3.5 bg-[#090A0B] border-b border-[#F59F00]/40 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="font-mono text-xs text-white font-semibold">
                  Active section retake · Replacing{" "}
                  {retakeSession.original_start_beat_id === retakeSession.original_end_beat_id
                    ? formatBeatNumber(retakeSession.original_start_beat_id, allNumMap)
                    : `${formatBeatNumber(retakeSession.original_start_beat_id, allNumMap)} – ${formatBeatNumber(retakeSession.original_end_beat_id, allNumMap)}`}
                </div>
                <div className="font-mono text-[11px] text-[#8A929A] tabular-nums">
                  {retakeSession.generated_beat_ids.length} new{" "}
                  {retakeSession.generated_beat_ids.length === 1 ? "beat" : "beats"} ·{" "}
                  {retakeSession.mode === "fork" ? `Fork (${retakeSession.branch_name})` : "In place"} ·{" "}
                  {lockedTailBeats.length} locked tail
                </div>
              </div>
              {retakeSession.objective && (
                <p className="text-xs text-[#C1C7CD]">
                  <span className="font-mono text-[10.5px] text-[#8A929A] mr-2">Goal:</span>
                  {retakeSession.objective}
                </p>
              )}
              {(retakeSession.preserve_elements?.length ?? 0) > 0 && (
                <p className="text-xs text-[#7BE0AD]">
                  <span className="font-mono text-[10.5px] text-[#8A929A] mr-2">Maintain:</span>
                  {retakeSession.preserve_elements!.join(" · ")}
                </p>
              )}
              {retakeSession.bridge_readiness && (
                <div className="text-xs font-mono text-[#E6E8EA] space-y-0.5 pt-1 border-t border-white/10">
                  <div>
                    <span
                      className={
                        retakeSession.bridge_readiness.ready
                          ? "text-[#7BE0AD] font-bold"
                          : "text-[#F59F00] font-bold"
                      }
                    >
                      {retakeSession.bridge_readiness.ready ? "Ready to bridge" : "Keep playing"}
                    </span>
                    <span className="text-[#8A929A]">
                      {" "}
                      · {retakeSession.bridge_readiness.confidence_label} confidence ·{" "}
                    </span>
                    <span className="text-[#C1C7CD] font-sans">
                      {retakeSession.bridge_readiness.reason}
                    </span>
                  </div>
                  {(retakeSession.bridge_readiness.missing_anchors?.length ?? 0) > 0 && (
                    <div className="text-[11px] text-[#F59F00]">
                      Missing {retakeSession.bridge_readiness.missing_anchors!.length === 1 ? "anchor" : "anchors"}:{" "}
                      {retakeSession.bridge_readiness.missing_anchors!.join(" · ")}
                    </div>
                  )}
                  {retakeSession.bridge_readiness.suggested_next_focus && (
                    <div className="text-[11px] text-[#A2B5CD]">
                      Next focus: {retakeSession.bridge_readiness.suggested_next_focus}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onStepBeat()}
                  disabled={isBusy || isAutoRunning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] font-medium text-white bg-white/8 border border-white/15 rounded-[2px] hover:bg-white/15 disabled:opacity-50 whitespace-nowrap"
                >
                  {busyAction === "step" ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  Step Beat
                </button>
                <button
                  onClick={onCheckBridgeReadiness}
                  disabled={isBusy || isAutoRunning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] font-medium text-[#E6E8EA] bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 disabled:opacity-50 whitespace-nowrap"
                >
                  {busyAction === "readiness" && <Loader2 className="w-3 h-3 animate-spin" />}
                  {busyAction === "readiness" ? "Checking…" : "Check Bridge Ready"}
                </button>
                <button
                  onClick={onBridgeBeat}
                  disabled={isBusy || isAutoRunning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] disabled:opacity-50 whitespace-nowrap"
                >
                  {busyAction === "bridge" ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <GitMerge className="w-3 h-3" />
                  )}
                  {busyAction === "bridge" ? "Bridging…" : "Bridge Beat"}
                </button>
                <button
                  onClick={onCancelSectionRetake}
                  disabled={isBusy || isAutoRunning}
                  className="ml-auto px-3 py-1.5 font-mono text-[11px] text-[#8A929A] hover:text-white disabled:opacity-50 whitespace-nowrap"
                >
                  Cancel Retake
                </button>
              </div>
            </div>
          )}

          <div className="divide-y divide-white/8">
            {branch.map((beat, idx) => {
              const effDialogue = getEffectiveDialogue(branch, idx);
              const isInterrupted =
                beat.dialogue &&
                branch[idx + 1]?.impulse_type === "INTERRUPT" &&
                Boolean(branch[idx + 1]?.interrupted_dialogue_override);
              const isReplacing = replacingIds.has(beat.beat_id);

              return (
                <article
                  key={beat.beat_id}
                  className={`px-5 py-4 transition-colors ${
                    isReplacing
                      ? "bg-[#F59F00]/[0.06]"
                      : beat.speaker_id === "WORLD"
                        ? "bg-black/25"
                        : "hover:bg-white/[0.02]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className="font-mono text-[#E6E8EA] font-semibold tabular-nums">
                        {formatBeatNumber(beat.beat_id, numMap)}
                      </span>
                      {beat.original_beat_number !== undefined &&
                        numMap[beat.beat_id] > 0 &&
                        beat.original_beat_number !== numMap[beat.beat_id] && (
                          <span className="font-mono text-[10px] text-[#A2B5CD] tabular-nums">
                            (was #{beat.original_beat_number})
                          </span>
                        )}
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span
                        className={`font-display font-bold tracking-tight ${
                          beat.speaker_id === "WORLD" ? "text-[#8A929A]" : "text-white"
                        }`}
                      >
                        {beat.speaker_name}
                      </span>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span
                        className={`font-mono text-[11px] ${
                          beat.impulse_type === "INTERRUPT"
                            ? "text-[#E03131] font-bold"
                            : "text-[#8A929A]"
                        }`}
                      >
                        {beat.impulse_type}
                      </span>
                      {beat.tactic && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[11px] text-[#A2B5CD]">
                            {beat.tactic}
                          </span>
                        </>
                      )}
                      {beat.pulse && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[#8A929A]">
                            tension {beat.pulse.tension.score.toFixed(2)}
                          </span>
                        </>
                      )}
                      {isReplacing && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[10.5px] text-[#F59F00] font-semibold">
                            Replacing
                          </span>
                        </>
                      )}
                      {beat.is_retake_beat && !beat.bridge_note && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[10.5px] text-[#F59F00]">
                            Retaken
                          </span>
                        </>
                      )}
                      {(beat.revision_history?.length ?? 0) > 0 && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[10.5px] text-[#7BE0AD]">
                            Revised ({beat.revision_history?.length})
                          </span>
                        </>
                      )}
                      {beat.bridge_note && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[10.5px] text-[#63B3ED] font-semibold">
                            Bridge beat
                          </span>
                        </>
                      )}
                      {beat.is_locked_tail_copy && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span className="font-mono text-[10.5px] text-[#A2B5CD]">
                            Locked tail
                          </span>
                        </>
                      )}
                    </div>

                    {beat.impulse_type !== "START" && (
                      <div className="flex items-center gap-3 font-mono text-[11px]">
                        <button
                          onClick={() => onInspectBeat(beat)}
                          className="text-[#8A929A] hover:text-white underline-offset-4 hover:underline whitespace-nowrap"
                        >
                          Inspect view
                        </button>
                        <button
                          onClick={() => {
                            setSectionPickerOpen(false);
                            setRewindBeatId(null);
                            setRefineBeatId(refineBeatId === beat.beat_id ? null : beat.beat_id);
                            setRefineNote("");
                          }}
                          disabled={isBusy || isAutoRunning}
                          className="inline-flex items-center gap-1 text-[#8A929A] hover:text-[#7BE0AD] disabled:opacity-40 whitespace-nowrap"
                        >
                          <PencilLine className="w-3 h-3" />
                          Refine
                        </button>
                        <button
                          onClick={() => {
                            setRefineBeatId(null);
                            setRewindBeatId(beat.beat_id);
                            setRewindActor(
                              beat.speaker_id !== "WORLD"
                                ? beat.speaker_id
                                : packet.actors[0]?.id ?? ""
                            );
                          }}
                          disabled={isBusy || isAutoRunning}
                          className="inline-flex items-center gap-1 text-[#8A929A] hover:text-[#E03131] disabled:opacity-40 whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Rewind
                        </button>
                      </div>
                    )}
                  </div>

                  {showSubtext && beat.consumed_whisper && (
                    <div className="text-xs font-mono text-[#E03131] mb-1.5">
                      Whisper delivered to {beat.speaker_name}: &ldquo;{beat.consumed_whisper}&rdquo;
                    </div>
                  )}

                  {showSubtext && beat.private_subtext && (
                    <p className="text-xs text-[#8A929A] font-mono italic leading-relaxed mb-1.5">
                      Subtext: {beat.private_subtext}
                    </p>
                  )}

                  {beat.echo_warning && (
                    <div className="mb-1.5 inline-flex items-center gap-1.5 px-2 py-1 bg-[#E03131]/10 border border-[#E03131]/35 rounded-[2px] font-mono text-[10.5px] text-[#FF8787]">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      {beat.echo_warning}
                    </div>
                  )}

                  {beat.ambient_event && (
                    <p className="text-sm text-[#A2B5CD] leading-relaxed">
                      {beat.ambient_event}
                    </p>
                  )}

                  {beat.resolved_action && (
                    <p className="text-sm text-[#C1C7CD] leading-relaxed">
                      <span className="font-mono text-[11px] text-[#8A929A] mr-2">Action:</span>
                      {beat.resolved_action}
                      {beat.physics_check && !beat.physics_check.action_approved && (
                        <span className="ml-2 text-xs font-mono text-[#F59F00]">
                          (physics adjusted)
                        </span>
                      )}
                    </p>
                  )}

                  {effDialogue ? (
                    <p className="mt-2 font-display text-[18px] leading-snug text-white">
                      &ldquo;{effDialogue}&rdquo;
                      {isInterrupted && (
                        <span className="ml-2 font-mono text-[11px] text-[#E03131] font-normal">
                          cut off
                        </span>
                      )}
                    </p>
                  ) : beat.speaker_id !== "WORLD" ? (
                    <p className="mt-1.5 text-xs font-mono text-[#8A929A]">
                      {beat.impulse_type === "SPEAK"
                        ? "[Chose silence — action answers]"
                        : "[Remains silent]"}
                    </p>
                  ) : null}

                  {beat.director_decision && (
                    <div className="mt-3 pt-2 border-t border-white/8 space-y-1 text-xs text-[#8A929A]">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>
                          <strong className="font-mono text-[11px] text-[#E6E8EA]">
                            Director ({beat.director_decision.command})
                          </strong>
                          {": "}
                          {beat.director_decision.diagnosis}
                          {beat.director_decision.instruction && (
                            <span className="text-white">
                              {" "}
                              — &ldquo;{beat.director_decision.instruction}&rdquo;
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums shrink-0 text-[#7BE0AD]">
                          {beat.director_decision.escalated_from_system_one
                            ? "System 2 Director"
                            : "System 1 fast-skip"}
                        </span>
                      </div>
                      {beat.director_decision.rhythm_note && (
                        <div className="font-mono text-[10.5px] text-[#A2B5CD]">
                          Rhythm: {beat.director_decision.rhythm_note}
                        </div>
                      )}
                    </div>
                  )}

                  {beat.continuity_warnings && beat.continuity_warnings.length > 0 && (
                    <div className="mt-2.5 p-2.5 bg-[#F59F00]/[0.08] border border-[#F59F00]/40 rounded-[2px] space-y-2">
                      <div className="font-mono text-[10px] font-bold text-[#F59F00] flex items-center gap-1.5">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        Continuity mismatch (locked tail preserved)
                      </div>
                      {beat.continuity_warnings.map((w, wi) => {
                        const humanized = humanizeBeatRefs(w.detail, allNumMap);
                        return (
                          <div
                            key={wi}
                            className="flex flex-wrap items-start justify-between gap-2 text-[11px] text-[#E6E8EA] leading-snug pt-1.5 first:pt-0 border-t border-[#F59F00]/15 first:border-t-0"
                          >
                            <p className="flex-1 min-w-[200px]">
                              <span className="font-mono text-[10px] text-[#F59F00] mr-1.5">
                                {w.category}
                              </span>
                              {humanized}
                            </p>
                            <div className="flex items-center gap-2.5 font-mono text-[10.5px] shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setSectionPickerOpen(false);
                                  setRewindBeatId(null);
                                  setRefineBeatId(beat.beat_id);
                                  setRefineNote(`Fix ${w.category} continuity mismatch: ${humanized}`);
                                }}
                                disabled={isBusy || isAutoRunning}
                                className="inline-flex items-center gap-1 text-[#7BE0AD] hover:text-white disabled:opacity-40 whitespace-nowrap"
                              >
                                <PencilLine className="w-3 h-3" />
                                Refine this beat
                              </button>
                              <button
                                type="button"
                                onClick={() => onDismissContinuityWarning(beat.beat_id, wi)}
                                className="text-[#8A929A] hover:text-white whitespace-nowrap"
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {beat.bridge_note && (
                    <div className="mt-2.5 pt-2 border-t border-white/8 text-[11px] font-mono text-[#63B3ED] space-y-0.5">
                      <div>
                        Director bridge direction →{" "}
                        <span className="text-white">{beat.bridge_note.target_actor}</span>
                        {beat.bridge_note.target_tail_beat_id && (
                          <span>
                            {" "}
                            (into {formatBeatNumber(beat.bridge_note.target_tail_beat_id, allNumMap)})
                          </span>
                        )}
                      </div>
                      <div className="text-[#C1C7CD] font-sans">
                        &ldquo;{humanizeBeatRefs(beat.bridge_note.instruction, allNumMap)}&rdquo; —{" "}
                        {humanizeBeatRefs(beat.bridge_note.rationale, allNumMap)}
                      </div>
                      {beat.bridge_note.refined_after_overlap && (
                        <div className="text-[10px] text-[#7BE0AD]">
                          {beat.bridge_note.overlap_conflict_type === "missing_anchor"
                            ? "Auto-refined once to restore missing anchor"
                            : "Auto-refined once to avoid overlap"}
                          {beat.bridge_note.target_tail_beat_id
                            ? ` with ${formatBeatNumber(beat.bridge_note.target_tail_beat_id, allNumMap)}`
                            : ""}
                          {beat.bridge_note.overlap_conflict_detail
                            ? ` — ${humanizeBeatRefs(beat.bridge_note.overlap_conflict_detail, allNumMap)}`
                            : ""}
                        </div>
                      )}
                    </div>
                  )}

                  {refineBeatId === beat.beat_id && (
                    <div className="mt-3 p-3.5 bg-[#090A0B] border border-[#7BE0AD]/35 rounded-[2px] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-mono text-xs font-semibold text-white">
                          Refine {formatBeatNumber(beat.beat_id, numMap)} · Owner: {beat.speaker_name}
                        </div>
                        {idx < branch.length - 1 && (
                          <span className="font-mono text-[10.5px] text-[#A2B5CD]">
                            Keeps {branch.length - idx - 1} downstream{" "}
                            {branch.length - idx - 1 === 1 ? "beat" : "beats"} locked &amp; checks continuity
                          </span>
                        )}
                      </div>
                      {(beat.revision_history?.length ?? 0) > 0 && (
                        <div className="font-mono text-[10.5px] text-[#8A929A]">
                          Previous note: &ldquo;
                          {beat.revision_history?.[beat.revision_history.length - 1].instruction}
                          &rdquo;
                        </div>
                      )}
                      <input
                        type="text"
                        value={refineNote}
                        onChange={(e) => setRefineNote(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && handleConfirmRefine()}
                        placeholder={`Direct ${beat.speaker_name} on revising this beat...`}
                        className="w-full px-3 py-1.5 text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#7BE0AD]"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1 p-0.5 bg-[#141618] border border-white/12 rounded-[2px] font-mono text-[11px]">
                          <button
                            type="button"
                            onClick={() => setRefineMode("fork")}
                            className={`px-2.5 py-1 rounded-[2px] whitespace-nowrap ${
                              refineMode === "fork"
                                ? "bg-white/12 text-white font-semibold"
                                : "text-[#8A929A] hover:text-white"
                            }`}
                          >
                            Fork new take
                          </button>
                          <button
                            type="button"
                            onClick={() => setRefineMode("in_place")}
                            className={`px-2.5 py-1 rounded-[2px] whitespace-nowrap ${
                              refineMode === "in_place"
                                ? "bg-white/12 text-white font-semibold"
                                : "text-[#8A929A] hover:text-white"
                            }`}
                          >
                            Update in place
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setRefineBeatId(null)}
                            className="px-3 py-1.5 font-mono text-xs text-[#8A929A] hover:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={handleConfirmRefine}
                            disabled={isBusy || !refineNote.trim()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-xs font-bold text-[#090A0B] bg-[#7BE0AD] rounded-[2px] hover:opacity-90 disabled:opacity-40 whitespace-nowrap"
                          >
                            {busyAction === "refine" && (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            )}
                            {busyAction === "refine" ? "Refining…" : "Apply Refinement"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {rewindBeatId === beat.beat_id && (
                    <div className="mt-3 p-3.5 bg-[#090A0B] border border-white/15 rounded-[2px] space-y-2.5">
                      <div className="font-mono text-xs font-semibold text-white">
                        Fork new take from {formatBeatNumber(beat.beat_id, numMap)}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <select
                          value={rewindActor}
                          onChange={(e) => setRewindActor(e.target.value)}
                          className="px-2.5 py-1.5 font-mono text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px]"
                        >
                          {packet.actors.map((a) => (
                            <option key={a.id} value={a.id}>
                              Note for {a.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={rewindNote}
                          onChange={(e) => setRewindNote(e.target.value)}
                          placeholder="e.g. Don't confess yet. Push harder about Tuesday."
                          className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-[#141618] border border-white/15 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#E03131]"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => setRewindBeatId(null)}
                          className="px-3 py-1.5 font-mono text-xs text-[#8A929A] hover:text-white"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={handleConfirmRewind}
                          className="px-3 py-1.5 font-mono text-xs font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A]"
                        >
                          Rewind &amp; Fork
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}

            {retakeSession && lockedTailBeats.length > 0 && (
              <div className="px-5 py-4 bg-[#090A0B] space-y-2.5">
                <div className="font-mono text-[10.5px] font-bold text-[#A2B5CD]">
                  Locked tail ({lockedTailBeats.length}{" "}
                  {lockedTailBeats.length === 1 ? "beat" : "beats"} preserved on Bridge Beat)
                </div>
                <div className="space-y-2">
                  {lockedTailBeats.map((tb, tailIdx) => {
                    const origNum = tb.original_beat_number ?? allNumMap[tb.beat_id];
                    const nextNum = nonRootBeats.length + 2 + tailIdx;
                    return (
                      <div
                        key={tb.beat_id}
                        className="text-xs text-[#8A929A] pb-2 border-b border-white/6 last:border-b-0 last:pb-0"
                      >
                        <div className="font-mono text-[10.5px] text-[#A2B5CD] tabular-nums">
                          Beat {nextNum} (after bridge)
                          {origNum && origNum !== nextNum && (
                            <span className="text-[#8A929A]"> · was #{origNum}</span>
                          )}
                          {" · "}
                          {tb.speaker_name} · {tb.impulse_type}
                        </div>
                        {tb.resolved_action && (
                          <p className="mt-0.5 text-[#8A929A]">{tb.resolved_action}</p>
                        )}
                        {tb.dialogue && (
                          <p className="mt-0.5 text-[#C1C7CD]">&ldquo;{tb.dialogue}&rdquo;</p>
                        )}
                        {tb.ambient_event && !tb.resolved_action && !tb.dialogue && (
                          <p className="mt-0.5 text-[#8A929A]">{tb.ambient_event}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {branch.length === 1 && (
              <div className="px-5 py-12 text-center space-y-2">
                <p className="text-sm text-[#E6E8EA]">
                  Stage ready. Press <strong className="text-white">Step Beat</strong> or{" "}
                  <strong className="text-white">Run Rehearsal</strong> to begin impulse arbitration.
                </p>
                <p className="text-xs font-mono text-[#8A929A]">
                  Each turn polls the decision model first, then executes the winning actor under strict blindness filtering.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* RIGHT: Director's Chair, System 1 Pulse, Stage Blackboard */}
        <aside className="space-y-4">
          {/* System 1 Pulse Telemetry */}
          <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
                System 1 pulse
              </h2>
              <button
                onClick={onPulseOnly}
                disabled={isBusy || isAutoRunning}
                className="font-mono text-[10px] text-[#E03131] hover:text-white uppercase disabled:opacity-50"
              >
                Sample now
              </button>
            </div>
            <div className="p-4 space-y-4">
              {tensionData.length > 0 ? (
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={tensionData}
                      margin={{ top: 6, right: 8, bottom: 0, left: -24 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="rgba(255,255,255,0.08)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="beat"
                        tick={{ fontSize: 10, fill: "#8A929A" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        domain={[0, 3]}
                        ticks={[0, 1, 2, 3]}
                        tick={{ fontSize: 10, fill: "#8A929A" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#090A0B",
                          border: "1px solid rgba(255,255,255,0.18)",
                          borderRadius: "2px",
                          fontSize: "11px",
                          color: "#E6E8EA",
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="tension"
                        name="Tension (0-3)"
                        stroke="#E03131"
                        strokeWidth={2}
                        dot={{ r: 3, fill: "#E03131" }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-24 flex items-center justify-center bg-[#090A0B] border border-dashed border-white/12 rounded-[2px] font-mono text-[11px] text-[#8A929A]">
                  No pulse samples yet
                </div>
              )}

              {activePulse && (
                <div className="space-y-3 pt-2 border-t border-white/10 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-[#8A929A]">Next impulse</span>
                    <span className="font-mono font-semibold text-white tabular-nums">
                      {activePulse.next_actor.choice} · {activePulse.impulse_type.choice}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    {Object.entries(activePulse.next_actor.probabilities)
                      .sort(([, a], [, b]) => b - a)
                      .map(([actorKey, prob]) => (
                        <div key={actorKey} className="space-y-0.5">
                          <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#8A929A]">
                            <span>{actorKey}</span>
                            <span className="text-[#E6E8EA]">{Math.round(prob * 100)}%</span>
                          </div>
                          <div className="h-1.5 bg-black/50 border border-white/8 overflow-hidden">
                            <div
                              className={`h-full ${
                                actorKey === activePulse.next_actor.choice
                                  ? "bg-[#E03131]"
                                  : "bg-white/30"
                              }`}
                              style={{ width: `${Math.round(prob * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/10">
                    <div>
                      <div className="font-mono text-[10px] text-[#8A929A] uppercase">
                        Folded too early
                      </div>
                      <div className="font-mono text-sm font-bold tabular-nums text-white mt-0.5 flex items-center gap-1">
                        {Math.round(activePulse.folded_too_early.noul * 100)}%
                        {activePulse.folded_too_early.noul >= 0.5 && (
                          <AlertTriangle className="w-3.5 h-3.5 text-[#E03131]" />
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] text-[#8A929A] uppercase">
                        Director gate
                      </div>
                      <div className="font-mono text-sm font-bold text-[#7BE0AD] mt-0.5">
                        {activePulse.director_gate.choice}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Director's Chair */}
          <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
                Director&apos;s chair
              </h2>
            </div>
            <div className="p-4 space-y-4">
              {activeRhythmNote && (
                <div className="p-2.5 bg-[#090A0B] border border-white/12 rounded-[2px] space-y-0.5">
                  <div className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-[#8A929A]">
                    Active rhythm direction
                  </div>
                  <div className="font-mono text-[11px] text-[#A2B5CD] leading-snug">
                    {activeRhythmNote}
                  </div>
                </div>
              )}

              {/* Scene Evaluation & Objective Card */}
              <div className="p-3 bg-[#090A0B] border border-white/12 rounded-[2px] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-[#8A929A] font-semibold">
                    Scene evaluation
                  </span>
                  <button
                    onClick={onEvaluateScene}
                    disabled={isBusy || isAutoRunning || nonRootBeats.length === 0}
                    className="font-mono text-[10.5px] text-[#7BE0AD] hover:text-white disabled:opacity-40 whitespace-nowrap"
                  >
                    {busyAction === "evaluate" ? "Evaluating…" : evaluation ? "Re-evaluate" : "Evaluate"}
                  </button>
                </div>
                {evaluation ? (
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-[10.5px] text-[#8A929A]">Objective</span>
                      <span
                        className={`font-mono text-[10.5px] font-bold ${
                          evaluation.objective_status === "reached"
                            ? "text-[#7BE0AD]"
                            : evaluation.objective_status === "needs_revision"
                              ? "text-[#F59F00]"
                              : "text-[#E6E8EA]"
                        }`}
                      >
                        {evaluation.objective_status === "reached"
                          ? "Goal reached"
                          : evaluation.objective_status === "needs_revision"
                            ? "Needs revision"
                            : "Active"}
                      </span>
                    </div>
                    <p className="text-white leading-snug">{evaluation.objective}</p>
                    <p className="text-[11px] text-[#8A929A] leading-snug">
                      {humanizeBeatRefs(evaluation.diagnosis, allNumMap)}
                    </p>

                    {suggestions.length > 0 && (
                      <div className="pt-2 border-t border-white/10 space-y-1.5">
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                          <span>Suggestions ({suggestions.length})</span>
                          <span className="tabular-nums">
                            {proposedCount > 0 && (
                              <span className="text-[#7BE0AD]">{proposedCount} proposed</span>
                            )}
                            {proposedCount > 0 && rejectedCount > 0 && <span> · </span>}
                            {rejectedCount > 0 && (
                              <span className="text-[#FF8787]">{rejectedCount} rejected</span>
                            )}
                          </span>
                        </div>

                        <div className="space-y-1.5">
                          {suggestions.map((sug) => {
                            const isExpanded = expandedSuggestionIds.has(sug.id);
                            const label =
                              sug.action === "refine_beat"
                                ? `Refine ${formatBeatNumber(sug.target_beat_id, allNumMap)}`
                                : sug.section_start_beat_id === sug.section_end_beat_id
                                  ? `Retake ${formatBeatNumber(sug.section_start_beat_id, allNumMap)}`
                                  : `Retake ${formatBeatNumber(sug.section_start_beat_id, allNumMap)} – ${formatBeatNumber(sug.section_end_beat_id, allNumMap)}`;

                            const cardTone =
                              sug.status === "proposed"
                                ? "border-[#7BE0AD]/40 bg-[#7BE0AD]/[0.05]"
                                : sug.status === "rejected"
                                  ? "border-[#E03131]/40 bg-[#E03131]/[0.06]"
                                  : "border-white/10 bg-white/[0.02]";

                            const badgeTone =
                              sug.status === "proposed"
                                ? "text-[#7BE0AD]"
                                : sug.status === "rejected"
                                  ? "text-[#FF8787]"
                                  : "text-[#8A929A]";

                            const statusLabel =
                              sug.status === "proposed"
                                ? "Proposed"
                                : sug.status === "rejected"
                                  ? "Rejected"
                                  : "Applied";

                            return (
                              <div
                                key={sug.id}
                                className={`border rounded-[2px] overflow-hidden ${cardTone}`}
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleSuggestionExpand(sug.id)}
                                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-white/[0.03] transition-colors"
                                >
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    {isExpanded ? (
                                      <ChevronDown className="w-3 h-3 text-[#8A929A] shrink-0" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3 text-[#8A929A] shrink-0" />
                                    )}
                                    <span
                                      className={`font-mono text-[10.5px] font-semibold truncate ${
                                        sug.status === "rejected"
                                          ? "text-[#C1C7CD]"
                                          : "text-white"
                                      }`}
                                    >
                                      {label}
                                    </span>
                                  </span>
                                  <span className={`font-mono text-[10px] shrink-0 ${badgeTone}`}>
                                    {statusLabel}
                                  </span>
                                </button>

                                {isExpanded && (
                                  <div className="px-2.5 pb-2.5 pt-1 border-t border-white/8 space-y-2 text-[11px]">
                                    <p className="text-[#E6E8EA] leading-snug">
                                      &ldquo;{humanizeBeatRefs(sug.instruction, allNumMap)}&rdquo;
                                    </p>
                                    {(sug.preserve_elements?.length ?? 0) > 0 && (
                                      <p className="text-[10.5px] text-[#7BE0AD] leading-snug font-mono">
                                        Maintain: {sug.preserve_elements!.join(" · ")}
                                      </p>
                                    )}
                                    {sug.reason && (
                                      <p className="text-[10.5px] text-[#8A929A] leading-snug">
                                        {humanizeBeatRefs(sug.reason, allNumMap)}
                                      </p>
                                    )}
                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[10.5px]">
                                      {sug.status !== "accepted" && (
                                        <button
                                          type="button"
                                          onClick={() => onAcceptSuggestion(sug)}
                                          disabled={isBusy || isAutoRunning}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 font-bold text-[#090A0B] bg-[#7BE0AD] rounded-[2px] hover:opacity-90 disabled:opacity-40 whitespace-nowrap"
                                        >
                                          <Check className="w-3 h-3" />
                                          Accept &amp; Apply
                                        </button>
                                      )}
                                      {sug.status === "proposed" && (
                                        <button
                                          type="button"
                                          onClick={() => onRejectSuggestion(sug.id)}
                                          disabled={isBusy || isAutoRunning}
                                          className="inline-flex items-center gap-1 px-2 py-1 text-[#FF8787] border border-[#E03131]/40 rounded-[2px] hover:bg-[#E03131]/15 disabled:opacity-40 whitespace-nowrap"
                                        >
                                          <X className="w-3 h-3" />
                                          Reject
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => onDeleteSuggestion(sug.id)}
                                        disabled={isBusy || isAutoRunning}
                                        className="ml-auto inline-flex items-center gap-1 px-2 py-1 text-[#8A929A] hover:text-white disabled:opacity-40 whitespace-nowrap"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        Delete
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#8A929A] leading-snug">
                    Run Evaluate to critique the whole take, set a clear objective, and build a list of suggestions you can apply, reject, or delete.
                  </p>
                )}
              </div>

              {Object.keys(tree.whispers).length > 0 && (
                <div className="p-3 bg-[#090A0B] border border-[#E03131]/40 rounded-[2px] space-y-1 text-xs">
                  <div className="font-mono text-[10px] uppercase text-[#8A929A]">
                    Queued private whispers
                  </div>
                  {Object.entries(tree.whispers).map(([aId, note]) => (
                    <div key={aId} className="text-[#FF8787] font-mono text-[11px]">
                      <span className="font-bold">{aId}:</span> {note}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                <label className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#8A929A] flex items-center gap-1.5">
                  <MessageSquare className="w-3 h-3" />
                  Private whisper (next turn only)
                </label>
                <select
                  value={whisperActor}
                  onChange={(e) => setWhisperActor(e.target.value)}
                  className="w-full px-3 py-1.5 font-mono text-xs bg-[#090A0B] border border-white/12 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#E03131]"
                >
                  {packet.actors.map((a) => (
                    <option key={a.id} value={a.id}>
                      To {a.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={whisperText}
                    onChange={(e) => setWhisperText(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSendWhisper()}
                    placeholder="You're conceding too fast..."
                    className="flex-1 px-3 py-1.5 text-xs bg-[#090A0B] border border-white/12 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#E03131]"
                  />
                  <button
                    onClick={handleSendWhisper}
                    disabled={!whisperText.trim()}
                    className="px-3 py-1.5 font-mono text-[11px] font-bold bg-[#E03131] text-white rounded-[2px] hover:bg-[#C92A2A] disabled:opacity-40 whitespace-nowrap"
                  >
                    Whisper
                  </button>
                </div>
              </div>

              <div className="space-y-2 pt-3 border-t border-white/10">
                <label className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#8A929A] flex items-center gap-1.5">
                  <Wind className="w-3 h-3" />
                  Inject live world cue
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={worldCueText}
                    onChange={(e) => setWorldCueText(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSendCue()}
                    placeholder="Radiator clanks; siren passes..."
                    className="flex-1 px-3 py-1.5 text-xs bg-[#090A0B] border border-white/12 text-[#E6E8EA] rounded-[2px] focus:outline-none focus:border-[#E03131]"
                  />
                  <button
                    onClick={handleSendCue}
                    disabled={!worldCueText.trim()}
                    className="px-3 py-1.5 font-mono text-[11px] font-medium border border-white/15 bg-white/6 text-white rounded-[2px] hover:bg-white/12 disabled:opacity-40 whitespace-nowrap"
                  >
                    Trigger
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Stage Blackboard */}
          <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
                Stage blackboard
              </h2>
            </div>
            <div className="p-4">
              {latestNode?.world_state && (
                <div className="space-y-3 text-xs">
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#8A929A] mb-1.5">
                      Positions
                    </div>
                    <div className="space-y-1">
                      {Object.entries(latestNode.world_state.positions).map(([aId, pos]) => (
                        <div key={aId} className="flex justify-between font-mono text-[11px]">
                          <span className="text-white">{aId}</span>
                          <span className="text-[#8A929A]">@ {pos}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-white/10">
                    <div className="font-mono text-[10px] uppercase text-[#8A929A] mb-1.5">
                      Props (click to mutate)
                    </div>
                    <div className="space-y-1">
                      {Object.entries(latestNode.world_state.props).map(([name, val]) => (
                        <div key={name}>
                          {editingProp === name ? (
                            <div className="p-2.5 bg-[#090A0B] border border-white/15 rounded-[2px] space-y-1.5">
                              <div className="font-mono font-semibold text-white">{name}</div>
                              <input
                                type="text"
                                value={propLocDraft}
                                onChange={(e) => setPropLocDraft(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] bg-[#141618] border border-white/12 text-[#E6E8EA] rounded-[2px] font-mono"
                                placeholder="location"
                              />
                              <input
                                type="text"
                                value={propStateDraft}
                                onChange={(e) => setPropStateDraft(e.target.value)}
                                className="w-full px-2 py-1 text-[11px] bg-[#141618] border border-white/12 text-[#E6E8EA] rounded-[2px] font-mono"
                                placeholder="state"
                              />
                              <div className="flex justify-end gap-2">
                                <button
                                  onClick={() => setEditingProp(null)}
                                  className="font-mono text-[11px] text-[#8A929A]"
                                >
                                  Cancel
                                </button>
                                <button
                                  onClick={savePropEdit}
                                  className="font-mono text-[11px] font-bold text-[#E03131]"
                                >
                                  Update
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              onClick={() => startPropEdit(name, val.location, val.state)}
                              className="w-full flex items-baseline justify-between gap-2 text-left hover:bg-white/5 rounded-[2px] px-1.5 py-1 -mx-1.5 transition-colors"
                            >
                              <span className="font-mono text-[11px] text-[#7BE0AD] shrink-0">
                                {name}
                              </span>
                              <span className="font-mono text-[10.5px] text-[#8A929A] truncate">
                                {val.location} · {val.state}
                              </span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Soft Beat Checklist */}
          <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-[#8A929A]" />
                Soft beats
              </h2>
            </div>
            <ol className="p-4 space-y-2 text-xs text-[#8A929A]">
              {packet.soft_beats.map((b, i) => {
                const done = tree.completed_beats.includes(i + 1);
                return (
                  <li key={i} className="flex items-start gap-2">
                    <span
                      className={`font-mono tabular-nums mt-0.5 ${
                        done ? "text-[#E03131] font-bold" : "text-white/30"
                      }`}
                    >
                      {i + 1}.
                    </span>
                    <span className={done ? "text-white font-medium" : ""}>{b}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        </aside>
      </div>
    </div>
  );
}

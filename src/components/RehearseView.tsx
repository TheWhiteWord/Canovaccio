import { useEffect, useState } from "react";
import {
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Wind,
  AlertTriangle,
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
  getBranch,
  getEffectiveDialogue,
} from "../shared/engineHelpers.js";
import type {
  BeatNode,
  CanovaccioPacket,
  SystemOnePulse,
  TakeTreeState,
} from "../shared/types.js";

interface RehearseViewProps {
  presets: CanovaccioPacket[];
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  isBusy: boolean;
  isAutoRunning: boolean;
  lastPulse: SystemOnePulse | null;
  savedStats: { director: number; world: number };
  onSelectPreset: (id: string) => void;
  onStepBeat: (options?: { forceDirectorCheck?: boolean }) => void;
  onPulseOnly: () => void;
  onResetScene: () => void;
  onQueueWhisper: (actorId: string, note: string) => void;
  onInjectWorldCue: (note: string) => void;
  onUpdateProp: (propName: string, location: string, state: string) => void;
  onRewindTo: (beatId: string, targetActor: string | null, note: string) => void;
  onInspectBeat: (beat: BeatNode) => void;
}

export function RehearseView({
  presets,
  packet,
  tree,
  isBusy,
  isAutoRunning,
  lastPulse,
  savedStats,
  onSelectPreset,
  onStepBeat,
  onPulseOnly,
  onResetScene,
  onQueueWhisper,
  onInjectWorldCue,
  onUpdateProp,
  onRewindTo,
  onInspectBeat,
}: RehearseViewProps) {
  const [showSubtext, setShowSubtext] = useState(true);
  const [whisperActor, setWhisperActor] = useState(packet.actors[0]?.id ?? "");
  const [whisperText, setWhisperText] = useState("");
  const [worldCueText, setWorldCueText] = useState("");
  const [rewindBeatId, setRewindBeatId] = useState<string | null>(null);
  const [rewindNote, setRewindNote] = useState("");
  const [rewindActor, setRewindActor] = useState<string>(packet.actors[0]?.id ?? "");
  const [editingProp, setEditingProp] = useState<string | null>(null);
  const [propStateDraft, setPropStateDraft] = useState("");
  const [propLocDraft, setPropLocDraft] = useState("");

  useEffect(() => {
    const firstId = packet.actors[0]?.id ?? "";
    if (!packet.actors.some((a) => a.id === whisperActor)) setWhisperActor(firstId);
    if (!packet.actors.some((a) => a.id === rewindActor)) setRewindActor(firstId);
  }, [packet.actors, whisperActor, rewindActor]);

  const branch = getBranch(tree);
  const latestNode = branch[branch.length - 1];
  const heading = composeSceneHeading(packet);

  const tensionData = branch
    .filter((b) => b.pulse)
    .map((b) => ({
      beat: b.beat_id.replace("beat_", "#"),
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
            {isBusy ? (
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
                {savedStats.director} director saved · {savedStats.world} world saved
              </span>
            </div>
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

          <div className="divide-y divide-white/8">
            {branch.map((beat, idx) => {
              const effDialogue = getEffectiveDialogue(branch, idx);
              const isInterrupted =
                beat.dialogue &&
                branch[idx + 1]?.impulse_type === "INTERRUPT" &&
                Boolean(branch[idx + 1]?.interrupted_dialogue_override);

              return (
                <article
                  key={beat.beat_id}
                  className={`px-5 py-4 transition-colors ${
                    beat.speaker_id === "WORLD" ? "bg-black/25" : "hover:bg-white/[0.02]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className="font-mono text-[#8A929A] tabular-nums">
                        {beat.beat_id}
                      </span>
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
                            setRewindBeatId(beat.beat_id);
                            setRewindActor(
                              beat.speaker_id !== "WORLD"
                                ? beat.speaker_id
                                : packet.actors[0]?.id ?? ""
                            );
                          }}
                          className="inline-flex items-center gap-1 text-[#8A929A] hover:text-[#E03131] whitespace-nowrap"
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
                      [Remains silent]
                    </p>
                  ) : null}

                  {beat.director_decision && (
                    <div className="mt-3 pt-2 border-t border-white/8 flex flex-wrap items-baseline justify-between gap-2 text-xs text-[#8A929A]">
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
                  )}

                  {rewindBeatId === beat.beat_id && (
                    <div className="mt-3 p-3.5 bg-[#090A0B] border border-white/15 rounded-[2px] space-y-2.5">
                      <div className="font-mono text-xs font-semibold text-white">
                        Fork new take from {beat.beat_id}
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

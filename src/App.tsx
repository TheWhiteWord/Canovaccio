import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";
import { PRESET_PACKETS } from "./shared/presets.js";
import { createInitialTakeTree, nextBeatId } from "./shared/engineHelpers.js";
import type {
  BeatNode,
  CanovaccioPacket,
  PlaywrightOutput,
  StepBeatResponse,
  SystemOnePulse,
  TakeTreeState,
} from "./shared/types.js";
import { RehearseView } from "./components/RehearseView.js";
import { TakeTreeView } from "./components/TakeTreeView.js";
import { ScriptView } from "./components/ScriptView.js";
import { SetupView } from "./components/SetupView.js";
import { ProjectionModal } from "./components/ProjectionModal.js";

type TabKey = "rehearse" | "takes" | "script" | "setup";

const STORAGE_KEY = "canovaccio_studio_v1";

interface SavedState {
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  scriptOutput: PlaywrightOutput | null;
  savedStats: { director: number; world: number };
}

function loadSavedState(): SavedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SavedState;
      if (parsed.packet && parsed.tree && parsed.tree.nodes) {
        return parsed;
      }
    }
  } catch {
    // Fallback to initial preset
  }
  const initialPacket = PRESET_PACKETS[0];
  return {
    packet: initialPacket,
    tree: createInitialTakeTree(initialPacket),
    scriptOutput: null,
    savedStats: { director: 0, world: 0 },
  };
}

export default function App() {
  const initial = useRef(loadSavedState());
  const [activeTab, setActiveTab] = useState<TabKey>("rehearse");
  const [packet, setPacket] = useState<CanovaccioPacket>(initial.current.packet);
  const [tree, setTree] = useState<TakeTreeState>(initial.current.tree);
  const [scriptOutput, setScriptOutput] = useState<PlaywrightOutput | null>(
    initial.current.scriptOutput
  );
  const [savedStats, setSavedStats] = useState(initial.current.savedStats);
  const [lastPulse, setLastPulse] = useState<SystemOnePulse | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isAutoRunning, setIsAutoRunning] = useState(false);
  const [isCompiling, setIsCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inspectBeat, setInspectBeat] = useState<BeatNode | null>(null);

  const autoStopRef = useRef(false);
  const treeRef = useRef(tree);
  const packetRef = useRef(packet);
  treeRef.current = tree;
  packetRef.current = packet;

  // Persist workspace to localStorage
  useEffect(() => {
    try {
      const payload: SavedState = { packet, tree, scriptOutput, savedStats };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [packet, tree, scriptOutput, savedStats]);

  const handleStepBeat = useCallback(
    async (options?: { forceDirectorCheck?: boolean }): Promise<StepBeatResponse | null> => {
      setErrorMsg(null);
      setIsBusy(true);
      try {
        const res = await fetch("/api/rehearsal/step", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            packet: packetRef.current,
            tree: treeRef.current,
            options: { maxRewinds: 3, ...options },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || `Request failed (${res.status})`);
        }
        const typed = data as StepBeatResponse;
        setTree(typed.tree);
        treeRef.current = typed.tree;
        setLastPulse(typed.pulse);
        setSavedStats((s) => ({
          director: s.director + (typed.system_one_saved_director ? 1 : 0),
          world: s.world + (typed.system_one_saved_world ? 1 : 0),
        }));
        return typed;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to run beat");
        return null;
      } finally {
        setIsBusy(false);
      }
    },
    []
  );

  const handleToggleAutoRun = useCallback(async () => {
    if (isAutoRunning) {
      autoStopRef.current = true;
      setIsAutoRunning(false);
      return;
    }
    setActiveTab("rehearse");
    autoStopRef.current = false;
    setIsAutoRunning(true);
    setErrorMsg(null);

    const maxSteps = 12;
    for (let i = 0; i < maxSteps; i++) {
      if (autoStopRef.current) break;
      const result = await handleStepBeat();
      if (!result || result.did_cut) break;
    }
    setIsAutoRunning(false);
    autoStopRef.current = false;
  }, [isAutoRunning, handleStepBeat]);

  const handlePulseOnly = useCallback(async () => {
    setErrorMsg(null);
    setIsBusy(true);
    try {
      const res = await fetch("/api/rehearsal/pulse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packet, tree }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Pulse failed (${res.status})`);
      setLastPulse(data.pulse as SystemOnePulse);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to sample pulse");
    } finally {
      setIsBusy(false);
    }
  }, [packet, tree]);

  const handleCompileScript = useCallback(
    async (includeAnchors: boolean) => {
      setErrorMsg(null);
      setIsCompiling(true);
      try {
        const res = await fetch("/api/playwright/compile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ packet, tree, includeAnchors }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `Compile failed (${res.status})`);
        setScriptOutput(data as PlaywrightOutput);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to compile script");
      } finally {
        setIsCompiling(false);
      }
    },
    [packet, tree]
  );

  const handleSelectPreset = (id: string) => {
    const found = PRESET_PACKETS.find((p) => p.id === id);
    if (!found) return;
    autoStopRef.current = true;
    setIsAutoRunning(false);
    setPacket(found);
    setTree(createInitialTakeTree(found));
    setScriptOutput(null);
    setLastPulse(null);
    setSavedStats({ director: 0, world: 0 });
    setErrorMsg(null);
  };

  const handleResetScene = () => {
    autoStopRef.current = true;
    setIsAutoRunning(false);
    setTree(createInitialTakeTree(packet));
    setScriptOutput(null);
    setLastPulse(null);
    setSavedStats({ director: 0, world: 0 });
    setErrorMsg(null);
  };

  const handleQueueWhisper = (actorId: string, note: string) => {
    setTree((prev) => ({
      ...prev,
      whispers: { ...prev.whispers, [actorId]: note },
    }));
  };

  const handleInjectWorldCue = (note: string) => {
    setTree((prev) => {
      const parent = prev.nodes[prev.head_id];
      if (!parent) return prev;
      const { seq, beat_id } = nextBeatId(prev.seq);
      const cueNode: BeatNode = {
        beat_id,
        parent_id: prev.head_id,
        branch_name: prev.current_branch_name,
        speaker_id: "WORLD",
        speaker_name: "WORLD",
        impulse_type: "WORLD_BEAT",
        private_subtext: null,
        tactic: null,
        resolved_action: null,
        dialogue: null,
        interrupted_dialogue_override: null,
        ambient_event: note,
        world_state: structuredClone(parent.world_state),
        consumed_whisper: null,
        created_at: new Date().toISOString(),
      };
      return {
        ...prev,
        seq,
        head_id: beat_id,
        nodes: { ...prev.nodes, [beat_id]: cueNode },
      };
    });
  };

  const handleUpdateProp = (propName: string, location: string, state: string) => {
    setTree((prev) => {
      const head = prev.nodes[prev.head_id];
      if (!head) return prev;
      const nextWorld = structuredClone(head.world_state);
      nextWorld.props[propName] = { location, state };
      const updatedHead: BeatNode = { ...head, world_state: nextWorld };
      return {
        ...prev,
        nodes: { ...prev.nodes, [prev.head_id]: updatedHead },
      };
    });
  };

  const handleRewindTo = (
    beatId: string,
    targetActor: string | null,
    note: string
  ) => {
    setTree((prev) => {
      if (!prev.nodes[beatId]) return prev;
      const nextTakeNum = prev.take_counter + 1;
      const nextBranch = `take_${nextTakeNum}`;
      const nextWhispers = { ...prev.whispers };
      if (targetActor && note) {
        nextWhispers[targetActor] = `[RETAKE NOTE]: ${note}`;
      }
      return {
        ...prev,
        head_id: beatId,
        take_counter: nextTakeNum,
        current_branch_name: nextBranch,
        whispers: nextWhispers,
        rewinds_used: prev.rewinds_used + 1,
        status: "idle",
      };
    });
    setActiveTab("rehearse");
  };

  const handleSelectHead = (beatId: string, branchName: string) => {
    setTree((prev) => ({
      ...prev,
      head_id: beatId,
      current_branch_name: branchName,
    }));
  };

  const handleUpdatePacket = (next: CanovaccioPacket) => {
    setPacket(next);
    setTree(createInitialTakeTree(next));
    setScriptOutput(null);
    setLastPulse(null);
    setSavedStats({ director: 0, world: 0 });
  };

  const navItems: Array<{ key: TabKey; label: string }> = [
    { key: "rehearse", label: "Rehearse" },
    { key: "takes", label: "Takes" },
    { key: "script", label: "Script" },
    { key: "setup", label: "Setup" },
  ];

  return (
    <div className="min-h-screen flex flex-col text-[#E6E8EA]">
      {/* 3-Zone HUD Command Header */}
      <header className="sticky top-0 z-30 bg-[#0E1012]/90 backdrop-blur-md border-b border-white/15">
        <div className="max-w-[1560px] mx-auto px-6 h-[72px] flex items-center justify-between gap-8">
          {/* Zone 1: Single wordmark */}
          <button
            onClick={() => setActiveTab("rehearse")}
            className="font-display text-2xl font-extrabold tracking-[-0.04em] uppercase text-white whitespace-nowrap shrink-0"
          >
            CANOVACCIO
          </button>

          {/* Zone 2: Segmented nav tabs */}
          <nav className="flex items-center gap-1 p-1 bg-black/40 border border-white/10 rounded overflow-x-auto">
            {navItems.map((item) => (
              <button
                key={item.key}
                onClick={() => setActiveTab(item.key)}
                className={`px-4 py-1.5 font-mono text-[11px] uppercase tracking-[0.06em] rounded-[2px] transition-colors whitespace-nowrap shrink-0 border ${
                  activeTab === item.key
                    ? "bg-[#141618] text-white border-white/20"
                    : "bg-transparent text-[#8A929A] border-transparent hover:text-white"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Primary action button */}
          <button
            onClick={handleToggleAutoRun}
            disabled={isBusy && !isAutoRunning}
            className={`inline-flex items-center gap-2 px-4 py-2 font-mono text-xs font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 ${
              isAutoRunning
                ? "bg-[#1B1E21] text-white border border-white/20 hover:bg-[#25292E]"
                : "bg-[#E03131] text-white hover:bg-[#C92A2A] hud-glow"
            } disabled:opacity-50`}
          >
            {isAutoRunning ? (
              <>
                <Pause className="w-3.5 h-3.5" />
                Pause
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-current" />
                Run Rehearsal
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1560px] mx-auto px-6 py-6">
        {errorMsg && (
          <div className="mb-5 flex items-start justify-between gap-4 px-4 py-3 bg-[#141618] border border-[#E03131]/50 rounded-[2px] text-sm text-[#FF8787]">
            <span>{errorMsg}</span>
            <button
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss error"
              className="p-0.5 text-[#8A929A] hover:text-white rounded-[2px]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {activeTab === "rehearse" && (
          <RehearseView
            presets={PRESET_PACKETS}
            packet={packet}
            tree={tree}
            isBusy={isBusy}
            isAutoRunning={isAutoRunning}
            lastPulse={lastPulse}
            savedStats={savedStats}
            onSelectPreset={handleSelectPreset}
            onStepBeat={handleStepBeat}
            onPulseOnly={handlePulseOnly}
            onResetScene={handleResetScene}
            onQueueWhisper={handleQueueWhisper}
            onInjectWorldCue={handleInjectWorldCue}
            onUpdateProp={handleUpdateProp}
            onRewindTo={handleRewindTo}
            onInspectBeat={setInspectBeat}
          />
        )}

        {activeTab === "takes" && (
          <TakeTreeView
            tree={tree}
            actors={packet.actors.map((a) => ({ id: a.id, name: a.name }))}
            onSelectHead={handleSelectHead}
            onForkFrom={handleRewindTo}
          />
        )}

        {activeTab === "script" && (
          <ScriptView
            packet={packet}
            tree={tree}
            scriptOutput={scriptOutput}
            isCompiling={isCompiling}
            onCompile={handleCompileScript}
            onJumpRewind={(beatId) =>
              handleRewindTo(
                beatId,
                packet.actors[0]?.id ?? null,
                "Adjust delivery from anchored script line."
              )
            }
          />
        )}

        {activeTab === "setup" && (
          <SetupView
            packet={packet}
            tree={tree}
            scriptOutput={scriptOutput}
            onUpdatePacket={handleUpdatePacket}
          />
        )}
      </main>

      {inspectBeat && (
        <ProjectionModal
          packet={packet}
          tree={tree}
          beat={inspectBeat}
          onClose={() => setInspectBeat(null)}
        />
      )}
    </div>
  );
}

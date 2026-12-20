import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";
import { PRESET_PACKETS } from "./shared/presets.js";
import {
  createInitialTakeTree,
  getBranch,
  nextBeatId,
  sliceBranchSegments,
} from "./shared/engineHelpers.js";
import type {
  BeatNode,
  BridgeBeatResponse,
  BridgeReadinessResponse,
  CanovaccioPacket,
  CheckContinuityResponse,
  EditMode,
  EvaluateSceneResponse,
  PlaywrightOutput,
  RefineBeatResponse,
  SceneSuggestion,
  StepBeatResponse,
  SystemOnePulse,
  TakeTreeState,
} from "./shared/types.js";
import { RehearseView } from "./components/RehearseView.js";
import { TakeTreeView } from "./components/TakeTreeView.js";
import { ScriptView } from "./components/ScriptView.js";
import { SetupView } from "./components/SetupView.js";
import { SettingsView } from "./components/SettingsView.js";
import { ProjectionModal } from "./components/ProjectionModal.js";
import {
  DEFAULT_ENGINE_SETTINGS,
  clampEngineSettings,
} from "./shared/settings.js";
import type { EngineSettings } from "./shared/types.js";

type TabKey = "rehearse" | "takes" | "script" | "setup" | "settings";

const STORAGE_KEY = "canovaccio_studio_v1";
const SETTINGS_STORAGE_KEY = "canovaccio_settings_v1";

function loadSavedSettings(): EngineSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      return clampEngineSettings(JSON.parse(raw));
    }
  } catch {
    // Fallback to defaults
  }
  return structuredClone(DEFAULT_ENGINE_SETTINGS);
}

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
  const [busyAction, setBusyAction] = useState<
    null | "step" | "refine" | "evaluate" | "readiness" | "bridge" | "pulse" | "continuity"
  >(null);
  const [isAutoRunning, setIsAutoRunning] = useState(false);
  const [isCompiling, setIsCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [continuityStatus, setContinuityStatus] = useState<{
    warningsCount: number;
    beatsChecked: number;
    checkedAt: string;
  } | null>(null);
  const [inspectBeat, setInspectBeat] = useState<BeatNode | null>(null);
  const [settings, setSettings] = useState<EngineSettings>(() => loadSavedSettings());

  const autoStopRef = useRef(false);
  const treeRef = useRef(tree);
  const packetRef = useRef(packet);
  const settingsRef = useRef(settings);
  treeRef.current = tree;
  packetRef.current = packet;
  settingsRef.current = settings;

  // Persist workspace to localStorage
  useEffect(() => {
    try {
      const payload: SavedState = { packet, tree, scriptOutput, savedStats };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [packet, tree, scriptOutput, savedStats]);

  // Persist EngineSettings separately so switching scenes never wipes tuning preferences
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore quota errors
    }
  }, [settings]);

  const handleStepBeat = useCallback(
    async (options?: { forceDirectorCheck?: boolean }): Promise<StepBeatResponse | null> => {
      setErrorMsg(null);
      setIsBusy(true);
      setBusyAction("step");
      try {
        const res = await fetch("/api/rehearsal/step", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            packet: packetRef.current,
            tree: treeRef.current,
            settings: settingsRef.current,
            options: { maxRewinds: settingsRef.current.limits.maxRewinds, ...options },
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
        setBusyAction(null);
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

    const maxSteps = settingsRef.current.limits.maxAutoSteps;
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
    setBusyAction("pulse");
    try {
      const res = await fetch("/api/rehearsal/pulse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packet, tree, settings: settingsRef.current }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Pulse failed (${res.status})`);
      setLastPulse(data.pulse as SystemOnePulse);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to sample pulse");
    } finally {
      setIsBusy(false);
      setBusyAction(null);
    }
  }, [packet, tree]);

  const handleRefineBeat = useCallback(
    async (
      targetBeatId: string,
      instruction: string,
      mode: EditMode,
      preserveElements?: string[]
    ): Promise<boolean> => {
      setErrorMsg(null);
      setIsBusy(true);
      setBusyAction("refine");
      try {
        const res = await fetch("/api/rehearsal/refine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            packet: packetRef.current,
            tree: treeRef.current,
            targetBeatId,
            instruction,
            mode,
            preserveElements,
            settings: settingsRef.current,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `Refine failed (${res.status})`);
        const typed = data as RefineBeatResponse;
        setTree(typed.tree);
        treeRef.current = typed.tree;
        return true;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to refine beat");
        return false;
      } finally {
        setIsBusy(false);
        setBusyAction(null);
      }
    },
    []
  );

  const handleEvaluateScene = useCallback(async () => {
    setErrorMsg(null);
    setIsBusy(true);
    setBusyAction("evaluate");
    try {
      const res = await fetch("/api/rehearsal/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packet: packetRef.current,
          tree: treeRef.current,
          priorObjective: treeRef.current.scene_evaluation?.objective ?? null,
          settings: settingsRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Evaluation failed (${res.status})`);
      const typed = data as EvaluateSceneResponse;
      setTree(typed.tree);
      treeRef.current = typed.tree;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to evaluate scene");
    } finally {
      setIsBusy(false);
      setBusyAction(null);
    }
  }, []);

  const handleCheckContinuity = useCallback(async () => {
    setErrorMsg(null);
    setIsBusy(true);
    setBusyAction("continuity");
    try {
      const res = await fetch("/api/rehearsal/continuity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packet: packetRef.current,
          tree: treeRef.current,
          settings: settingsRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Continuity check failed (${res.status})`);
      const typed = data as CheckContinuityResponse;
      setTree(typed.tree);
      treeRef.current = typed.tree;
      const checkedBeats = getBranch(typed.tree).filter((b) => b.impulse_type !== "START").length;
      setContinuityStatus({
        warningsCount: typed.warnings_count,
        beatsChecked: checkedBeats,
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to check continuity");
    } finally {
      setIsBusy(false);
      setBusyAction(null);
    }
  }, []);

  const handleDismissContinuityWarning = useCallback((beatId: string, warningIndex: number) => {
    setTree((prev) => {
      const node = prev.nodes[beatId];
      if (!node || !node.continuity_warnings) return prev;
      const nextWarnings = node.continuity_warnings.filter((_, i) => i !== warningIndex);
      const nextTree: TakeTreeState = {
        ...prev,
        nodes: {
          ...prev.nodes,
          [beatId]: { ...node, continuity_warnings: nextWarnings },
        },
      };
      treeRef.current = nextTree;
      return nextTree;
    });
  }, []);

  const handleStartSectionRetake = useCallback(
    (
      startBeatId: string,
      endBeatId: string,
      objective: string,
      mode: EditMode,
      preserveElements?: string[]
    ) => {
      try {
        const current = treeRef.current;
        const branch = getBranch(current);
        const { prefix, tail } = sliceBranchSegments(branch, startBeatId, endBeatId);
        const prefixBeat = prefix[prefix.length - 1];
        if (!prefixBeat) {
          throw new Error("Could not locate prefix anchor for section retake.");
        }
        const nextTakeNum =
          mode === "fork" ? current.take_counter + 1 : current.take_counter;
        const nextBranchName =
          mode === "fork" ? `take_${nextTakeNum}` : current.current_branch_name;
        const cleanPreserve = (preserveElements ?? [])
          .map((item) => item.trim())
          .filter(Boolean);
        const updated: TakeTreeState = {
          ...current,
          head_id: prefixBeat.beat_id,
          take_counter: nextTakeNum,
          current_branch_name: nextBranchName,
          status: "idle",
          section_retake: {
            active: true,
            mode,
            prefix_beat_id: prefixBeat.beat_id,
            original_start_beat_id: startBeatId,
            original_end_beat_id: endBeatId,
            original_branch_head_id: current.head_id,
            original_branch_name: current.current_branch_name,
            locked_tail_beat_ids: tail.map((b) => b.beat_id),
            objective: objective.trim(),
            ...(cleanPreserve.length > 0 ? { preserve_elements: cleanPreserve } : {}),
            branch_name: nextBranchName,
            generated_beat_ids: [],
            bridge_readiness: null,
          },
        };
        setErrorMsg(null);
        setTree(updated);
        treeRef.current = updated;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Invalid section range");
      }
    },
    []
  );

  const handleCancelSectionRetake = useCallback(() => {
    setTree((prev) => {
      const session = prev.section_retake;
      if (!session) return prev;
      const next: TakeTreeState = {
        ...prev,
        head_id: session.original_branch_head_id,
        current_branch_name: session.original_branch_name,
        section_retake: null,
      };
      treeRef.current = next;
      return next;
    });
  }, []);

  const updateSuggestionStatus = useCallback(
    (suggestionId: string, status: SceneSuggestion["status"]) => {
      setTree((prev) => {
        const evalObj = prev.scene_evaluation;
        if (!evalObj) return prev;
        const baseList: SceneSuggestion[] =
          evalObj.suggestions ??
          (evalObj.recommended_action !== "none" && evalObj.suggested_instruction
            ? [
                {
                  id: `legacy_${evalObj.evaluated_head_id}`,
                  action: evalObj.recommended_action,
                  target_beat_id: evalObj.target_beat_id,
                  section_start_beat_id: evalObj.section_start_beat_id,
                  section_end_beat_id: evalObj.section_end_beat_id,
                  instruction: evalObj.suggested_instruction,
                  reason: evalObj.diagnosis,
                  status: "proposed",
                  created_at: evalObj.created_at,
                },
              ]
            : []);
        const nextSuggestions = baseList.map((s) =>
          s.id === suggestionId ? { ...s, status } : s
        );
        const nextTree: TakeTreeState = {
          ...prev,
          scene_evaluation: { ...evalObj, suggestions: nextSuggestions },
        };
        treeRef.current = nextTree;
        return nextTree;
      });
    },
    []
  );

  const handleRejectSuggestion = useCallback(
    (suggestionId: string) => {
      updateSuggestionStatus(suggestionId, "rejected");
    },
    [updateSuggestionStatus]
  );

  const handleDeleteSuggestion = useCallback((suggestionId: string) => {
    setTree((prev) => {
      const evalObj = prev.scene_evaluation;
      if (!evalObj) return prev;
      const baseList: SceneSuggestion[] =
        evalObj.suggestions ??
        (evalObj.recommended_action !== "none" && evalObj.suggested_instruction
          ? [
              {
                id: `legacy_${evalObj.evaluated_head_id}`,
                action: evalObj.recommended_action,
                target_beat_id: evalObj.target_beat_id,
                section_start_beat_id: evalObj.section_start_beat_id,
                section_end_beat_id: evalObj.section_end_beat_id,
                instruction: evalObj.suggested_instruction,
                reason: evalObj.diagnosis,
                status: "proposed",
                created_at: evalObj.created_at,
              },
            ]
          : []);
      const nextSuggestions = baseList.filter((s) => s.id !== suggestionId);
      const nextTree: TakeTreeState = {
        ...prev,
        scene_evaluation: { ...evalObj, suggestions: nextSuggestions },
      };
      treeRef.current = nextTree;
      return nextTree;
    });
  }, []);

  const handleAcceptSuggestion = useCallback(
    async (suggestion: SceneSuggestion) => {
      if (suggestion.action === "refine_beat" && suggestion.target_beat_id) {
        const ok = await handleRefineBeat(
          suggestion.target_beat_id,
          suggestion.instruction,
          "fork",
          suggestion.preserve_elements
        );
        if (ok) {
          updateSuggestionStatus(suggestion.id, "accepted");
        }
      } else if (
        suggestion.action === "retake_section" &&
        suggestion.section_start_beat_id &&
        suggestion.section_end_beat_id
      ) {
        handleStartSectionRetake(
          suggestion.section_start_beat_id,
          suggestion.section_end_beat_id,
          suggestion.instruction,
          "fork",
          suggestion.preserve_elements
        );
        updateSuggestionStatus(suggestion.id, "accepted");
      }
    },
    [handleRefineBeat, handleStartSectionRetake, updateSuggestionStatus]
  );

  const handleCheckBridgeReadiness = useCallback(async () => {
    setErrorMsg(null);
    setIsBusy(true);
    setBusyAction("readiness");
    try {
      const res = await fetch("/api/rehearsal/bridge-readiness", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packet: packetRef.current,
          tree: treeRef.current,
          settings: settingsRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Bridge check failed (${res.status})`);
      const typed = data as BridgeReadinessResponse;
      setTree(typed.tree);
      treeRef.current = typed.tree;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to check bridge readiness");
    } finally {
      setIsBusy(false);
      setBusyAction(null);
    }
  }, []);

  const handleBridgeBeat = useCallback(async () => {
    setErrorMsg(null);
    setIsBusy(true);
    setBusyAction("bridge");
    try {
      const res = await fetch("/api/rehearsal/bridge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packet: packetRef.current,
          tree: treeRef.current,
          settings: settingsRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Bridge beat failed (${res.status})`);
      const typed = data as BridgeBeatResponse;
      setTree(typed.tree);
      treeRef.current = typed.tree;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to run bridge beat");
    } finally {
      setIsBusy(false);
      setBusyAction(null);
    }
  }, []);

  const handleCompileScript = useCallback(
    async (includeAnchors: boolean) => {
      setErrorMsg(null);
      setIsCompiling(true);
      try {
        const res = await fetch("/api/playwright/compile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            packet,
            tree,
            includeAnchors,
            settings: settingsRef.current,
          }),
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
    setContinuityStatus(null);
    setErrorMsg(null);
  };

  const handleResetScene = () => {
    autoStopRef.current = true;
    setIsAutoRunning(false);
    setTree(createInitialTakeTree(packet));
    setScriptOutput(null);
    setLastPulse(null);
    setSavedStats({ director: 0, world: 0 });
    setContinuityStatus(null);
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
    { key: "settings", label: "Settings" },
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
            busyAction={busyAction}
            isAutoRunning={isAutoRunning}
            lastPulse={lastPulse}
            savedStats={savedStats}
            maxRewinds={settings.limits.maxRewinds}
            onSelectPreset={handleSelectPreset}
            onStepBeat={handleStepBeat}
            onPulseOnly={handlePulseOnly}
            onResetScene={handleResetScene}
            onQueueWhisper={handleQueueWhisper}
            onInjectWorldCue={handleInjectWorldCue}
            onUpdateProp={handleUpdateProp}
            onRewindTo={handleRewindTo}
            onRefineBeat={handleRefineBeat}
            onEvaluateScene={handleEvaluateScene}
            onCheckContinuity={handleCheckContinuity}
            continuityStatus={continuityStatus}
            onDismissContinuityStatus={() => setContinuityStatus(null)}
            onDismissContinuityWarning={handleDismissContinuityWarning}
            onAcceptSuggestion={handleAcceptSuggestion}
            onRejectSuggestion={handleRejectSuggestion}
            onDeleteSuggestion={handleDeleteSuggestion}
            onStartSectionRetake={handleStartSectionRetake}
            onCancelSectionRetake={handleCancelSectionRetake}
            onCheckBridgeReadiness={handleCheckBridgeReadiness}
            onBridgeBeat={handleBridgeBeat}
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
            defaultIncludeAnchors={settings.playwright.defaultIncludeAnchors}
            defaultBodyOnly={settings.playwright.defaultBodyOnly}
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

        {activeTab === "settings" && (
          <SettingsView
            settings={settings}
            actors={packet.actors}
            onChange={(next) => setSettings(clampEngineSettings(next))}
            onReset={() => setSettings(structuredClone(DEFAULT_ENGINE_SETTINGS))}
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

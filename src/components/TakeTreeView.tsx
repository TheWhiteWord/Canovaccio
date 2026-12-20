import { useMemo, useState } from "react";
import { AlertTriangle, Check, GitBranch, RotateCcw } from "lucide-react";
import {
  formatBeatNumber,
  getAllBranches,
  getAllNodeDisplayNumberMap,
  getBeatDisplayNumberMap,
  getEffectiveDialogue,
  humanizeBeatRefs,
} from "../shared/engineHelpers.js";
import type { BeatNode, TakeTreeState } from "../shared/types.js";

interface TakeTreeViewProps {
  tree: TakeTreeState;
  onSelectHead: (beatId: string, branchName: string) => void;
  onForkFrom: (beatId: string, actorId: string | null, note: string) => void;
  actors: Array<{ id: string; name: string }>;
}

type BeatLineageKind = "shared" | "refined" | "retake" | "bridge" | "tail" | "normal";

function classifyBeat(
  beat: BeatNode,
  ownerCount: number,
  isBaseBranch: boolean
): BeatLineageKind {
  if (beat.bridge_note) return "bridge";
  if ((beat.revision_history?.length ?? 0) > 0 || beat.refined_from_beat_id) return "refined";
  if (beat.is_retake_beat) return "retake";
  if (beat.is_locked_tail_copy) return "tail";
  if (ownerCount > 1) return "shared";
  if (!isBaseBranch) return "retake";
  return "normal";
}

function getKindMeta(kind: BeatLineageKind): {
  label: string;
  tileClass: string;
  barColor: string;
  textColor: string;
} {
  switch (kind) {
    case "refined":
      return {
        label: "Refined",
        tileClass: "bg-[#7BE0AD]/[0.09] border-[#7BE0AD]/55 border-solid",
        barColor: "#7BE0AD",
        textColor: "text-[#7BE0AD]",
      };
    case "retake":
      return {
        label: "Retaken",
        tileClass: "bg-[#F59F00]/[0.09] border-[#F59F00]/55 border-solid",
        barColor: "#F59F00",
        textColor: "text-[#F59F00]",
      };
    case "bridge":
      return {
        label: "Bridge",
        tileClass: "bg-[#63B3ED]/[0.11] border-[#63B3ED]/60 border-solid",
        barColor: "#63B3ED",
        textColor: "text-[#63B3ED]",
      };
    case "tail":
      return {
        label: "Locked tail",
        tileClass: "bg-[#A2B5CD]/[0.07] border-[#A2B5CD]/45 border-dashed",
        barColor: "#A2B5CD",
        textColor: "text-[#A2B5CD]",
      };
    case "shared":
      return {
        label: "Shared",
        tileClass: "bg-[#111315] border-white/15 border-solid",
        barColor: "rgba(255,255,255,0.22)",
        textColor: "text-[#8A929A]",
      };
    default:
      return {
        label: "Original",
        tileClass: "bg-[#16191C] border-white/20 border-solid",
        barColor: "rgba(255,255,255,0.35)",
        textColor: "text-[#C1C7CD]",
      };
  }
}

function shortSpeaker(name: string): string {
  if (name === "WORLD") return "WLD";
  return name.slice(0, 3).toUpperCase();
}

export function TakeTreeView({
  tree,
  onSelectHead,
  onForkFrom,
  actors,
}: TakeTreeViewProps) {
  const branches = useMemo(() => {
    const raw = getAllBranches(tree);
    // Natural numeric sort on take_N so take_2 precedes take_10
    return [...raw].sort((a, b) => {
      const na = parseInt(a.branch_name.replace(/\D+/g, ""), 10);
      const nb = parseInt(b.branch_name.replace(/\D+/g, ""), 10);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return a.branch_name.localeCompare(b.branch_name);
    });
  }, [tree]);

  const allNumMap = useMemo(() => getAllNodeDisplayNumberMap(tree), [tree]);

  // Count how many branches contain each beat_id to visually identify shared prefixes
  const nodeBranchCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of branches) {
      for (const n of b.beats) {
        map.set(n.beat_id, (map.get(n.beat_id) ?? 0) + 1);
      }
    }
    return map;
  }, [branches]);

  const maxBeats = useMemo(
    () => Math.max(0, ...branches.map((b) => b.beats.filter((n) => n.impulse_type !== "START").length)),
    [branches]
  );

  const [compareA, setCompareA] = useState<string>("");
  const [compareB, setCompareB] = useState<string>("");
  const [changesOnly, setChangesOnly] = useState<boolean>(false);
  const [selectedRef, setSelectedRef] = useState<{ branchLeafId: string; beatId: string } | null>(
    null
  );

  const selectedA = branches.find((b) => b.leaf_id === compareA) ?? branches[0];
  const selectedB =
    branches.find((b) => b.leaf_id === compareB) ??
    branches.find((b) => b.leaf_id !== selectedA?.leaf_id);

  // Selected beat lookup (defaults to current active head beat)
  const focused = useMemo(() => {
    if (selectedRef) {
      const br = branches.find((b) => b.leaf_id === selectedRef.branchLeafId);
      const beat = br?.beats.find((n) => n.beat_id === selectedRef.beatId);
      if (br && beat) return { branch: br, beat };
    }
    const activeBr =
      branches.find((b) => b.leaf_id === tree.head_id) ??
      branches.find((b) => b.beats.some((n) => n.beat_id === tree.head_id)) ??
      branches[0];
    const beat =
      activeBr?.beats.find((n) => n.beat_id === tree.head_id) ??
      activeBr?.beats[activeBr.beats.length - 1];
    return activeBr && beat ? { branch: activeBr, beat } : null;
  }, [selectedRef, branches, tree.head_id]);

  const activeBranch = useMemo(
    () =>
      branches.find((b) => b.leaf_id === tree.head_id) ??
      branches.find((b) => b.beats.some((n) => n.beat_id === tree.head_id)) ??
      branches[0],
    [branches, tree.head_id]
  );
  const activeNumMap = useMemo(
    () => (activeBranch ? getBeatDisplayNumberMap(activeBranch.beats) : {}),
    [activeBranch]
  );
  const headDisplayNum = activeNumMap[tree.head_id];
  const headLabel =
    headDisplayNum === undefined
      ? "Opening"
      : headDisplayNum === 0
        ? "Opening"
        : `Beat ${headDisplayNum}`;

  // Aligned comparison rows for Take A vs Take B
  const diffRows = useMemo(() => {
    if (!selectedA || !selectedB) return [];
    const nonStartA = selectedA.beats.filter((n) => n.impulse_type !== "START");
    const nonStartB = selectedB.beats.filter((n) => n.impulse_type !== "START");
    const count = Math.max(nonStartA.length, nonStartB.length);
    const rows: Array<{
      num: number;
      a: BeatNode | null;
      b: BeatNode | null;
      effA: string | null;
      effB: string | null;
      same: boolean;
      kindA: BeatLineageKind;
      kindB: BeatLineageKind;
    }> = [];
    const baseName = branches[0]?.branch_name;
    for (let i = 0; i < count; i++) {
      const a = nonStartA[i] ?? null;
      const b = nonStartB[i] ?? null;
      const effA = a ? getEffectiveDialogue(nonStartA, i) : null;
      const effB = b ? getEffectiveDialogue(nonStartB, i) : null;
      const same = Boolean(a && b && a.beat_id === b.beat_id);
      rows.push({
        num: i + 1,
        a,
        b,
        effA,
        effB,
        same,
        kindA: a
          ? classifyBeat(a, nodeBranchCount.get(a.beat_id) ?? 1, selectedA.branch_name === baseName)
          : "normal",
        kindB: b
          ? classifyBeat(b, nodeBranchCount.get(b.beat_id) ?? 1, selectedB.branch_name === baseName)
          : "normal",
      });
    }
    return changesOnly ? rows.filter((r) => !r.same) : rows;
  }, [selectedA, selectedB, branches, nodeBranchCount, changesOnly]);

  const focusedNumMap = useMemo(
    () => (focused ? getBeatDisplayNumberMap(focused.branch.beats) : {}),
    [focused]
  );
  const focusedDisplayNum = focused ? focusedNumMap[focused.beat.beat_id] ?? 0 : 0;
  const focusedKind = focused
    ? classifyBeat(
        focused.beat,
        nodeBranchCount.get(focused.beat.beat_id) ?? 1,
        focused.branch.branch_name === branches[0]?.branch_name
      )
    : "normal";
  const focusedMeta = getKindMeta(focusedKind);

  const legendItems: Array<{ color: string; label: string; dashed?: boolean }> = [
    { color: "rgba(255,255,255,0.28)", label: "Shared" },
    { color: "#7BE0AD", label: "Refined" },
    { color: "#F59F00", label: "Retaken" },
    { color: "#63B3ED", label: "Bridge" },
    { color: "#A2B5CD", label: "Locked tail", dashed: true },
    { color: "#E03131", label: "Active head" },
  ];

  return (
    <div className="space-y-3">
      {/* Compact Header + Inline Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#141618] border border-white/12 px-4 py-2.5 rounded-[2px]">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-white flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-[#E03131]" />
            Take Tree
          </h1>
          <span className="font-mono text-[11px] text-[#8A929A] tabular-nums">
            {branches.length} {branches.length === 1 ? "take" : "takes"} · Active:{" "}
            <span className="text-white">{tree.current_branch_name}</span> ({headLabel})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono text-[10.5px] text-[#8A929A]">
          {legendItems.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                className="inline-block w-2.5 h-2.5 rounded-[1px]"
                style={{
                  backgroundColor: item.dashed ? "transparent" : item.color,
                  border: item.dashed ? `1px dashed ${item.color}` : "none",
                }}
              />
              {item.label}
            </span>
          ))}
        </div>
      </div>

      {/* Compact Horizontal Take Matrix — all takes & beat lineage visible at a glance */}
      <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
        <div className="overflow-x-auto">
          <div className="min-w-[680px]">
            {/* Beat Ruler Header */}
            <div className="flex items-center border-b border-white/12 bg-[#1B1E21] text-[10px] font-mono text-[#8A929A]">
              <div className="w-[210px] shrink-0 px-3.5 py-2 border-r border-white/10 font-bold uppercase tracking-[0.06em] text-white">
                Take / Summary
              </div>
              <div className="flex items-center gap-1.5 px-3 py-2">
                {Array.from({ length: maxBeats }, (_, idx) => (
                  <div
                    key={idx + 1}
                    className="w-[46px] shrink-0 text-center tabular-nums"
                  >
                    #{idx + 1}
                  </div>
                ))}
                {maxBeats === 0 && (
                  <span className="text-[#8A929A]">No beats recorded yet</span>
                )}
              </div>
            </div>

            {/* Take Rows */}
            <div className="divide-y divide-white/8">
              {branches.map((br, rowIdx) => {
                const isActiveTake = br.leaf_id === tree.head_id;
                const nonRoot = br.beats.filter((n) => n.impulse_type !== "START");
                const isBase = rowIdx === 0;
                const warnCount = nonRoot.reduce(
                  (sum, n) => sum + (n.continuity_warnings?.length ?? 0),
                  0
                );
                const refinedCount = nonRoot.filter(
                  (n) => (n.revision_history?.length ?? 0) > 0 || n.refined_from_beat_id
                ).length;
                const retakeCount = nonRoot.filter((n) => n.is_retake_beat).length;

                return (
                  <div
                    key={br.leaf_id}
                    className={`flex items-center transition-colors ${
                      isActiveTake ? "bg-[#E03131]/[0.05]" : "hover:bg-white/[0.02]"
                    }`}
                  >
                    {/* Left Sticky Rail */}
                    <div className="w-[210px] shrink-0 px-3.5 py-2 border-r border-white/10 flex flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-white truncate">
                          {br.branch_name}
                        </span>
                        <div className="flex items-center gap-2 shrink-0 font-mono text-[10px]">
                          {isActiveTake ? (
                            <span className="text-[#E03131] font-semibold">Active</span>
                          ) : (
                            <button
                              onClick={() => onSelectHead(br.leaf_id, br.branch_name)}
                              className="text-[#8A929A] hover:text-white underline underline-offset-2"
                            >
                              Use
                            </button>
                          )}
                          {br.beats.length > 1 && (
                            <button
                              onClick={() =>
                                onForkFrom(
                                  br.beats[Math.max(0, br.beats.length - 2)].beat_id,
                                  actors[0]?.id ?? null,
                                  "Hold the line longer — don't concede early."
                                )
                              }
                              title="Fork near end"
                              className="text-[#8A929A] hover:text-white"
                            >
                              <RotateCcw className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="font-mono text-[10px] text-[#8A929A] tabular-nums truncate">
                        {nonRoot.length} beats · avg {br.avg_tension.toFixed(1)} · peak{" "}
                        {br.max_tension.toFixed(1)}
                        {br.has_cut ? " · Cut" : ""}
                      </div>
                      {(refinedCount > 0 || retakeCount > 0 || warnCount > 0) && (
                        <div className="font-mono text-[9.5px] flex flex-wrap items-center gap-x-2">
                          {refinedCount > 0 && (
                            <span className="text-[#7BE0AD]">{refinedCount} refined</span>
                          )}
                          {retakeCount > 0 && (
                            <span className="text-[#F59F00]">{retakeCount} retaken</span>
                          )}
                          {warnCount > 0 && (
                            <span className="text-[#F59F00]">{warnCount} warn</span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right Beat Tile Track */}
                    <div className="flex items-center gap-1.5 px-3 py-2">
                      {nonRoot.map((node, i) => {
                        const displayNum = i + 1;
                        const isHead = node.beat_id === tree.head_id;
                        const isSelected = focused?.beat.beat_id === node.beat_id;
                        const kind = classifyBeat(
                          node,
                          nodeBranchCount.get(node.beat_id) ?? 1,
                          isBase
                        );
                        const meta = getKindMeta(kind);
                        const hasWarn = (node.continuity_warnings?.length ?? 0) > 0;
                        const shiftedFrom =
                          node.original_beat_number && node.original_beat_number !== displayNum
                            ? node.original_beat_number
                            : null;
                        const tooltip = [
                          `Beat ${displayNum}${shiftedFrom ? ` (was #${shiftedFrom})` : ""} · ${node.speaker_name}`,
                          meta.label,
                          node.dialogue ? `"${node.dialogue}"` : node.resolved_action ?? node.ambient_event ?? "",
                        ]
                          .filter(Boolean)
                          .join(" — ");

                        return (
                          <button
                            key={node.beat_id}
                            type="button"
                            title={tooltip}
                            onClick={() =>
                              setSelectedRef({ branchLeafId: br.leaf_id, beatId: node.beat_id })
                            }
                            className={`relative w-[46px] h-[42px] shrink-0 rounded-[2px] border flex flex-col items-center justify-center transition-all ${
                              isHead
                                ? "bg-[#E03131] border-[#E03131] text-white"
                                : isSelected
                                  ? `${meta.tileClass} ring-1 ring-white`
                                  : `${meta.tileClass} hover:border-white/55`
                            }`}
                          >
                            {!isHead && (
                              <span
                                className="absolute top-0 left-0 right-0 h-[2px]"
                                style={{ backgroundColor: meta.barColor }}
                              />
                            )}
                            <span className="font-mono text-[10.5px] font-bold leading-none tabular-nums flex items-center gap-0.5">
                              {displayNum}
                              {hasWarn && (
                                <AlertTriangle className="w-2.5 h-2.5 text-[#F59F00] shrink-0" />
                              )}
                            </span>
                            <span
                              className={`font-mono text-[9px] leading-none mt-1 ${
                                isHead ? "text-white/90" : "text-[#8A929A]"
                              }`}
                            >
                              {shiftedFrom ? `←${shiftedFrom}` : shortSpeaker(node.speaker_name)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Compact Lower 2-Column Workspace: Inspector + Aligned Diff */}
      <div className="grid grid-cols-1 xl:grid-cols-[360px_minmax(0,1fr)] gap-3 items-start">
        {/* Selected Beat Inspector */}
        <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 bg-[#1B1E21] border-b border-white/12">
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.06em] text-white">
              Beat inspector
            </h2>
            {focused && (
              <span className={`font-mono text-[10.5px] font-semibold ${focusedMeta.textColor}`}>
                {focusedMeta.label}
              </span>
            )}
          </div>

          {focused ? (
            <div className="p-4 space-y-3 text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <span className="font-mono text-sm font-bold text-white tabular-nums">
                    {focusedDisplayNum === 0 ? "Opening" : `Beat ${focusedDisplayNum}`}
                  </span>
                  <span className="mx-1.5 text-white/25">·</span>
                  <span className="font-display font-semibold text-white">
                    {focused.beat.speaker_name}
                  </span>
                </div>
                <span className="font-mono text-[10.5px] text-[#8A929A]">
                  {focused.branch.branch_name}
                </span>
              </div>

              {focused.beat.original_beat_number &&
                focused.beat.original_beat_number !== focusedDisplayNum && (
                  <div className="font-mono text-[10.5px] text-[#A2B5CD]">
                    Shifted from Beat {focused.beat.original_beat_number} → Beat{" "}
                    {focusedDisplayNum}
                  </div>
                )}

              {focused.beat.resolved_action && (
                <p className="text-[#C1C7CD] leading-relaxed">
                  <span className="font-mono text-[10px] text-[#8A929A] mr-1.5">Action:</span>
                  {focused.beat.resolved_action}
                </p>
              )}

              {focused.beat.dialogue ? (
                <p className="font-display text-base leading-snug text-white">
                  &ldquo;{focused.beat.dialogue}&rdquo;
                </p>
              ) : focused.beat.ambient_event ? (
                <p className="text-[#A2B5CD] leading-relaxed">{focused.beat.ambient_event}</p>
              ) : (
                <p className="font-mono text-[11px] text-[#8A929A]">[Silent beat]</p>
              )}

              {focused.beat.private_subtext && (
                <p className="font-mono text-[11px] italic text-[#8A929A] pt-2 border-t border-white/8">
                  Subtext: {focused.beat.private_subtext}
                </p>
              )}

              {focused.beat.bridge_note && (
                <div className="pt-2 border-t border-white/8 space-y-0.5 text-[11px]">
                  <div className="font-mono text-[#63B3ED] font-semibold">Bridge directive</div>
                  <p className="text-[#C1C7CD]">
                    {humanizeBeatRefs(focused.beat.bridge_note.instruction, focusedNumMap)}
                  </p>
                  <p className="text-[#8A929A]">
                    {humanizeBeatRefs(focused.beat.bridge_note.rationale, focusedNumMap)}
                  </p>
                  {focused.beat.bridge_note.refined_after_overlap && (
                    <p className="font-mono text-[10px] text-[#7BE0AD]">
                      {focused.beat.bridge_note.overlap_conflict_type === "missing_anchor"
                        ? "Auto-refined once to restore missing anchor"
                        : "Auto-refined once to avoid overlap"}
                      {focused.beat.bridge_note.target_tail_beat_id
                        ? ` with ${formatBeatNumber(focused.beat.bridge_note.target_tail_beat_id, allNumMap)}`
                        : ""}
                    </p>
                  )}
                </div>
              )}

              {(focused.beat.revision_history?.length ?? 0) > 0 && (
                <div className="pt-2 border-t border-white/8 text-[11px] space-y-1">
                  <div className="font-mono text-[#7BE0AD] font-semibold">
                    Revision history ({focused.beat.revision_history?.length})
                  </div>
                  {focused.beat.revision_history?.slice(-2).map((rev, ri) => (
                    <p key={ri} className="text-[#8A929A]">
                      &ldquo;{rev.instruction}&rdquo;
                    </p>
                  ))}
                </div>
              )}

              {(focused.beat.continuity_warnings?.length ?? 0) > 0 && (
                <div className="p-2.5 bg-[#F59F00]/[0.08] border border-[#F59F00]/40 rounded-[2px] space-y-1">
                  <div className="font-mono text-[10px] font-bold text-[#F59F00] flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Continuity warning
                  </div>
                  {focused.beat.continuity_warnings?.map((w, wi) => (
                    <p key={wi} className="text-[11px] text-[#E6E8EA]">
                      {humanizeBeatRefs(w.detail, focusedNumMap)}
                    </p>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                {focused.beat.beat_id === tree.head_id ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#7BE0AD]">
                    <Check className="w-3.5 h-3.5" /> Active head
                  </span>
                ) : (
                  <button
                    onClick={() => onSelectHead(focused.beat.beat_id, focused.branch.branch_name)}
                    className="px-3 py-1.5 font-mono text-[11px] font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] whitespace-nowrap"
                  >
                    Set active head
                  </button>
                )}
                {focused.beat.impulse_type !== "START" && (
                  <button
                    onClick={() =>
                      onForkFrom(
                        focused.beat.beat_id,
                        focused.beat.speaker_id !== "WORLD"
                          ? focused.beat.speaker_id
                          : actors[0]?.id ?? null,
                        "Try a sharper angle here."
                      )
                    }
                    className="px-3 py-1.5 font-mono text-[11px] text-[#E6E8EA] bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 whitespace-nowrap"
                  >
                    Fork from here
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="p-6 text-xs text-[#8A929A] font-mono text-center">
              Click any beat tile above to inspect it.
            </div>
          )}
        </div>

        {/* Compact Beat-by-Beat Take Comparison */}
        <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[#1B1E21] border-b border-white/12">
            <h2 className="font-mono text-[11px] font-bold uppercase tracking-[0.06em] text-white">
              Compare takes
            </h2>
            {branches.length > 1 && selectedA && selectedB && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <select
                  value={selectedA.leaf_id}
                  onChange={(e) => setCompareA(e.target.value)}
                  className="px-2 py-1 border border-white/15 rounded-[2px] bg-[#090A0B] text-[#E6E8EA]"
                >
                  {branches.map((b) => (
                    <option key={b.leaf_id} value={b.leaf_id}>
                      {b.branch_name} ({b.length - 1} beats)
                    </option>
                  ))}
                </select>
                <span className="text-[#8A929A]">vs</span>
                <select
                  value={selectedB.leaf_id}
                  onChange={(e) => setCompareB(e.target.value)}
                  className="px-2 py-1 border border-white/15 rounded-[2px] bg-[#090A0B] text-[#E6E8EA]"
                >
                  {branches.map((b) => (
                    <option key={b.leaf_id} value={b.leaf_id}>
                      {b.branch_name} ({b.length - 1} beats)
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 ml-1 text-[#A2B5CD] cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={changesOnly}
                    onChange={(e) => setChangesOnly(e.target.checked)}
                    className="accent-[#E03131]"
                  />
                  Changes only
                </label>
              </div>
            )}
          </div>

          {branches.length < 2 || !selectedA || !selectedB ? (
            <div className="p-6 text-center text-xs text-[#8A929A] font-mono">
              Refine a beat, rewind, or retake a section to compare two takes beat by beat.
            </div>
          ) : (
            <div className="max-h-[420px] overflow-y-auto divide-y divide-white/8">
              {diffRows.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#8A929A] font-mono">
                  Selected takes are identical.
                </div>
              ) : (
                diffRows.map((row) => (
                  <div
                    key={`diff-${row.num}-${row.a?.beat_id ?? "none"}-${row.b?.beat_id ?? "none"}`}
                    className={`grid grid-cols-[44px_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-4 py-2 text-xs ${
                      row.same ? "opacity-60" : "bg-white/[0.015]"
                    }`}
                  >
                    <div className="font-mono text-[11px] font-bold text-[#8A929A] tabular-nums pt-0.5">
                      #{row.num}
                    </div>
                    {[
                      { node: row.a, eff: row.effA, kind: row.kindA, col: 0 },
                      { node: row.b, eff: row.effB, kind: row.kindB, col: 1 },
                    ].map(({ node, eff, kind, col }) => {
                      if (!node) {
                        return (
                          <div
                            key={`cell-${row.num}-${col}`}
                            className="font-mono text-[11px] text-white/25 italic"
                          >
                            —
                          </div>
                        );
                      }
                      const meta = getKindMeta(kind);
                      const shifted =
                        node.original_beat_number && node.original_beat_number !== row.num
                          ? node.original_beat_number
                          : null;
                      return (
                        <div key={`cell-${row.num}-${col}-${node.beat_id}`} className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[10.5px]">
                            <span className="font-semibold text-white">{node.speaker_name}</span>
                            {!row.same && (
                              <span className={meta.textColor}>{meta.label}</span>
                            )}
                            {shifted && (
                              <span className="text-[#A2B5CD]">(was #{shifted})</span>
                            )}
                          </div>
                          {eff ? (
                            <p className="text-[#E6E8EA] leading-snug truncate" title={eff}>
                              &ldquo;{eff}&rdquo;
                            </p>
                          ) : (
                            <p className="text-[#8A929A] italic truncate">
                              {node.resolved_action ?? node.ambient_event ?? "[silent]"}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

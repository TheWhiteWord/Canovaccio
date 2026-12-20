import { useMemo, useState } from "react";
import { GitBranch, RotateCcw } from "lucide-react";
import {
  getAllBranches,
  getEffectiveDialogue,
} from "../shared/engineHelpers.js";
import type { BeatNode, TakeTreeState } from "../shared/types.js";

interface TakeTreeViewProps {
  tree: TakeTreeState;
  onSelectHead: (beatId: string, branchName: string) => void;
  onForkFrom: (beatId: string, actorId: string | null, note: string) => void;
  actors: Array<{ id: string; name: string }>;
}

interface PositionedNode {
  node: BeatNode;
  x: number;
  y: number;
  lane: number;
}

export function TakeTreeView({
  tree,
  onSelectHead,
  onForkFrom,
  actors,
}: TakeTreeViewProps) {
  const branches = useMemo(() => getAllBranches(tree), [tree]);
  const [compareA, setCompareA] = useState<string>("");
  const [compareB, setCompareB] = useState<string>("");

  const activeBranchNames = branches.map((b) => b.branch_name);
  const selectedA =
    branches.find((b) => b.leaf_id === compareA) ?? branches[0];
  const selectedB =
    branches.find((b) => b.leaf_id === compareB) ??
    (branches.length > 1 ? branches[1] : undefined);

  const activeIds = useMemo(() => {
    const active = branches.find((b) =>
      b.beats.some((n) => n.beat_id === tree.head_id)
    );
    return new Set((active?.beats ?? []).map((n) => n.beat_id));
  }, [branches, tree.head_id]);

  const { positioned, edges, width, height } = useMemo(() => {
    const branchLaneMap = new Map<string, number>();
    let nextLane = 0;
    const allNodes = Object.values(tree.nodes).sort((a, b) =>
      a.beat_id.localeCompare(b.beat_id)
    );

    for (const n of allNodes) {
      if (!branchLaneMap.has(n.branch_name)) {
        branchLaneMap.set(n.branch_name, nextLane++);
      }
    }

    const depthMap = new Map<string, number>();
    const getDepth = (id: string): number => {
      if (depthMap.has(id)) return depthMap.get(id)!;
      const node = tree.nodes[id];
      if (!node || !node.parent_id || !tree.nodes[node.parent_id]) {
        depthMap.set(id, 0);
        return 0;
      }
      const d = getDepth(node.parent_id) + 1;
      depthMap.set(id, d);
      return d;
    };

    const colW = 136;
    const rowH = 88;
    const padX = 76;
    const padY = 58;

    const posMap = new Map<string, PositionedNode>();
    let maxDepth = 0;
    for (const n of allNodes) {
      const depth = getDepth(n.beat_id);
      if (depth > maxDepth) maxDepth = depth;
      const lane = branchLaneMap.get(n.branch_name) ?? 0;
      posMap.set(n.beat_id, {
        node: n,
        x: padX + depth * colW,
        y: padY + lane * rowH,
        lane,
      });
    }

    const edgeList: Array<{ from: PositionedNode; to: PositionedNode; active: boolean }> = [];
    for (const n of allNodes) {
      if (n.parent_id && posMap.has(n.parent_id) && posMap.has(n.beat_id)) {
        const from = posMap.get(n.parent_id)!;
        const to = posMap.get(n.beat_id)!;
        edgeList.push({
          from,
          to,
          active: activeIds.has(from.node.beat_id) && activeIds.has(to.node.beat_id),
        });
      }
    }

    return {
      positioned: Array.from(posMap.values()),
      edges: edgeList,
      width: Math.max(760, padX * 2 + maxDepth * colW + 80),
      height: Math.max(220, padY * 2 + Math.max(1, nextLane - 1) * rowH + 40),
    };
  }, [tree, activeIds]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#141618] border border-white/12 px-5 py-3.5 rounded-[2px]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-white">
            Take Tree
          </h1>
          <p className="text-xs text-[#8A929A] mt-0.5">
            Every rewind forks a new branch without overwriting earlier takes. Click any beat node to switch the active head.
          </p>
        </div>
        <div className="text-[11px] text-[#8A929A] font-mono tabular-nums">
          {Object.keys(tree.nodes).length} nodes · {branches.length}{" "}
          {branches.length === 1 ? "branch" : "branches"} · head {tree.head_id}
        </div>
      </div>

      {/* DAG Canvas */}
      <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 bg-[#1B1E21] border-b border-white/12 text-xs">
          <span className="font-mono font-bold uppercase tracking-[0.08em] text-white flex items-center gap-2">
            <GitBranch className="w-3.5 h-3.5 text-[#E03131]" />
            Branch graph
          </span>
          <span className="font-mono text-[11px] text-[#8A929A]">
            Active: <span className="text-[#E03131] font-semibold">{tree.current_branch_name}</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            {activeBranchNames.join(", ")}
          </span>
        </div>
        <div className="overflow-x-auto p-3 bg-[#090A0B]">
          <svg width={width} height={height} className="block">
            {edges.map(({ from, to, active }, idx) => {
              const midX = (from.x + to.x) / 2;
              const d =
                from.y === to.y
                  ? `M ${from.x} ${from.y} L ${to.x} ${to.y}`
                  : `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
              return (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke={active ? "#E03131" : "rgba(255,255,255,0.22)"}
                  strokeWidth={active ? 2.25 : 1.5}
                />
              );
            })}
            {positioned.map(({ node, x, y }) => {
              const isHead = node.beat_id === tree.head_id;
              const isActive = activeIds.has(node.beat_id);
              const tension = node.pulse?.tension.score;
              return (
                <g
                  key={node.beat_id}
                  transform={`translate(${x}, ${y})`}
                  className="cursor-pointer"
                  onClick={() => onSelectHead(node.beat_id, node.branch_name)}
                >
                  <rect
                    x={-54}
                    y={-22}
                    width={108}
                    height={44}
                    rx={2}
                    fill={isHead ? "#E03131" : isActive ? "#141618" : "#0C0D0E"}
                    stroke={isHead ? "#E03131" : isActive ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.16)"}
                    strokeWidth={isHead ? 2 : 1}
                  />
                  <text
                    x={0}
                    y={-4}
                    textAnchor="middle"
                    className="font-mono text-[10px] font-semibold"
                    fill={isHead ? "#FFFFFF" : "#E6E8EA"}
                  >
                    {node.beat_id} · {node.speaker_name.slice(0, 7)}
                  </text>
                  <text
                    x={0}
                    y={11}
                    textAnchor="middle"
                    className="font-mono text-[9.5px]"
                    fill={isHead ? "#FFE3E3" : "#8A929A"}
                  >
                    {node.impulse_type === "START"
                      ? "root"
                      : `${node.impulse_type.toLowerCase().replace("_", " ")}${
                          tension !== undefined ? ` · ${tension.toFixed(1)}` : ""
                        }`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Branch Summary Table */}
      <div className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
        <div className="px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
          <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
            Recorded takes
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="border-b border-white/10 font-mono text-[10px] uppercase tracking-[0.06em] text-[#8A929A]">
                <th className="py-2.5 px-5 font-medium">Take</th>
                <th className="py-2.5 px-4 font-medium">Head beat</th>
                <th className="py-2.5 px-4 font-medium">Beats</th>
                <th className="py-2.5 px-4 font-medium">Avg tension</th>
                <th className="py-2.5 px-4 font-medium">Peak tension</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-5 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {branches.map((b) => {
                const isCurrent = b.leaf_id === tree.head_id;
                return (
                  <tr key={b.leaf_id} className="hover:bg-white/[0.03]">
                    <td className="py-3 px-5 font-mono text-xs font-semibold text-white">
                      {b.branch_name}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#8A929A]">
                      {b.leaf_id}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-[#E6E8EA]">
                      {b.length - 1}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-[#E6E8EA]">
                      {b.avg_tension.toFixed(2)} / 3.00
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums text-[#7BE0AD]">
                      {b.max_tension.toFixed(2)}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-[#8A929A]">
                      {b.has_cut ? "Cut reached" : isCurrent ? "Active head" : "Archived"}
                    </td>
                    <td className="py-3 px-5 text-right space-x-3">
                      {!isCurrent && (
                        <button
                          onClick={() => onSelectHead(b.leaf_id, b.branch_name)}
                          className="font-mono text-xs text-white underline underline-offset-4 hover:text-[#E03131]"
                        >
                          Switch head
                        </button>
                      )}
                      {b.beats.length > 1 && (
                        <button
                          onClick={() =>
                            onForkFrom(
                              b.beats[Math.max(0, b.beats.length - 2)].beat_id,
                              actors[0]?.id ?? null,
                              "Hold the line longer — don't concede early."
                            )
                          }
                          className="inline-flex items-center gap-1 font-mono text-xs text-[#8A929A] hover:text-white"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Fork near end
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Side-by-side comparison */}
      {branches.length > 1 && selectedA && selectedB && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="font-display text-xl font-bold text-white">
              Compare takes side by side
            </h2>
            <div className="flex items-center gap-3 font-mono text-xs">
              <select
                value={selectedA.leaf_id}
                onChange={(e) => setCompareA(e.target.value)}
                className="px-3 py-1.5 border border-white/15 rounded-[2px] bg-[#090A0B] text-[#E6E8EA]"
              >
                {branches.map((b) => (
                  <option key={b.leaf_id} value={b.leaf_id}>
                    {b.branch_name} ({b.leaf_id})
                  </option>
                ))}
              </select>
              <span className="text-[#8A929A]">vs</span>
              <select
                value={selectedB.leaf_id}
                onChange={(e) => setCompareB(e.target.value)}
                className="px-3 py-1.5 border border-white/15 rounded-[2px] bg-[#090A0B] text-[#E6E8EA]"
              >
                {branches.map((b) => (
                  <option key={b.leaf_id} value={b.leaf_id}>
                    {b.branch_name} ({b.leaf_id})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[selectedA, selectedB].map((branch) => (
              <div
                key={branch.leaf_id}
                className="bg-[#141618] border border-white/12 rounded-[2px] p-4 space-y-3"
              >
                <div className="flex items-center justify-between pb-2.5 border-b border-white/10">
                  <span className="font-mono text-sm font-bold text-white">
                    {branch.branch_name}
                  </span>
                  <span className="font-mono text-[11px] text-[#8A929A] tabular-nums">
                    avg {branch.avg_tension.toFixed(2)} · peak {branch.max_tension.toFixed(2)}
                  </span>
                </div>
                <div className="space-y-3">
                  {branch.beats
                    .filter((n) => n.impulse_type !== "START")
                    .map((n, idx, arr) => {
                      const eff = getEffectiveDialogue(arr, idx);
                      return (
                        <div key={n.beat_id} className="text-xs space-y-0.5">
                          <div className="text-[#8A929A] font-mono text-[11px]">
                            {n.beat_id} · {n.speaker_name}
                            {n.tactic ? ` · ${n.tactic}` : ""}
                          </div>
                          {n.resolved_action && (
                            <p className="text-[#A2B5CD] italic">{n.resolved_action}</p>
                          )}
                          {eff && (
                            <p className="text-white font-medium">&ldquo;{eff}&rdquo;</p>
                          )}
                          {n.ambient_event && !n.resolved_action && (
                            <p className="text-[#8A929A]">{n.ambient_event}</p>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

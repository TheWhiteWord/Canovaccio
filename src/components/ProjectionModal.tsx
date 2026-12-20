import { useEffect, useMemo, useState } from "react";
import { X, EyeOff } from "lucide-react";
import {
  buildActorMessages,
  formatBeatNumber,
  getBeatDisplayNumberMap,
  getBranch,
} from "../shared/engineHelpers.js";
import type { BeatNode, CanovaccioPacket, TakeTreeState } from "../shared/types.js";

interface ProjectionModalProps {
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  beat: BeatNode;
  onClose: () => void;
}

export function ProjectionModal({ packet, tree, beat, onClose }: ProjectionModalProps) {
  const defaultActor =
    beat.speaker_id !== "WORLD" && packet.actors.some((a) => a.id === beat.speaker_id)
      ? beat.speaker_id
      : packet.actors[0]?.id ?? "";

  const [selectedActorId, setSelectedActorId] = useState(defaultActor);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const branchUpToBeat = useMemo(() => {
    const full = getBranch(tree, beat.parent_id ?? beat.beat_id);
    return beat.parent_id ? full : [beat];
  }, [tree, beat]);

  const beatLabel = useMemo(() => {
    const full = getBranch(tree, beat.beat_id);
    return formatBeatNumber(beat.beat_id, getBeatDisplayNumberMap(full));
  }, [tree, beat.beat_id]);

  const messages = useMemo(() => {
    if (!selectedActorId) return [];
    const pendingWhisper =
      selectedActorId === beat.speaker_id ? beat.consumed_whisper : null;
    return buildActorMessages(
      packet,
      selectedActorId,
      branchUpToBeat,
      beat.impulse_type,
      pendingWhisper
    );
  }, [packet, selectedActorId, branchUpToBeat, beat]);

  const hiddenCount = useMemo(() => {
    return branchUpToBeat.filter(
      (b) => b.speaker_id !== "WORLD" && b.speaker_id !== selectedActorId && b.private_subtext
    ).length;
  }, [branchUpToBeat, selectedActorId]);

  const actorName =
    packet.actors.find((a) => a.id === selectedActorId)?.name ?? selectedActorId;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] flex flex-col bg-[#141618] border border-white/15 rounded-[2px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4 bg-[#1B1E21] border-b border-white/12">
          <div>
            <h2 className="font-display text-xl font-bold text-white">
              Projection Inspector
            </h2>
            <p className="text-xs text-[#8A929A] mt-1 font-mono">
              Filtered context before <span className="text-white">{beatLabel}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              {hiddenCount} rival subtext {hiddenCount === 1 ? "thought" : "thoughts"} stripped
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close inspector"
            className="p-2 rounded-[2px] text-[#8A929A] hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-3 bg-[#090A0B] border-b border-white/10">
          <div className="flex items-center gap-1 p-1 bg-black/50 border border-white/10 rounded-[2px]">
            {packet.actors.map((a) => (
              <button
                key={a.id}
                onClick={() => setSelectedActorId(a.id)}
                className={`px-3 py-1 font-mono text-[11px] rounded-[2px] transition-colors whitespace-nowrap border ${
                  selectedActorId === a.id
                    ? "bg-[#1B1E21] text-white border-white/20"
                    : "text-[#8A929A] border-transparent hover:text-white"
                }`}
              >
                {a.name}&apos;s View
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-xs font-mono text-[#8A929A]">
            <EyeOff className="w-3.5 h-3.5 text-[#E03131]" />
            <span>Blindness enforced structurally</span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {messages.map((m, idx) => (
            <div
              key={idx}
              className="border border-white/12 rounded-[2px] overflow-hidden"
            >
              <div className="flex items-center justify-between px-4 py-2 bg-[#1B1E21] border-b border-white/10 text-xs">
                <span className="font-mono font-semibold text-white">
                  {m.role === "system"
                    ? `system · static prefix (${actorName})`
                    : m.role === "assistant"
                      ? `assistant · ${actorName}'s own past turn`
                      : "user · public events & own whisper"}
                </span>
                <span className="font-mono tabular-nums text-[#8A929A]">
                  {m.content.length} chars
                </span>
              </div>
              <pre className="p-4 text-[11px] font-mono leading-relaxed text-[#7BE0AD] whitespace-pre-wrap break-words bg-[#060708] overflow-x-auto">
                {m.content}
              </pre>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

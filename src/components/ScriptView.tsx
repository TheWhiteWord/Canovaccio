import { useEffect, useState } from "react";
import { Check, Copy, Download, FileText, Loader2, RotateCcw } from "lucide-react";
import { composeSceneHeading, getBranch } from "../shared/engineHelpers.js";
import type { CanovaccioPacket, PlaywrightOutput, TakeTreeState } from "../shared/types.js";

interface ScriptViewProps {
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  scriptOutput: PlaywrightOutput | null;
  isCompiling: boolean;
  defaultIncludeAnchors?: boolean;
  defaultBodyOnly?: boolean;
  onCompile: (includeAnchors: boolean) => void;
  onJumpRewind: (beatId: string) => void;
}

export function ScriptView({
  packet,
  tree,
  scriptOutput,
  isCompiling,
  defaultIncludeAnchors = true,
  defaultBodyOnly = false,
  onCompile,
  onJumpRewind,
}: ScriptViewProps) {
  const [includeAnchors, setIncludeAnchors] = useState(defaultIncludeAnchors);
  const [bodyOnly, setBodyOnly] = useState(defaultBodyOnly);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setIncludeAnchors(defaultIncludeAnchors);
  }, [defaultIncludeAnchors]);

  useEffect(() => {
    setBodyOnly(defaultBodyOnly);
  }, [defaultBodyOnly]);

  const branch = getBranch(tree);
  const hasBeats = branch.length > 1;

  const displayedText = scriptOutput
    ? bodyOnly
      ? includeAnchors
        ? scriptOutput.fountain_body
        : scriptOutput.fountain_body_clean
      : includeAnchors
        ? scriptOutput.fountain_full
        : `${scriptOutput.heading}\n\n${scriptOutput.fountain_body_clean}`
    : "";

  const handleCopy = async () => {
    if (!displayedText) return;
    await navigator.clipboard.writeText(displayedText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!displayedText) return;
    const blob = new Blob([displayedText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${packet.scene_slug}-${tree.current_branch_name}.fountain`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderFountainLines = (text: string) => {
    const lines = text.split("\n");
    return lines.map((line, i) => {
      const trimmed = line.trim();
      const anchorMatch = line.match(/\[\[(beat_\d+)\]\]/);
      const isHeading = /^(INT\.|EXT\.|INT\.\/EXT\.|INT\/EXT|EST\.)/.test(trimmed);
      const isCue =
        trimmed.length > 0 &&
        trimmed.length < 40 &&
        trimmed === trimmed.toUpperCase() &&
        /^[A-Z][A-Z0-9 '\-().]+$/.test(trimmed.replace(/\[\[beat_\d+\]\]/g, "").trim()) &&
        !isHeading;
      const isParen = /^\(.*\)$/.test(trimmed);

      const cleanText = line.replace(/\[\[beat_\d+\]\]/g, "").trimEnd();

      return (
        <div
          key={i}
          className={`min-h-[1.3em] ${
            isHeading
              ? "font-bold tracking-wide text-white mb-2"
              : isCue
                ? "mt-4 pl-24 sm:pl-36 font-bold text-[#7BE0AD]"
                : isParen
                  ? "pl-16 sm:pl-24 text-[#8A929A] italic"
                  : trimmed === ""
                    ? "h-3"
                    : "text-[#E6E8EA]"
          }`}
        >
          <span>{cleanText}</span>
          {anchorMatch && (
            <button
              onClick={() => onJumpRewind(anchorMatch[1])}
              title={`Rewind rehearsal to ${anchorMatch[1]}`}
              className="ml-2 inline-flex items-center gap-0.5 text-[11px] font-mono text-[#E03131] hover:text-white underline-offset-2 hover:underline"
            >
              [[{anchorMatch[1]}]]
              <RotateCcw className="w-2.5 h-2.5" />
            </button>
          )}
        </div>
      );
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#141618] border border-white/12 px-5 py-3.5 rounded-[2px]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-white">
            Playwright Compiler
          </h1>
          <p className="text-xs text-[#8A929A] mt-0.5">
            Compiles active take (<span className="font-mono text-white">{tree.current_branch_name}</span>) into Fountain format via a causal editorial plan before writing script lines.
          </p>
        </div>

        <button
          onClick={() => onCompile(includeAnchors)}
          disabled={isCompiling || !hasBeats}
          className="inline-flex items-center gap-2 px-4 py-2 font-mono text-xs font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 hud-glow"
        >
          {isCompiling ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileText className="w-3.5 h-3.5" />
          )}
          {scriptOutput ? "Recompile Script" : "Compile Script"}
        </button>
      </div>

      {/* Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 text-xs font-mono">
        <div className="flex flex-wrap items-center gap-5">
          <label className="inline-flex items-center gap-2 cursor-pointer text-[#E6E8EA]">
            <input
              type="checkbox"
              checked={includeAnchors}
              onChange={(e) => setIncludeAnchors(e.target.checked)}
              className="rounded-[2px] accent-[#E03131]"
            />
            Show [[beat_id]] anchors
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer text-[#E6E8EA]">
            <input
              type="checkbox"
              checked={bodyOnly}
              onChange={(e) => setBodyOnly(e.target.checked)}
              className="rounded-[2px] accent-[#E03131]"
            />
            Heading-free body (White Words Content)
          </label>
        </div>

        {scriptOutput && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/6 border border-white/15 rounded-[2px] text-white hover:bg-white/12"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Copied" : "Copy Fountain"}
            </button>
            <button
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/6 border border-white/15 rounded-[2px] text-white hover:bg-white/12"
            >
              <Download className="w-3.5 h-3.5" />
              Download .fountain
            </button>
          </div>
        )}
      </div>

      {!scriptOutput ? (
        <div className="bg-[#141618] border border-white/12 rounded-[2px] px-6 py-16 text-center space-y-2">
          <p className="text-sm text-white font-medium">
            {hasBeats
              ? `Ready to compile ${branch.length - 1} improvised beats from ${composeSceneHeading(packet)}.`
              : "Rehearse at least 1 beat before compiling a Fountain script."}
          </p>
          <p className="text-xs font-mono text-[#8A929A] max-w-md mx-auto">
            Translates hidden subtext into visual behavior, prunes filler blocking, enters late, leaves early, and keeps clickable [[beat_id]] links back to the DAG.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4 items-start">
          <div className="bg-[#060708] border border-white/12 rounded-[2px] px-8 sm:px-14 py-10 font-mono text-[13px] leading-[1.65]">
            {renderFountainLines(displayedText)}
          </div>

          <aside className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#1B1E21] border-b border-white/12">
              <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
                Editorial plan
              </h2>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-[11px] text-[#8A929A] font-mono">
                {scriptOutput.branch_name} · head {scriptOutput.branch_head_id}
              </p>
              <div className="text-xs text-[#E6E8EA] leading-relaxed whitespace-pre-wrap border-t border-white/10 pt-3">
                {scriptOutput.editorial_plan || "No editorial plan notes returned."}
              </div>
              <div className="pt-3 border-t border-white/10 text-[11px] font-mono text-[#8A929A] leading-relaxed">
                Click any <span className="text-[#E03131]">[[beat_xxx]]</span> anchor in the script to jump straight back to that beat and fork a retake.
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

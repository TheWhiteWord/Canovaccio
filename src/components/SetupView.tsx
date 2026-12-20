import { useMemo, useState } from "react";
import { Check, Copy, Download, Upload } from "lucide-react";
import { buildWhiteWordsDraftOps } from "../shared/engineHelpers.js";
import type {
  CanovaccioPacket,
  PlaywrightOutput,
  TakeTreeState,
} from "../shared/types.js";

interface SetupViewProps {
  packet: CanovaccioPacket;
  tree: TakeTreeState;
  scriptOutput: PlaywrightOutput | null;
  onUpdatePacket: (next: CanovaccioPacket) => void;
}

export function SetupView({
  packet,
  tree,
  scriptOutput,
  onUpdatePacket,
}: SetupViewProps) {
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedOps, setCopiedOps] = useState(false);
  const [pyMode, setPyMode] = useState<"gemini" | "llama">("gemini");
  const [copiedPy, setCopiedPy] = useState<"env" | "api" | "mcp" | null>(null);

  const pyEnvSnippet =
    pyMode === "gemini"
      ? `CANOVACCIO_BACKEND=gemini\nGEMINI_API_KEY=\nCANOVACCIO_GEMINI_GEN_MODEL=gemini-helium\nCANOVACCIO_GEMINI_DECISION_MODEL=gemini-decision-2`
      : `CANOVACCIO_BACKEND=llama\nLLAMA_BASE_URL=http://127.0.0.1:8080\nKEV_BASE_URL=http://127.0.0.1:9931`;
  const pyApiCmd = `cd python_backend && pip install -e . && uvicorn canovaccio.api:app --host 127.0.0.1 --port 8000`;
  const pyMcpCmd = `cd python_backend && python -m canovaccio.mcp_server`;

  const copyPySnippet = async (kind: "env" | "api" | "mcp", text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedPy(kind);
    setTimeout(() => setCopiedPy(null), 1600);
  };

  const draftOps = useMemo(
    () =>
      buildWhiteWordsDraftOps(
        packet,
        tree,
        scriptOutput?.fountain_body ?? ""
      ),
    [packet, tree, scriptOutput]
  );

  const draftJson = useMemo(() => JSON.stringify(draftOps, null, 2), [draftOps]);

  const handleCopyOps = async () => {
    await navigator.clipboard.writeText(draftJson);
    setCopiedOps(true);
    setTimeout(() => setCopiedOps(false), 1800);
  };

  const handleDownloadOps = () => {
    const blob = new Blob([draftJson], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${packet.scene_slug}-story-draft.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = () => {
    setImportError(null);
    try {
      const parsed = JSON.parse(importText) as Partial<CanovaccioPacket>;
      if (!parsed.title || !parsed.spine || !Array.isArray(parsed.actors) || !parsed.stage) {
        throw new Error(
          "Packet JSON must include title, spine, actors array, and stage object."
        );
      }
      onUpdatePacket(parsed as CanovaccioPacket);
      setImportText("");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Invalid JSON");
    }
  };

  const updateActor = (idx: number, patch: Partial<CanovaccioPacket["actors"][number]>) => {
    const actors = packet.actors.map((a, i) => (i === idx ? { ...a, ...patch } : a));
    onUpdatePacket({ ...packet, actors });
  };

  const inputCls =
    "w-full bg-[#090A0B] border border-white/12 text-[#E6E8EA] text-xs px-2.5 py-2 rounded-[2px] focus:outline-none focus:border-[#E03131] focus:shadow-[0_0_6px_rgba(224,49,49,0.25)] transition-colors";
  const monoInputCls = `${inputCls} font-mono text-[11px]`;
  const labelTagCls =
    "font-mono text-[10px] text-[#8A929A] uppercase tracking-[0.06em]";

  return (
    <div className="space-y-4">
      {/* Title Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#141618] border border-white/12 px-5 py-3.5 rounded-[2px]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-white">
            Canovaccio Setup
          </h1>
          <p className="text-xs text-[#8A929A] mt-0.5">
            Configure asymmetric actor packets, private secrets, friction levels, stage rules, and export White Words{" "}
            <span className="font-mono text-[#E6E8EA]">story_draft</span> ops.
          </p>
        </div>
        <div className="font-mono text-[11px] text-[#8A929A]">
          {packet.actors.length} actors · {packet.relationships.length} relations · {tree.current_branch_name}
        </div>
      </div>

      {/* 3-Column Technical Matrix (Variation 2) */}
      <div className="grid grid-cols-1 xl:grid-cols-[420px_1fr_390px] gap-4 items-stretch">
        {/* Column 1: Scene Spine (Director only) */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] flex flex-col overflow-hidden">
          <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Scene spine (Director only)
            </h2>
            <span className="font-mono text-[10px] text-[#E03131] uppercase">
              Director view
            </span>
          </div>
          <div className="p-4 flex-1 flex flex-col gap-3.5">
            <label className="flex flex-col gap-1">
              <span className={labelTagCls}>Title</span>
              <input
                type="text"
                value={packet.title}
                onChange={(e) => onUpdatePacket({ ...packet, title: e.target.value })}
                className={inputCls}
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>Start polarity</span>
                <input
                  type="text"
                  value={packet.start_polarity}
                  onChange={(e) =>
                    onUpdatePacket({ ...packet, start_polarity: e.target.value })
                  }
                  className={inputCls}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>Target end polarity</span>
                <input
                  type="text"
                  value={packet.end_polarity}
                  onChange={(e) =>
                    onUpdatePacket({ ...packet, end_polarity: e.target.value })
                  }
                  className={inputCls}
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className={labelTagCls}>Dramatic spine</span>
              <textarea
                rows={4}
                value={packet.spine}
                onChange={(e) => onUpdatePacket({ ...packet, spine: e.target.value })}
                className={`${inputCls} leading-relaxed`}
              />
            </label>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>INT / EXT</span>
                <select
                  value={packet.stage.int_ext}
                  onChange={(e) =>
                    onUpdatePacket({
                      ...packet,
                      stage: {
                        ...packet.stage,
                        int_ext: e.target.value as CanovaccioPacket["stage"]["int_ext"],
                      },
                    })
                  }
                  className={monoInputCls}
                >
                  <option value="INT.">INT.</option>
                  <option value="EXT.">EXT.</option>
                  <option value="INT./EXT.">INT./EXT.</option>
                  <option value="EST.">EST.</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>Location</span>
                <input
                  type="text"
                  value={packet.stage.location_name}
                  onChange={(e) =>
                    onUpdatePacket({
                      ...packet,
                      stage: { ...packet.stage, location_name: e.target.value },
                    })
                  }
                  className={monoInputCls}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>Place</span>
                <input
                  type="text"
                  value={packet.stage.place}
                  onChange={(e) =>
                    onUpdatePacket({
                      ...packet,
                      stage: { ...packet.stage, place: e.target.value },
                    })
                  }
                  className={monoInputCls}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className={labelTagCls}>Time</span>
                <select
                  value={packet.stage.time_of_day}
                  onChange={(e) =>
                    onUpdatePacket({
                      ...packet,
                      stage: {
                        ...packet.stage,
                        time_of_day: e.target.value as CanovaccioPacket["stage"]["time_of_day"],
                      },
                    })
                  }
                  className={monoInputCls}
                >
                  <option value="DAY">DAY</option>
                  <option value="NIGHT">NIGHT</option>
                  <option value="DUSK">DUSK</option>
                  <option value="DAWN">DAWN</option>
                  <option value="CONTINUOUS">CONTINUOUS</option>
                  <option value="LATER">LATER</option>
                  <option value="UNSPECIFIED">UNSPECIFIED</option>
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1 flex-1">
              <span className={labelTagCls}>
                Continuity warnings (one per line — Director guards)
              </span>
              <textarea
                rows={4}
                value={packet.continuity_warnings.join("\n")}
                onChange={(e) =>
                  onUpdatePacket({
                    ...packet,
                    continuity_warnings: e.target.value
                      .split("\n")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
                className={`${monoInputCls} leading-relaxed flex-1`}
              />
            </label>
          </div>
        </section>

        {/* Column 2: Private Actor Packets & Asymmetric Relationships */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] flex flex-col overflow-hidden">
          <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Private actor packets &amp; dynamics
            </h2>
            <span className="font-mono text-[10px] text-[#E03131] uppercase">
              Isolated agents: {packet.actors.length}
            </span>
          </div>

          <div className="p-4 flex-1 flex flex-col gap-3.5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {packet.actors.map((actor, idx) => (
                <div
                  key={actor.id}
                  className="bg-black/30 border border-white/10 rounded-[2px] p-3 flex flex-col gap-2.5"
                >
                  <div className="flex items-center justify-between border-b border-white/6 pb-2">
                    <div>
                      <h3 className="font-display text-lg font-bold text-white leading-tight">
                        {actor.name}
                      </h3>
                      <p className="font-mono text-[10px] text-[#8A929A]">
                        {actor.id} · {actor.story_role ?? "Cast"} · @ {actor.initial_position}
                      </p>
                    </div>
                    <div className="font-mono text-xs font-bold tabular-nums text-[#E03131]">
                      {actor.friction}/10
                    </div>
                  </div>

                  <label className="flex flex-col gap-1">
                    <span className={labelTagCls}>Friction / Stubbornness</span>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={actor.friction}
                      onChange={(e) => updateActor(idx, { friction: Number(e.target.value) })}
                      className="w-full accent-[#E03131]"
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className={labelTagCls}>Scene objective</span>
                    <textarea
                      rows={2}
                      value={actor.scene_objective}
                      onChange={(e) => updateActor(idx, { scene_objective: e.target.value })}
                      className={`${inputCls} leading-relaxed`}
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className={labelTagCls}>
                      Hidden secret (never shown to other actors)
                    </span>
                    <textarea
                      rows={2}
                      value={actor.hidden_secret}
                      onChange={(e) => updateActor(idx, { hidden_secret: e.target.value })}
                      className={`${inputCls} leading-relaxed`}
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className={labelTagCls}>Voice profile</span>
                    <input
                      type="text"
                      value={actor.voice_profile}
                      onChange={(e) => updateActor(idx, { voice_profile: e.target.value })}
                      className={inputCls}
                    />
                  </label>

                  <div className="font-mono text-[10px] bg-black/40 border border-white/8 px-2.5 py-2 text-[#8A929A] rounded-[2px]">
                    Tactic ladder:{" "}
                    <span className="text-white">
                      {actor.tactic_ladder.join(" → ")}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {packet.relationships.length > 0 && (
              <div className="bg-black/30 border border-white/10 rounded-[2px] p-3 flex flex-col gap-2.5">
                {packet.relationships.map((rel) => (
                  <div key={rel.id} className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold text-white">
                        Asymmetric relationships
                      </span>
                      <span className="font-mono text-[10px] text-[#8A929A]">
                        {rel.name}
                      </span>
                    </div>
                    <p className="text-xs text-[#8A929A]">{rel.tension_note}</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {rel.characters.map((charId) => {
                        const p = rel.perspectives[charId];
                        if (!p) return null;
                        return (
                          <div
                            key={charId}
                            className="bg-[#090A0B] border border-white/8 rounded-[2px] p-2.5 text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between font-mono text-[10px] text-[#E03131]">
                              <span className="truncate">
                                {charId}&apos;s view of {p.label}
                              </span>
                              <span className="tabular-nums shrink-0 ml-2">
                                {p.strength.toFixed(1)} · secret: {p.secret ? "yes" : "no"}
                              </span>
                            </div>
                            <p className="text-[#E6E8EA] leading-relaxed">{p.feeling}</p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Column 3: Compiler & Runtime Backend */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] flex flex-col overflow-hidden">
          <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Compiler &amp; runtime backend
            </h2>
            <span className="font-mono text-[10px] text-[#E03131] uppercase">
              White Words ops
            </span>
          </div>

          <div className="p-4 flex-1 flex flex-col gap-3.5">
            {/* White Words story_draft export */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className={labelTagCls}>White Words story_draft export</span>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleCopyOps}
                    className="inline-flex items-center gap-1 px-2 py-1 font-mono text-[10px] text-white bg-white/5 border border-white/15 rounded-[2px] hover:bg-white/12 transition-colors"
                  >
                    {copiedOps ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedOps ? "Copied" : "Copy"}
                  </button>
                  <button
                    onClick={handleDownloadOps}
                    className="inline-flex items-center gap-1 px-2 py-1 font-mono text-[10px] text-white bg-white/5 border border-white/15 rounded-[2px] hover:bg-white/12 transition-colors"
                  >
                    <Download className="w-3 h-3" />
                    JSON
                  </button>
                </div>
              </div>
              <pre className="p-2.5 bg-[#060708] border border-white/10 rounded-[2px] text-[10.5px] font-mono leading-[1.45] text-[#7BE0AD] h-56 overflow-auto whitespace-pre-wrap break-words">
                {draftJson}
              </pre>
            </div>

            {/* Import Canovaccio JSON */}
            <div className="flex flex-col gap-1.5">
              <span className={labelTagCls}>Import Canovaccio JSON</span>
              <textarea
                rows={4}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder='Paste a CanovaccioPacket JSON object ({ "title", "spine", "actors", "stage", ... })'
                className={`${monoInputCls} leading-relaxed`}
              />
              {importError && (
                <p className="text-[11px] font-mono text-[#FF8787]">{importError}</p>
              )}
              <div className="flex justify-end">
                <button
                  onClick={handleImportJson}
                  disabled={!importText.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] font-medium text-white bg-white/8 border border-white/15 rounded-[2px] hover:bg-white/14 disabled:opacity-40 transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  Load Packet
                </button>
              </div>
            </div>

            {/* Python Backend Package */}
            <div className="border-t border-white/10 pt-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={labelTagCls}>Python backend package</span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPyMode("gemini")}
                    className={`px-2 py-1 font-mono text-[10px] rounded-[2px] border transition-colors whitespace-nowrap ${
                      pyMode === "gemini"
                        ? "bg-white text-[#0C0D0E] border-white font-semibold"
                        : "bg-white/5 text-[#8A929A] border-white/15 hover:text-white"
                    }`}
                  >
                    Gemini API
                  </button>
                  <button
                    onClick={() => setPyMode("llama")}
                    className={`px-2 py-1 font-mono text-[10px] rounded-[2px] border transition-colors whitespace-nowrap ${
                      pyMode === "llama"
                        ? "bg-white text-[#0C0D0E] border-white font-semibold"
                        : "bg-white/5 text-[#8A929A] border-white/15 hover:text-white"
                    }`}
                  >
                    llama.cpp + Kev-4B
                  </button>
                </div>
              </div>

              <div className="bg-[#090A0B] border border-white/10 rounded-[2px] p-2.5 space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                  <span>Environment (.env)</span>
                  <button
                    onClick={() => copyPySnippet("env", pyEnvSnippet)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12"
                  >
                    {copiedPy === "env" ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
                    {copiedPy === "env" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="font-mono text-[10px] leading-[1.35] text-[#A2B5CD] whitespace-pre-wrap break-all">
                  {pyEnvSnippet}
                </pre>
              </div>

              <div className="bg-[#090A0B] border border-white/10 rounded-[2px] p-2.5 space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                  <span>FastAPI server</span>
                  <button
                    onClick={() => copyPySnippet("api", pyApiCmd)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12"
                  >
                    {copiedPy === "api" ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
                    {copiedPy === "api" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="font-mono text-[10px] leading-[1.35] text-[#A2B5CD] whitespace-pre-wrap break-all">
                  {pyApiCmd}
                </pre>
              </div>

              <div className="bg-[#090A0B] border border-white/10 rounded-[2px] p-2.5 space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                  <span>MCP server (stdio)</span>
                  <button
                    onClick={() => copyPySnippet("mcp", pyMcpCmd)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12"
                  >
                    {copiedPy === "mcp" ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
                    {copiedPy === "mcp" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="font-mono text-[10px] leading-[1.35] text-[#A2B5CD] whitespace-pre-wrap break-all">
                  {pyMcpCmd}
                </pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

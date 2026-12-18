"use client";
import { useRef, useState } from "react";
import { useVisiblePoll } from "./use-visible-poll";
import { PageLoading, InlineLoading } from "./loading-feedback";
import {
  CHUNK,
  countRange,
  placementKind,
  usableCandidate,
  type Candidate,
  type Cut,
} from "@/lib/mixcut/rules";
import "./mixcut-workspace.css";
import SucaiSourcePanel from "./sucai-source-panel";
import SucaiAutomationPanel from "./sucai-automation-panel";
type Batch = {
  id: string;
  name: string;
  state: string;
  retention: "transcript" | "none";
};
type Source = {
  id: string;
  name: string;
  bytes: number;
  received: number;
  status: string;
  stage: string;
  error?: string;
  duplicate: boolean;
  has_preroll: boolean;
  cached: boolean;
  transcript: string;
  candidates: Candidate[];
};
type Output = {
  id: string;
  name: string;
  plan: Cut;
  approved: boolean;
  output_id: string | null;
  version: number;
  duration: number;
  bytes: number;
};
type Job = {
  id: string;
  target_id: string;
  kind: string;
  state: string;
  stage: string;
  progress: number;
  error?: string;
};
type Data = {
  sucaiEnabled?: boolean;
  batch: Batch | null;
  batches: Batch[];
  sources: Source[];
  outputs: Output[];
  jobs: Job[];
};
const states: Record<string, string> = {
  uploading: "上传与识别",
  planning: "规划中",
  rendering: "生成中",
  review: "待验收",
  cleaning: "清理中",
  cleaned: "已清理",
};
const size = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(2) + " GiB"
    : (n / 1024 ** 2).toFixed(1) + " MiB";
async function api(path: string, body?: unknown, method = "POST") {
  const r = await fetch("/api/mixcut/" + path, {
    method,
    headers:
      body instanceof Blob ? undefined : { "Content-Type": "application/json" },
    body:
      body instanceof Blob
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "操作失败");
  return d;
}
function CutPreview({
  batch,
  clip,
  onAdjust,
  disabled,
}: {
  batch: string;
  clip: Cut["clips"][number];
  onAdjust: (start: number, end: number) => void;
  disabled: boolean;
}) {
  const [start, setStart] = useState(clip.start),
    [end, setEnd] = useState(clip.end);
  const ref = useRef<HTMLVideoElement>(null);
  return (
    <div className="mc-cut">
      <p>
        {clip.name} · {clip.start.toFixed(2)}–{clip.end.toFixed(2)} 秒
      </p>
      <p>{clip.text}</p>
      <video
        ref={ref}
        controls
        preload="none"
        src={`/api/mixcut/batches/${batch}/source/${clip.assetId}`}
        onLoadedMetadata={() => {
          if (ref.current)
            ref.current.currentTime = Math.max(0, clip.start - 0.5);
        }}
        onTimeUpdate={() => {
          if (ref.current && ref.current.currentTime > clip.end + 0.5)
            ref.current.pause();
        }}
      />
      <button
        className="outline"
        onClick={() => {
          if (ref.current) {
            ref.current.currentTime = Math.max(0, clip.start - 0.5);
            void ref.current.play();
          }
        }}
      >
        试听原片切点
      </button>
      <div className="mc-options">
        <label>
          起点（秒）
          <input
            type="number"
            step={0.05}
            value={start}
            onChange={(e) => setStart(Number(e.target.value))}
          />
        </label>
        <label>
          终点（秒）
          <input
            type="number"
            step={0.05}
            value={end}
            onChange={(e) => setEnd(Number(e.target.value))}
          />
        </label>
        <button
          className="outline"
          disabled={disabled || (start === clip.start && end === clip.end)}
          onClick={() => onAdjust(start, end)}
        >
          更新切点并重生成此条
        </button>
      </div>
      {clip.warnings.map((w) => (
        <small key={w}>{w}</small>
      ))}
    </div>
  );
}
export function MixcutWorkspace({ userId }: { userId: string }) {
  const [view,setView]=useState<"daily"|"manual"|"source">("daily");
  const [id, setId] = useState(""),
    [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(""),
    [name, setName] = useState(""),
    [creating, setCreating] = useState(false),
    [marking, setMarking] = useState(""),
    [brief, setBrief] = useState(""),
    [count, setCount] = useState(0),
    [target, setTarget] = useState(60),
    [aspect, setAspect] = useState("9:16"),
    [retention, setRetention] = useState<"transcript" | "none">("transcript"),
    [confirmed, setConfirmed] = useState(false),
    [cleanDialog, setCleanDialog] = useState<"finish" | "discard" | null>(null),
    [uploadProgress, setUploadProgress] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const refresh = useVisiblePoll(
    "mixcut:" + userId + ":" + id,
    async (signal) => {
      try {
        const r = await fetch(
            "/api/mixcut/bootstrap" + (id ? "?batch=" + id : ""),
            { signal, cache: "no-store" },
          ),
          d = await r.json();
        if (!r.ok) throw new Error(d.error);
        if (signal.aborted) return false;
        setData(d);
        return (
          d.jobs.some((j: Job) =>
            ["queued", "waiting", "running"].includes(j.state),
          ) || !!busy
        );
      } catch (e) {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : "读取失败");
        return false;
      }
    },
    5000,
  );
  const b = data?.batch,
    base = b ? "batches/" + b.id + "/" : "",
    valid =
      data?.sources.filter(
        (s) =>
          s.status === "ready" &&
          !s.duplicate &&
          s.candidates.some(usableCandidate),
      ).length || 0,
    range = countRange(valid),
    chosen = Math.max(range.min, Math.min(range.max, count || range.min)),
    running = data?.jobs.some((j) =>
      ["queued", "waiting", "running"].includes(j.state),
    );
  const needsAttention =
    !running && data?.jobs.some((j) => j.state === "failed");
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作未完成");
    } finally {
      setBusy("");
    }
  };
  async function uploadFiles(files: FileList | null) {
    if (!b || !files) return;
    const batch = b.id;
    await run("正在上传", async () => {
      for (const file of Array.from(files)) {
        let source = data?.sources.find(
          (s) =>
            s.status === "uploading" &&
            s.name === file.name &&
            Number(s.bytes) === file.size,
        );
        const u =
          source ||
          (await api("batches/" + batch + "/upload", {
            requestId: crypto.randomUUID(),
            name: file.name,
            bytes: file.size,
          }));
        await refresh();
        // Re-send completed chunks on resume: server checks their hashes, so a same
        // name/size file cannot silently splice different content into an upload.
        for (let offset = 0; offset < file.size; offset += CHUNK) {
          setUploadProgress(
            `${file.name} · ${Math.round((offset / file.size) * 100)}%`,
          );
          await api(
            `batches/${batch}/chunk/${u.id}?offset=${offset}`,
            file.slice(offset, offset + CHUNK),
            "PUT",
          );
        }
        await api(`batches/${batch}/complete/${u.id}`);
        setUploadProgress(`${file.name} · 上传完成`);
        await refresh();
      }
      setUploadProgress("");
      if (input.current) input.current.value = "";
    });
  }
  return (
    <section className="mc-workspace">
      {data?.sucaiEnabled && <>
        <nav className="mc-view-tabs" aria-label="混剪工作区">
          {([['daily','每日任务'],['manual','手动混剪'],['source','来源与设备']] as const).map(([key,label])=><button key={key} className="outline" aria-current={view===key?'page':undefined} onClick={()=>setView(key)}>{label}</button>)}
        </nav>
        {view==='daily'&&<SucaiAutomationPanel onOpenBatch={batch=>{setId(batch);setData(null);setView('manual');setCount(0);setCleanDialog(null);setConfirmed(false);}}/>}
        {view==='source'&&<SucaiSourcePanel/>}
      </>}
      <div hidden={!!data?.sucaiEnabled&&view!=='manual'}>
      <header className="mc-top">
        {b && (
          <nav className="mc-batches" aria-label="混剪批次">
            <label>
              批次
              <select
                value={b.id}
                disabled={!!busy}
                onChange={(e) => {
                  setId(e.target.value);
                  setData(null);
                  setCount(0);
                  setConfirmed(false);
                  setCleanDialog(null);
                }}
              >
                {data!.batches.map((x) => (
                  <option value={x.id} key={x.id}>
                    {x.name} · {states[x.state] || x.state}
                  </option>
                ))}
              </select>
            </label>
            <span>
              {needsAttention
                ? "需要处理，请查看任务原因"
                : states[b.state] || b.state}{" "}
              · {data!.sources.length} 条上传 · {valid} 条有效
            </span>
          </nav>
        )}
        <div className="mc-toolbar-actions">
          <button
            className="outline"
            disabled={!!busy}
            aria-expanded={creating || !data?.batches.length}
            onClick={() => setCreating(!creating)}
          >
            新建批次
          </button>
          <button
            className="outline"
            disabled={!!busy}
            onClick={() => void refresh()}
          >
            刷新进度
          </button>
        </div>
      </header>
      {b && data && b.state !== 'cleaned' && <div className="mc-manual-progress" aria-label="当前批次进度">
        {[
          ['已上传', data.sources.filter(s=>s.bytes>0&&s.received>=s.bytes).length, data.sources.length, '条素材'],
          ['识别完成', data.sources.filter(s=>s.status==='ready').length, data.sources.length, '条素材'],
          ['已生成', data.outputs.filter(o=>o.output_id).length, data.outputs.length, '条视频'],
          ['已验收', data.outputs.filter(o=>o.approved&&o.output_id).length, data.outputs.length, '条视频'],
        ].map(([label,done,total,unit])=><div key={String(label)}><span>{label}</span><p><strong>{done}</strong><span> / {total}</span></p><small>{unit}</small></div>)}
      </div>}
      {error && (
        <p className="mc-error" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p role="status">
          <InlineLoading label={busy} />
          {uploadProgress}
        </p>
      )}
      {(creating || (data && !data.batches.length)) && (
        <div className="mc-create">
          <div className="mc-fields">
            <label>
              批次名称
              <input
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：英语阅读引流素材"
              />
            </label>
            <label>
              混剪方向
              <textarea
                value={brief}
                maxLength={2000}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="同一老师、产品或活动；说明目标受众和重点"
              />
            </label>
          </div>
          <button
            disabled={!!busy || !name.trim()}
            onClick={() =>
              void run("创建批次", async () => {
                const d = await api("batches", {
                  requestId: crypto.randomUUID(),
                  name,
                  brief,
                  retention: "transcript",
                });
                setId(d.id);
                setName("");
                setBrief("");
                setCreating(false);
                setData(null);
              })
            }
          >
            创建批次
          </button>
        </div>
      )}
      {!data ? (
        <PageLoading label="正在读取混剪记录" layout="cards" />
      ) : b ? (
        <>
          {b.state === "uploading" && (
            <div className="mc-upload">
              <div>
                <button
                  disabled={!!busy}
                  onClick={() => input.current?.click()}
                >
                  ＋ 上传素材
                </button>
                <small>最多 60 条 · 每批 3 GiB · 单条 512 MiB</small>
              </div>
              <p>自动转写并分段。含剧情前贴的素材，请单独标记。</p>
              <input
                aria-label="上传引流素材"
                ref={input}
                hidden
                type="file"
                accept="video/mp4,video/quicktime,video/webm,.mkv,.m4v"
                multiple
                disabled={!!busy}
                onChange={(e) => void uploadFiles(e.target.files)}
              />
            </div>
          )}
          <details className="mc-panel" open={b.state === "uploading"}>
            <summary>素材与逐字稿 · {data.sources.length} 条</summary>
            {data.sources.length ? (
              <ul className="mc-sources">
                {data.sources.map((s) => (
                  <li key={s.id}>
                    <div className="mc-source-head">
                      <div className="mc-source-info">
                        <strong>{s.name}</strong>
                        <span>
                          {size(Number(s.bytes))} · {s.stage}
                          {s.cached ? " · 已复用转写" : ""}
                          {s.status === "uploading"
                            ? ` · ${Math.round((Number(s.received) / Number(s.bytes)) * 100)}%`
                            : ""}
                        </span>
                        {s.error && <p role="alert">{s.error}</p>}
                        {s.status === "uploading" && (
                          <small>重新选择同一文件可校验并续传</small>
                        )}
                      </div>
                      {!s.duplicate && s.status !== "ignored" && (
                        <button
                          className="outline mc-marker"
                          aria-label={`含前贴 ${s.name}`}
                          aria-pressed={s.has_preroll}
                          title="标记后识别开头，前贴仅用于成片开头"
                          disabled={
                            !!marking ||
                            (!!busy && busy !== "正在上传") ||
                            b.state !== "uploading" ||
                            s.status === "processing" ||
                            data.jobs.some(
                              (j) =>
                                j.target_id === s.id && j.state === "running",
                            )
                          }
                          onClick={async () => {
                            setMarking(s.id);
                            setError("");
                            try {
                              await api(base + "preroll/" + s.id, {
                                marked: !s.has_preroll,
                              });
                              await refresh();
                            } catch (e) {
                              setError(
                                e instanceof Error ? e.message : "标记失败",
                              );
                            } finally {
                              setMarking("");
                            }
                          }}
                        >
                          {marking === s.id
                            ? "保存中…"
                            : s.has_preroll
                              ? "✓ 含前贴"
                              : "含前贴"}
                        </button>
                      )}
                    </div>
                    {(s.transcript || s.status === "ready") && (
                      <details className="mc-source-details">
                        <summary>
                          预览与逐字稿
                          {s.has_preroll && s.status === "ready"
                            ? " · 前贴范围"
                            : ""}
                        </summary>
                        {s.status === "ready" && !s.duplicate && (
                          <div className="mc-source-preview">
                            <video
                              controls
                              preload="none"
                              src={`/api/mixcut/batches/${b.id}/source/${s.id}`}
                            />
                          </div>
                        )}
                        {s.transcript && (
                          <p className="mc-transcript">{s.transcript}</p>
                        )}
                        {s.has_preroll &&
                          !!s.candidates?.length &&
                          !s.duplicate &&
                          s.status === "ready" && (
                            <details className="mc-placements">
                              <summary>
                                前贴与正文 ·{" "}
                                {
                                  s.candidates.filter(
                                    (c) => placementKind(c) === "opening",
                                  ).length
                                }{" "}
                                段前贴 ·{" "}
                                {
                                  s.candidates.filter(
                                    (c) => placementKind(c) === "review",
                                  ).length
                                }{" "}
                                段待确认
                              </summary>
                              <p>前贴仅放开头。可预览并修正识别结果。</p>
                              {s.candidates.map((clip) => (
                                <div className="mc-placement" key={clip.id}>
                                  <p>
                                    {clip.start.toFixed(2)}–
                                    {clip.end.toFixed(2)} 秒 · {clip.text}
                                  </p>
                                  <small>
                                    {clip.placement?.reason ||
                                      "尚未识别画面用途，请预览后确认"}
                                  </small>
                                  <details>
                                    <summary>预览此片段</summary>
                                    <video
                                      controls
                                      preload="none"
                                      src={`/api/mixcut/batches/${b.id}/source/${s.id}#t=${clip.start},${clip.end}`}
                                      onLoadedMetadata={(e) => {
                                        e.currentTarget.currentTime =
                                          clip.start;
                                      }}
                                      onTimeUpdate={(e) => {
                                        if (
                                          e.currentTarget.currentTime >=
                                          clip.end
                                        )
                                          e.currentTarget.pause();
                                      }}
                                    />
                                  </details>
                                  <label>
                                    片段用途
                                    <select
                                      aria-label={`片段用途 ${s.name} ${clip.start.toFixed(2)}`}
                                      value={placementKind(clip)}
                                      disabled={
                                        !!busy ||
                                        !!running ||
                                        !!data.outputs.length ||
                                        !["uploading", "planning"].includes(
                                          b.state,
                                        )
                                      }
                                      onChange={(e) => {
                                        const kind = e.target.value;
                                        void run("保存片段用途", async () => {
                                          await api(
                                            base + "placement/" + s.id,
                                            {
                                              segmentId: clip.id,
                                              kind,
                                            },
                                          );
                                        });
                                      }}
                                    >
                                      <option value="review" disabled>
                                        待确认 · 暂不使用
                                      </option>
                                      <option value="opening">
                                        前贴 · 仅限开头
                                      </option>
                                      <option value="body">
                                        正文 · 可放中后段
                                      </option>
                                      <option value="exclude">
                                        排除 · 不参与混剪
                                      </option>
                                    </select>
                                  </label>
                                </div>
                              ))}
                            </details>
                          )}
                      </details>
                    )}
                    {b.state === "uploading" &&
                      ["uploading", "failed"].includes(s.status) && (
                        <button
                          className="outline"
                          disabled={!!busy}
                          onClick={() =>
                            void run("忽略素材", async () => {
                              await api(base + "ignore/" + s.id);
                            })
                          }
                        >
                          忽略此素材
                        </button>
                      )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>请选择本批次要使用的视频。</p>
            )}
          </details>
          {["uploading", "planning"].includes(b.state) &&
            !data.outputs.length && (
              <section className="mc-panel">
                <h3>生成设置</h3>
                <div className="mc-options">
                  <label>
                    生成数量
                    <input
                      type="number"
                      aria-describedby="mc-count-hint"
                      min={range.min}
                      max={range.max}
                      value={chosen}
                      disabled={!range.max || !!busy || !!running}
                      onChange={(e) => setCount(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    目标时长
                    <select
                      value={target}
                      onChange={(e) => setTarget(Number(e.target.value))}
                    >
                      {[30, 45, 60, 90, 120].map((n) => (
                        <option key={n} value={n}>
                          {n} 秒左右
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    画幅
                    <select
                      value={aspect}
                      onChange={(e) => setAspect(e.target.value)}
                    >
                      {["9:16", "16:9", "1:1"].map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="mc-generate"
                    disabled={
                      !!busy ||
                      !!running ||
                      !range.max ||
                      data.sources.some((s) => s.status === "uploading")
                    }
                    onClick={() =>
                      void run("提交混剪", async () => {
                        await api(base + "start", {
                          count: chosen,
                          target,
                          aspect,
                          resolution: "1080",
                        });
                      })
                    }
                  >
                    {chosen ? `生成 ${chosen} 条视频` : "生成视频"}
                  </button>
                </div>
                <p id="mc-count-hint" className="mc-count-hint">
                  {range.max
                    ? `有效素材 ${valid} 条，可选 ${range.min}–${range.max} 条`
                    : "至少准备 4 条有效素材后即可生成。"}
                </p>
                <p className="mc-settings-note">
                  每条至少四个来源，单一来源不超过
                  30%。按完整语句剪辑，时长允许适当浮动。
                </p>
              </section>
            )}
          {data.jobs.length > 0 && b.state !== "cleaned" && (
            <details className="mc-panel" open={!!running || !!needsAttention}>
              <summary>
                任务进度 ·{" "}
                {data.jobs.filter((j) => j.state === "complete").length}/
                {data.jobs.length} 已完成
              </summary>
              <ul className="mc-jobs">
                {data.jobs.map((j) => (
                  <li key={j.id}>
                    <span>
                      {j.kind === "mix-ingest"
                        ? data.sources.find((s) => s.id === j.target_id)?.name
                        : j.kind === "mix-render"
                          ? data.outputs.find((o) => o.id === j.target_id)?.name
                          : "批次任务"}{" "}
                      · {j.stage}
                    </span>
                    {["running", "waiting", "queued"].includes(j.state) && (
                      <progress max={100} value={j.progress} />
                    )}
                    <small>
                      {j.state === "complete"
                        ? "已完成"
                        : j.state === "queued"
                          ? "排队中，处理完成后自动继续"
                          : j.state === "waiting"
                            ? "等待原识别任务返回"
                            : j.error}
                    </small>
                    {j.state === "failed" && (
                      <button
                        className="outline"
                        disabled={!!busy}
                        onClick={() =>
                          void run("继续原任务", async () => {
                            await api(base + "retry/" + j.id);
                          })
                        }
                      >
                        继续原任务
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.outputs.length > 0 && b.state !== "cleaned" && (
            <section>
              <h3>
                成片验收 · {data.outputs.filter((o) => o.output_id).length}/
                {data.outputs.length}
              </h3>
              <div className="mc-outputs">
                {data.outputs.map((o) => (
                  <article key={o.id + ":" + o.version}>
                    <h4>{o.name}</h4>
                    {o.output_id ? (
                      <video
                        controls
                        playsInline
                        preload="metadata"
                        poster={`/api/mixcut/${base}poster/${o.id}?version=${o.version}`}
                        src={`/api/mixcut/${base}video/${o.id}?version=${o.version}`}
                      />
                    ) : (
                      <div className="mc-pending">
                        正在准备成片，请查看任务进度
                      </div>
                    )}
                    <p>
                      {o.duration
                        ? `${Number(o.duration).toFixed(1)} 秒 · ${size(Number(o.bytes))}`
                        : "尚未生成文件"}
                    </p>
                    <details>
                      <summary>查看混剪文案与原片切点</summary>
                      {o.plan.clips?.map((clip, i) => (
                        <CutPreview
                          key={i + ":" + clip.start + ":" + clip.end}
                          batch={b.id}
                          clip={clip}
                          disabled={!!busy || !!running}
                          onAdjust={(start, end) =>
                            void run("更新切点", async () => {
                              await api(base + "adjust/" + o.id, {
                                index: i,
                                start,
                                end,
                              });
                            })
                          }
                        />
                      ))}
                    </details>
                    {o.output_id && (
                      <div className="mc-actions">
                        <label>
                          <input
                            type="checkbox"
                            checked={o.approved}
                            disabled={!!busy}
                            onChange={(e) => {
                              const approved = e.target.checked;
                              void run("保存验收结果", async () => {
                                await api(base + "review/" + o.id, {
                                  approved,
                                });
                              });
                            }}
                          />{" "}
                          验收通过
                        </label>
                        <a href={`/api/mixcut/${base}video/${o.id}?download=1`}>
                          下载 MP4
                        </a>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}
          {b.state === "cleaned" ? (
            <p className="mc-panel">
              视频文件已清理。
              {b.retention === "transcript"
                ? "转写档案已保留，之后重新上传同一文件可复用。"
                : "本批次逐字稿也已清理。"}
            </p>
          ) : (
            b.state !== "cleaning" && (
              <section className="mc-panel mc-finish">
                <h3>完成与清理</h3>
                <p>
                  下载后请检查文件能否播放，再确认清理。关闭页面不会删除素材和成片。
                </p>
                <div className="mc-actions">
                  <button
                    disabled={
                      !!busy ||
                      !!running ||
                      !data.outputs.length ||
                      data.outputs.some((o) => !o.approved || !o.output_id)
                    }
                    onClick={() => {
                      setRetention(b.retention);
                      setCleanDialog("finish");
                      setConfirmed(false);
                    }}
                  >
                    已下载，完成并清理
                  </button>
                  <button
                    className="outline"
                    disabled={!!busy || !!running}
                    onClick={() => {
                      setRetention(b.retention);
                      setCleanDialog("discard");
                      setConfirmed(false);
                    }}
                  >
                    放弃本批次
                  </button>
                </div>
                {cleanDialog && (
                  <div
                    className="mc-confirm"
                    role="group"
                    aria-label="确认清理"
                  >
                    <label>
                      保留方式
                      <select
                        value={retention}
                        onChange={(e) =>
                          setRetention(e.target.value as "transcript" | "none")
                        }
                      >
                        <option value="transcript">
                          删除视频，仅保留转写档案
                        </option>
                        <option value="none">全部清理，包括逐字稿</option>
                      </select>
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      {cleanDialog === "finish"
                        ? "我已下载并检查成片，同意删除本批次视频文件"
                        : "我确认放弃本批次，同意按所选方式清理文件"}
                    </label>
                    <button
                      disabled={!confirmed || !!busy}
                      onClick={() =>
                        void run("提交清理", async () => {
                          await api(base + "clean", {
                            confirmed: true,
                            retention,
                            discard: cleanDialog === "discard",
                          });
                          setCleanDialog(null);
                        })
                      }
                    >
                      确认清理
                    </button>
                    <button
                      className="outline"
                      onClick={() => setCleanDialog(null)}
                    >
                      取消
                    </button>
                  </div>
                )}
              </section>
            )
          )}
        </>
      ) : (
        <p className="mc-panel">创建第一个批次，上传同一主题的引流素材。</p>
      )}
      </div>
    </section>
  );
}

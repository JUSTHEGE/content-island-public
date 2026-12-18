import { randomUUID, createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import { getDb } from "../db";
import { mediaPath } from "../media";
import { project, progress } from "./store";
import { command } from "./media";
import { refineMixcutBoundaries } from "../mixcut/scene-boundaries";
import { timeline, subtitleCues, subtitleSrt, validateEdits } from "./editing";
import {
  packagingSchema,
  VideoError,
  type Asset,
  type Job,
  type Packaging,
  type Utterance,
} from "./types";
function assTime(n: number) {
  const cs = Math.round(n * 100);
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}
function assText(text: string, lineLength = 16, balanced = false) {
  const chars = Array.from(text.replace(/[{}\\\r\n]/g, " ").trim());
  const lines: string[] = [];
  const limit =
    balanced && chars.length
      ? Math.ceil(chars.length / Math.ceil(chars.length / lineLength))
      : lineLength;
  while (chars.length) {
    let count = Math.min(limit, chars.length);
    // Keep closing punctuation with its preceding phrase, within the line budget.
    if (
      count < chars.length &&
      /^[，。！？、：；）》】」』…,.!?;:]$/.test(chars[count])
    )
      count = Math.max(1, count - 1);
    lines.push(chars.splice(0, count).join(""));
  }
  return lines.join("\\N");
}
export function assFile(
  cues: Utterance[],
  p: Packaging,
  width: number,
  height: number,
  duration: number,
) {
  const size = Math.round(width * (p.aspect === "16:9" ? 0.04 : 0.055)),
    margin = Math.round(height * 0.13);
  const color = p.subtitle === "emphasis" ? "&H0056E5FF" : "&H00FFFFFF",
    border = p.subtitle === "bar" ? 3 : 1;
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Subtitle,Noto Sans CJK SC,${size},${color},&H00FFFFFF,&H00151515,&H70000000,-1,0,0,0,100,100,0,0,${border},${border === 3 ? 10 : 2},0,2,32,32,${margin},1\nStyle: Title,Noto Sans CJK SC,${Math.round(size * 1.2)},&H00FFFFFF,&H00FFFFFF,&H00151515,&H70000000,-1,0,0,0,100,100,0,0,${p.titleStyle === "bar" ? 3 : 1},${p.titleStyle === "bar" ? 12 : 2},0,8,36,36,${Math.round(height * 0.08)},1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const rows =
    p.subtitle === "none"
      ? []
      : cues.map(
          (c) =>
            `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Subtitle,,0,0,0,,${assText(c.text, p.aspect === "16:9" ? 24 : 16)}`,
        );
  if (p.titleStyle !== "none" && p.title.trim())
    rows.push(
      `Dialogue: 1,0:00:00.00,${assTime(duration)},Title,,0,0,0,,${assText(p.title, Math.floor((width - 72) / Math.round(size * 1.2)), true)}`,
    );
  return header + rows.join("\n") + "\n";
}
export async function render(job: Job) {
  const p = await project(job.target_id, job.owner_id);
  if (!p) throw new VideoError("项目不存在", 404);
  const existing = (
    await getDb().query(
      "SELECT id,duration,bytes FROM vw_outputs WHERE job_id=$1 AND owner_id=$2",
      [job.id, job.owner_id],
    )
  ).rows[0];
  if (existing)
    return {
      outputId: existing.id,
      duration: existing.duration,
      bytes: Number(existing.bytes),
    };
  const snapshot = job.payload.snapshot as typeof p;
  if (!snapshot || !snapshot.edits?.length)
    throw new VideoError("没有可渲染的片段");
  const needed = [
    ...new Set(
      snapshot.edits.flatMap((e) => [e.assetId, e.videoAssetId || e.assetId]),
    ),
  ];
  const assets = (
    await getDb().query<Asset>(
      "SELECT * FROM vw_assets WHERE id=ANY($1::uuid[]) AND owner_id=$2",
      [needed, job.owner_id],
    )
  ).rows;
  validateEdits(snapshot.edits, assets);
  const cfg = packagingSchema.parse(snapshot.packaging);
  const plannedSpans = timeline(snapshot.edits, assets, cfg.trimPauses);
  if (job.payload.mixcut) await progress(job.id, "检查切点画面，去除无台词闪帧", 3);
  const { spans, adjustments: boundaryAdjustments } = job.payload.mixcut
    ? await refineMixcutBoundaries(plannedSpans, assets)
    : { spans: plannedSpans, adjustments: [] };
  if (spans.length > 300)
    throw new VideoError("剪辑片段过多，请减少素材或关闭停顿压缩");
  const short = Number(cfg.resolution),
    [w, h] =
      cfg.aspect === "9:16"
        ? [short, Math.round((short * 16) / 9 / 2) * 2]
        : cfg.aspect === "16:9"
          ? [Math.round((short * 16) / 9 / 2) * 2, short]
          : [short, short];
  const root = `video-workbench/outputs/${job.id}`;
  await fs.mkdir(mediaPath(root), { recursive: true });
  const files: string[] = [];
  let renderedCursor = 0;
  const byId = new Map(assets.map((a) => [a.id, a]));
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i],
      audio = byId.get(span.assetId)!,
      video = byId.get(span.videoAssetId)!;
    await progress(
      job.id,
      `渲染片段 ${i + 1} / ${spans.length}`,
      5 + (75 * i) / spans.length,
    );
    const name = `part-${String(i).padStart(3, "0")}.mp4`,
      dest = mediaPath(`${root}/${name}`),
      length = span.end - span.start;
    const args = [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-threads",
      "2",
      "-ss",
      String(Math.max(0, span.start + span.offset)),
      "-i",
      mediaPath(video.object_key),
    ];
    if (audio.has_audio)
      args.push("-ss", String(span.start), "-i", mediaPath(audio.object_key));
    else args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
    args.push(
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-t",
      String(length),
      "-vf",
      // -t alone is applied after frame-rate rounding and can admit the first
      // frame of the next scene. Exclude it before scaling/output rounding;
      // 10 microseconds covers the scene detector's printed timestamp precision.
      `${job.payload.mixcut ? `trim=end=${length - 0.00001},` : ""}scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`,
      "-r",
      "30",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "22",
      ...(job.payload.mixcut ? ["-maxrate", "7M", "-bufsize", "14M"] : []),
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "2",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-b:a",
      "160k",
      "-af",
      "aresample=async=1:first_pts=0",
      dest,
    );
    await command("ffmpeg", args);
    const partInfo = JSON.parse(
      (
        await command(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            dest,
          ],
          60000,
        )
      ).stdout,
    );
    const renderedLength = Number(partInfo.format?.duration);
    if (
      !Number.isFinite(renderedLength) ||
      Math.abs(renderedLength - length) > 0.15
    )
      throw new VideoError("片段时长校验未通过", 500);
    // Container frame/audio rounding must not accumulate subtitle drift.
    span.timelineStart = renderedCursor;
    renderedCursor += renderedLength;
    files.push(name);
  }
  const duration = renderedCursor,
    cues = subtitleCues(spans, assets);
  const srtKey = `${root}/subtitles.srt`,
    planKey = `${root}/edit-plan.json`,
    assKey = `${root}/packaging.ass`,
    outputKey = `${root}/video.mp4`,
    posterKey = `${root}/poster.jpg`;
  await fs.writeFile(mediaPath(srtKey), subtitleSrt(cues));
  await fs.writeFile(mediaPath(assKey), assFile(cues, cfg, w, h, duration));
  await fs.writeFile(
    mediaPath(`${root}/parts.txt`),
    files.map((f) => `file '${f}'`).join("\n"),
  );
  await fs.writeFile(
    mediaPath(planKey),
    JSON.stringify(
      {
        projectId: p.id,
        version: snapshot.version,
        name: snapshot.name,
        brief: snapshot.brief,
        edits: snapshot.edits,
        packaging: cfg,
        spans,
        boundaryAdjustments,
        sourceFiles: assets.map((a) => ({
          id: a.id,
          name: a.name,
          duration: a.duration,
        })),
        duration,
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  await progress(job.id, "烧录字幕与标题", 85);
  const filters =
    cfg.subtitle !== "none" || cfg.titleStyle !== "none"
      ? [
          "-vf",
          `ass=filename='${mediaPath(assKey).replace(/['\\:]/g, "\\$&")}'`,
        ]
      : [];
  await command("ffmpeg", [
    "-nostdin",
    "-y",
    "-v",
    "error",
    "-f",
    "concat",
    "-safe",
    "1",
    "-i",
    mediaPath(`${root}/parts.txt`),
    ...filters,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "22",
    ...(job.payload.mixcut ? ["-maxrate", "7M", "-bufsize", "14M"] : []),
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "2",
    "-c:a",
    "copy",
    "-movflags",
    "+faststart",
    mediaPath(outputKey),
  ]);
  if (job.payload.mixcut) {
    // Two-pass loudness normalization is bounded to one output at a time.
    await progress(job.id, "统一响度与完整解码校验", 92);
    const measure = await command("ffmpeg", [
      "-nostdin",
      "-v",
      "info",
      "-threads",
      "2",
      "-i",
      mediaPath(outputKey),
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
      "-f",
      "null",
      "-",
    ]);
    const match = measure.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
    if (!match) throw new VideoError("无法校验成片响度");
    const loud = JSON.parse(match[0]);
    if (
      ![
        "input_i",
        "input_tp",
        "input_lra",
        "input_thresh",
        "target_offset",
      ].every((k) => Number.isFinite(Number(loud[k])))
    )
      throw new VideoError("成片音轨静音或响度不可用");
    const normalized = mediaPath(`${root}/normalized.work.mp4`);
    await command("ffmpeg", [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-threads",
      "2",
      "-i",
      mediaPath(outputKey),
      "-c:v",
      "copy",
      "-af",
      `loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=${loud.input_i}:measured_TP=${loud.input_tp}:measured_LRA=${loud.input_lra}:measured_thresh=${loud.input_thresh}:offset=${loud.target_offset}:linear=true`,
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      normalized,
    ]);
    await fs.rename(normalized, mediaPath(outputKey));
    const decoded = await command("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-threads",
      "2",
      "-i",
      mediaPath(outputKey),
      "-f",
      "null",
      "-",
    ]);
    if (decoded.stderr.trim()) throw new VideoError("成片完整解码校验未通过");
  }
  const actual = JSON.parse(
    (
      await command(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-of",
          "json",
          mediaPath(outputKey),
        ],
        60000,
      )
    ).stdout,
  );
  if (
    Math.abs(Number(actual.format.duration) - duration) >
    Math.max(1, spans.length * 0.06)
  )
    throw new VideoError("成片时长校验未通过，未标记为完成", 500);
  await command(
    "ffmpeg",
    [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-ss",
      "0",
      "-i",
      mediaPath(outputKey),
      "-frames:v",
      "1",
      "-vf",
      "scale=360:-2",
      mediaPath(posterKey),
    ],
    60000,
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(mediaPath(outputKey)))
    hash.update(chunk);
  const bytes = (await fs.stat(mediaPath(outputKey))).size,
    id = randomUUID();
  await getDb().query(
    "INSERT INTO vw_outputs(id,owner_id,project_id,job_id,project_version,object_key,srt_key,plan_key,poster_key,duration,bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(job_id) DO NOTHING",
    [
      id,
      job.owner_id,
      p.id,
      job.id,
      snapshot.version,
      outputKey,
      srtKey,
      planKey,
      posterKey,
      Number(actual.format.duration),
      bytes,
      hash.digest("hex"),
    ],
  );
  for (const f of files)
    await fs.unlink(mediaPath(`${root}/${f}`)).catch(() => {});
  await getDb().query(
    "UPDATE vw_projects SET status='ready',updated_at=now() WHERE id=$1 AND version=$2",
    [p.id, snapshot.version],
  );
  return { outputId: id, duration: Number(actual.format.duration), bytes };
}

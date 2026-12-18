import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { mediaPath } from "../media";
import { MAX_DURATION, VideoError, type Asset, type Utterance } from "./types";
import { mediaProcessingTimeout } from "./limits";
export async function command(
  binary: string,
  args: string[],
  timeout = 15 * 60_000,
) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const p = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "",
      stderr = "";
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
    }, timeout);
    p.stdout.on("data", (c) => {
      stdout += c;
      if (stdout.length > 4 * 1024 * 1024) p.kill("SIGKILL");
    });
    p.stderr.on("data", (c) => {
      stderr = (stderr + c).slice(-128 * 1024);
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve({ stdout, stderr })
        : reject(
            new VideoError(
              binary === "ffprobe"
                ? "无法读取视频，请确认格式和文件完整性"
                : "视频处理失败，请检查素材编码或稍后重试",
              422,
              "MEDIA_PROCESS_FAILED",
            ),
          );
    });
  });
}
export async function probe(key: string) {
  const { stdout } = await command(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-show_entries",
      "format=duration,format_name:stream=codec_type,width,height,duration",
      "-of",
      "json",
      mediaPath(key),
    ],
    60000,
  );
  const data = JSON.parse(stdout),
    video = data.streams?.find((s: any) => s.codec_type === "video"),
    duration = Number(data.format?.duration || video?.duration);
  if (
    !video ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > MAX_DURATION ||
    !/(mov|mp4|matroska|webm|avi|mpegts)/.test(data.format?.format_name || "")
  )
    throw new VideoError(`请上传 ${MAX_DURATION / 60} 分钟内的 MP4、MOV、WebM 或 MKV 视频`, 422);
  if (video.width > 8192 || video.height > 8192)
    throw new VideoError("视频尺寸超过 8K，请先压缩", 422);
  return {
    duration,
    width: video.width as number,
    height: video.height as number,
    hasAudio: data.streams.some((s: any) => s.codec_type === "audio"),
  };
}
export async function exists(key: string) {
  try {
    return (await fs.stat(mediaPath(key))).size > 0;
  } catch {
    return false;
  }
}
export async function prepareMedia(
  a: Asset,
  onStage: (s: string, p: number) => Promise<void>,
) {
  const info = await probe(a.object_key);
  const base = `video-workbench/${a.id}`;
  await fs.mkdir(mediaPath(base), { recursive: true });
  const proxy = `${base}/preview.mp4`,
    poster = `${base}/poster.jpg`,
    audio = `${base}/audio.mp3`;
  if (!(await exists(proxy))) {
    await onStage("生成在线播放版本", 12);
    const tmp = mediaPath(`${base}/preview.work.mp4`);
    await command("ffmpeg", [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-threads",
      "2",
      "-i",
      mediaPath(a.object_key),
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "26",
      "-pix_fmt",
      "yuv420p",
      "-threads",
      "2",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-movflags",
      "+faststart",
      tmp,
    ], mediaProcessingTimeout(info.duration));
    await fs.rename(tmp, mediaPath(proxy));
  }
  if (!(await exists(poster)))
    await command(
      "ffmpeg",
      [
        "-nostdin",
        "-y",
        "-v",
        "error",
        "-ss",
        String(Math.min(1, info.duration / 2)),
        "-i",
        mediaPath(proxy),
        "-frames:v",
        "1",
        "-q:v",
        "3",
        mediaPath(poster),
      ],
      60000,
    );
  const frames: { at: number; key: string }[] = [];
  for (
    let i = 0;
    i < Math.min(6, Math.max(1, Math.ceil(info.duration / 15)));
    i++
  ) {
    const at =
        (info.duration * (i + 0.5)) /
        Math.min(6, Math.max(1, Math.ceil(info.duration / 15))),
      key = `${base}/frame-${i}.jpg`;
    if (!(await exists(key)))
      await command(
        "ffmpeg",
        [
          "-nostdin",
          "-y",
          "-v",
          "error",
          "-ss",
          String(at),
          "-i",
          mediaPath(proxy),
          "-frames:v",
          "1",
          "-q:v",
          "4",
          mediaPath(key),
        ],
        60000,
      );
    frames.push({ at, key });
  }
  if (info.hasAudio && !(await exists(audio))) {
    await onStage("提取语音", 25);
    await command("ffmpeg", [
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-i",
      mediaPath(a.object_key),
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "64k",
      mediaPath(audio),
    ], mediaProcessingTimeout(info.duration));
  }
  return {
    ...info,
    proxy,
    poster,
    audio: info.hasAudio ? audio : null,
    frames,
  };
}
export function normalizeUtterances(
  raw: unknown,
  duration: number,
): Utterance[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((r: any) => {
      const start = Number(r.start_time) / 1000,
        end = Number(r.end_time) / 1000;
      if (
        typeof r.text !== "string" ||
        !r.text.trim() ||
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end <= start ||
        start >= duration
      )
        return [];
      const words = Array.isArray(r.words)
        ? r.words.flatMap((w: any) => {
            const a = Number(w.start_time) / 1000,
              b = Number(w.end_time) / 1000;
            return typeof w.text === "string" &&
              Number.isFinite(a) &&
              Number.isFinite(b) &&
              a >= start - 0.1 &&
              b > a &&
              a < end + 0.1
              ? [{ text: w.text, start: a, end: Math.min(b, duration) }]
              : [];
          })
        : [];
      return [{ text: r.text, start, end: Math.min(end, duration), words }];
    })
    .sort((a, b) => a.start - b.start);
}
export function parseSrt(text: string, duration: number): Utterance[] {
  const seconds = (s: string) => {
    const [h, m, rest] = s.replace(",", ".").split(":");
    return Number(h) * 3600 + Number(m) * 60 + Number(rest);
  };
  const list = text
    .replace(/\r/g, "")
    .trim()
    .split(/\n\s*\n/)
    .flatMap((block) => {
      const lines = block.split("\n"),
        line = lines.findIndex((l) => l.includes("-->"));
      if (line < 0) return [];
      const pair = lines[line].match(
        /(\d{2,}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2,}:\d{2}:\d{2}[,.]\d{3})/,
      );
      if (!pair) return [];
      const start = seconds(pair[1]),
        end = seconds(pair[2]),
        body = lines
          .slice(line + 1)
          .join(" ")
          .trim();
      if (!body || end <= start || start < 0 || end > duration + 0.5) return [];
      return [{ start, end: Math.min(duration, end), text: body }];
    });
  if (!list.length || list.length > 3000)
    throw new VideoError("字幕需要有效的 SRT 时间点，且不能超出视频时长");
  for (let i = 1; i < list.length; i++)
    if (list[i].start < list[i - 1].start)
      throw new VideoError("SRT 时间顺序不正确");
  return list;
}
export async function streamMedia(
  request: Request,
  key: string,
  type: string,
  name?: string,
) {
  const { parsedRange } = await import("../media-range");
  const { readMedia, mediaSize } = await import("../media");
  const { Readable } = await import("node:stream");
  let size: number;
  try {
    size = await mediaSize(key);
  } catch {
    return new Response(null, { status: 404 });
  }
  const range = parsedRange(request.headers.get("range"), size);
  if (range === "invalid")
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${size}` },
    });
  const headers = new Headers({
    "Content-Type": type,
    "Content-Length": String(range ? range.end - range.start + 1 : size),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (range)
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  if (name)
    headers.set(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    );
  return new Response(
    Readable.toWeb(readMedia(key, range?.start, range?.end)) as ReadableStream,
    { status: range ? 206 : 200, headers },
  );
}

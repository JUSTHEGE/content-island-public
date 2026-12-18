import { z } from "zod";
export { MAX_UPLOAD, CHUNK_BYTES, MAX_DURATION } from "./limits";
export const MAX_RENDER_SECONDS = 600;
export const idSchema = z.string().uuid();
export const roles = [
  "问题",
  "观点",
  "原因",
  "方法",
  "案例",
  "演示",
  "总结",
  "课程介绍",
  "行动引导",
  "其他",
] as const;
export type Word = { text: string; start: number; end: number };
export type Utterance = Word & { words?: Word[] };
export type Asset = {
  id: string;
  owner_id: string;
  name: string;
  object_key: string;
  bytes: number;
  received: number;
  status: string;
  stage: string;
  error: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  transcript: string;
  utterances: Utterance[];
  tags: Tag[];
  analysis: Record<string, unknown>;
  frames: { at: number; key: string }[];
  proxy_key: string | null;
  poster_key: string | null;
  audio_key: string | null;
  asr: Record<string, any>;
  take_group: string;
  camera: string;
  created_at: string;
  updated_at: string;
};
export type Tag = {
  name: string;
  dimension: "话题" | "受众" | "内容用途" | "画面" | "质量";
  source: "transcript" | "frame" | "manual";
  evidence: string;
  frame?: number;
};
export type Segment = {
  id: string;
  asset_id: string;
  start: number;
  end: number;
  text: string;
  role: string;
  summary: string;
  tags: string[];
};
export type Edit = {
  segmentId?: string;
  assetId: string;
  in: number;
  out: number;
  videoAssetId?: string;
  offset?: number;
  reason: string;
};
export const editSchema = z
  .object({
    segmentId: idSchema.optional(),
    assetId: idSchema,
    in: z.number().finite().min(0),
    out: z.number().finite().positive(),
    videoAssetId: idSchema.optional(),
    offset: z.number().finite().min(-300).max(300).default(0),
    reason: z.string().max(500).default("手动选段"),
  })
  .strict();
export const packagingSchema = z.object({
  aspect: z.enum(["9:16", "16:9", "1:1"]).default("9:16"),
  subtitle: z.enum(["clean", "emphasis", "bar", "none"]).default("clean"),
  titleStyle: z.enum(["top", "bar", "none"]).default("top"),
  title: z.string().max(48).default(""),
  resolution: z.enum(["720", "1080"]).default("720"),
  trimPauses: z.boolean().default(true),
});
export type Packaging = z.infer<typeof packagingSchema>;
export type Project = {
  id: string;
  owner_id: string;
  name: string;
  brief: string;
  target: number;
  asset_ids: string[];
  edits: Edit[];
  packaging: Packaging;
  status: string;
  warnings: string[];
  version: number;
  created_at: string;
  updated_at: string;
};
export type Job = {
  id: string;
  owner_id: string;
  kind: "mix-ingest" | "mix-plan" | "mix-render" | "mix-clean" | "ingest" | "plan" | "render" | "sync" | "collect" | "model-test";
  target_id: string;
  state: string;
  stage: string;
  progress: number;
  payload: Record<string, any>;
  result: Record<string, any>;
  error: string | null;
  created_at: string;
  updated_at: string;
};
export type Platform = "douyin" | "channels" | "xiaohongshu";
export const platforms: Record<
  Platform,
  { label: string; url: string; host: string; slot: number }
> = {
  douyin: {
    label: "抖音",
    url: "https://creator.douyin.com/",
    host: "creator.douyin.com",
    slot: 9,
  },
  channels: {
    label: "视频号",
    url: "https://channels.weixin.qq.com/platform",
    host: "channels.weixin.qq.com",
    slot: 10,
  },
  xiaohongshu: {
    label: "小红书",
    url: "https://creator.xiaohongshu.com/",
    host: "creator.xiaohongshu.com",
    slot: 11,
  },
};
export const platformSchema = z.enum(["douyin", "channels", "xiaohongshu"]);
export const endpointBase = "/api/video-workbench";
export class VideoError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "VIDEO_ERROR",
  ) {
    super(message);
  }
}

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { defaultPlacements, OPENING_VERSION } from "./placement";
import { z } from "zod";
import { mediaPath, safeUploadName } from "../media";
import { writeUploadChunk } from "../video-workbench/uploads";
import { VideoError } from "../video-workbench/types";
import { batchLock, reserveSpace, assertAutomationCleanupAllowed, addJob } from "./store";
import {
  MAX_FILES,
  MAX_BATCH_BYTES,
  MAX_FILE_BYTES,
  optionsSchema,
  countRange,
  PLACEMENT_VERSION,
  usableCandidate,
  placementKind,
  type Candidate,
} from "./rules";
export async function upload(owner: string, batch: string, raw: unknown) {
  const x = z
    .object({
      requestId: z.string().uuid(),
      name: z.string().min(1).max(240),
      bytes: z.number().int().positive().max(MAX_FILE_BYTES),
    })
    .strict()
    .parse(raw);
  return batchLock(owner, batch, async (c, b) => {
    if (b.state !== "uploading")
      throw new VideoError("此批次已开始混剪，请新建批次上传", 409);
    const existing = (
      await c.query(
        "SELECT a.* FROM vw_assets a JOIN mc_sources s ON s.asset_id=a.id WHERE a.id=$1 AND s.batch_id=$2",
        [x.requestId, batch],
      )
    ).rows[0];
    if (existing) {
      if (existing.bytes != x.bytes || existing.name !== safeUploadName(x.name))
        throw new VideoError("上传编号已使用", 409);
      return { id: existing.id, received: existing.received };
    }
    const count = (
      await c.query(
        "SELECT count(*) n,coalesce(sum(a.bytes),0) bytes FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1",
        [batch],
      )
    ).rows[0];
    if (
      Number(count.n) >= MAX_FILES ||
      Number(count.bytes) + x.bytes > MAX_BATCH_BYTES
    )
      throw new VideoError("每批最多 60 个文件、总计 3 GiB", 409);
    const ext = path.extname(x.name).toLowerCase();
    if (![".mp4", ".mov", ".mkv", ".webm", ".m4v"].includes(ext))
      throw new VideoError("请选择 MP4、MOV、MKV 或 WebM");
    await reserveSpace(c, x.bytes);
    await c.query(
      "INSERT INTO vw_assets(id,owner_id,name,object_key,bytes) VALUES($1,$2,$3,$4,$5)",
      [
        x.requestId,
        owner,
        safeUploadName(x.name),
        `video-workbench/${x.requestId}/original${ext}`,
        x.bytes,
      ],
    );
    await c.query("INSERT INTO mc_sources(asset_id,batch_id) VALUES($1,$2)", [
      x.requestId,
      batch,
    ]);
    return { id: x.requestId, received: 0 };
  });
}
export async function chunk(
  owner: string,
  batch: string,
  id: string,
  offset: number,
  body: Buffer,
) {
  return batchLock(owner, batch, async (c, b) => {
    if (
      b.state !== "uploading" ||
      !(
        await c.query(
          "SELECT 1 FROM mc_sources WHERE batch_id=$1 AND asset_id=$2",
          [batch, id],
        )
      ).rowCount
    )
      throw new VideoError("上传不可用", 409);
    return writeUploadChunk(c, owner, id, offset, body);
  });
}
export async function complete(owner: string, batch: string, id: string) {
  return batchLock(owner, batch, async (c, b) => {
    const a = (
      await c.query(
        "SELECT a.* FROM vw_assets a JOIN mc_sources s ON s.asset_id=a.id WHERE s.batch_id=$1 AND a.id=$2 FOR UPDATE OF a",
        [batch, id],
      )
    ).rows[0];
    if (!a || b.state !== "uploading")
      throw new VideoError("素材不存在或批次已关闭", 409);
    if (a.status !== "uploading") return { id, status: a.status };
    if (
      Number(a.received) !== Number(a.bytes) ||
      (await fs.stat(mediaPath(a.object_key))).size !== Number(a.bytes)
    )
      throw new VideoError("文件尚未上传完整", 409);
    await c.query(
      "UPDATE vw_assets SET status='queued',stage='等待识别',updated_at=now() WHERE id=$1",
      [id],
    );
    return addJob(c, owner, batch, "mix-ingest", id);
  });
}
export async function start(owner: string, batch: string, raw: unknown) {
  const x = optionsSchema.parse(raw);
  return batchLock(owner, batch, async (c, b) => {
    if (
      b.state !== "uploading" &&
      !(
        b.state === "planning" &&
        !(
          await c.query(
            "SELECT 1 FROM vw_jobs WHERE payload->>'batchId'=$1 AND state IN ('queued','running','waiting')",
            [batch],
          )
        ).rowCount &&
        !(await c.query("SELECT 1 FROM mc_outputs WHERE batch_id=$1", [batch]))
          .rowCount
      )
    )
      throw new VideoError("此批次已提交，请查看现有任务", 409);
    const sources = (
      await c.query(
        "SELECT a.status,s.duplicate,a.analysis FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1",
        [batch],
      )
    ).rows;
    if (
      sources.some((s) =>
        ["uploading", "queued", "processing"].includes(s.status),
      )
    )
      throw new VideoError("请等待上传和识别完成", 409);
    const n = sources.filter(
        (s) =>
          s.status === "ready" &&
          !s.duplicate &&
          (s.analysis.mixCandidates || []).some(usableCandidate),
      ).length,
      r = countRange(n);
    if (!r.max || x.count < r.min || x.count > r.max)
      throw new VideoError(`有效素材 ${n} 条，可生成 ${r.min}–${r.max} 条`);
    await reserveSpace(c, 0);
    await c.query(
      "UPDATE mc_batches SET state='planning',options=$2,updated_at=now() WHERE id=$1",
      [batch, JSON.stringify(x)],
    );
    await reserveSpace(c, 0);
    return addJob(
      c,
      owner,
      batch,
      "mix-plan",
      batch,
      {},
      "mix-plan:" + batch + ":" + JSON.stringify(x),
    );
  });
}
// The marker is explicit authorization to inspect this source's opening.
// Batch locks serialize it with start/cleanup; a running ingest cannot be changed.
export async function markPreroll(
  owner: string,
  batch: string,
  id: string,
  raw: unknown,
) {
  const x = z.object({ marked: z.boolean() }).strict().parse(raw);
  return batchLock(owner, batch, async (c, b) => {
    if (
      b.state !== "uploading" ||
      (await c.query("SELECT 1 FROM mc_outputs WHERE batch_id=$1", [batch]))
        .rowCount
    )
      throw new VideoError("请在生成前标记素材", 409);
    const row = (
      await c.query(
        "SELECT a.*,s.has_preroll,s.duplicate FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1 AND a.id=$2 FOR UPDATE OF a,s",
        [batch, id],
      )
    ).rows[0];
    if (!row || row.duplicate || row.status === "ignored")
      throw new VideoError("素材不存在或已忽略", 404);
    if (row.has_preroll === x.marked) return { ok: true };
    if (
      row.status === "processing" ||
      (
        await c.query(
          "SELECT 1 FROM vw_jobs WHERE target_id=$1 AND state='running'",
          [id],
        )
      ).rowCount
    )
      throw new VideoError("此素材正在处理，请完成后再标记", 409);
    await c.query("UPDATE mc_sources SET has_preroll=$2 WHERE asset_id=$1", [
      id,
      x.marked,
    ]);
    if (row.status === "ready") {
      if (x.marked) {
        await c.query(
          "UPDATE vw_assets SET status='queued',stage='等待识别开头' WHERE id=$1",
          [id],
        );
        await reserveSpace(c, 0);
        // New job, same content-addressed model receipt: repeated toggles reuse results.
        await addJob(
          c,
          owner,
          batch,
          "mix-ingest",
          id,
          {},
          "mix-opening:" + id + ":" + randomUUID(),
        );
      } else {
        const base =
          row.analysis.mixBaseCandidates || row.analysis.mixCandidates || [];
        await c.query(
          "UPDATE vw_assets SET analysis=$2,stage='可用于混剪' WHERE id=$1",
          [
            id,
            JSON.stringify({
              ...row.analysis,
              mixCandidates: defaultPlacements(base, row.duration),
            }),
          ],
        );
      }
    }
    return { ok: true };
  });
}
export async function setPlacement(
  owner: string,
  batch: string,
  id: string,
  raw: unknown,
) {
  const x = z
    .object({
      segmentId: z.string().max(100),
      kind: z.enum(["opening", "body", "exclude"]),
    })
    .strict()
    .parse(raw);
  return batchLock(owner, batch, async (c, b) => {
    if (
      !["uploading", "planning"].includes(b.state) ||
      (await c.query("SELECT 1 FROM mc_outputs WHERE batch_id=$1", [batch]))
        .rowCount ||
      (
        await c.query(
          "SELECT 1 FROM vw_jobs WHERE payload->>'batchId'=$1 AND state IN ('queued','running','waiting')",
          [batch],
        )
      ).rowCount
    )
      throw new VideoError("请在任务结束且生成成片前修改片段用途", 409);
    const row = (
      await c.query(
        "SELECT a.analysis,s.cache_id FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1 AND a.id=$2 AND a.status='ready' AND NOT s.duplicate FOR UPDATE OF a",
        [batch, id],
      )
    ).rows[0];
    const candidates = row?.analysis.mixCandidates as Candidate[] | undefined;
    const index = candidates?.findIndex((v) => v.id === x.segmentId) ?? -1;
    if (!candidates || index < 0) throw new VideoError("片段不存在", 404);
    const placement = {
      kind: x.kind,
      by: "manual",
      reason: "已由本人预览确认",
      version: PLACEMENT_VERSION,
    };
    candidates[index].placement = placement as Candidate["placement"];
    await c.query("UPDATE vw_assets SET analysis=$2,stage=$3 WHERE id=$1", [
      id,
      JSON.stringify({ ...row.analysis, mixCandidates: candidates }),
      candidates.some((v) => placementKind(v) === "review")
        ? "画面用途待确认"
        : "可用于混剪",
    ]);
    // Corrections belong to this exact cached opening result, not unmarked sources.
    await c.query(
      "UPDATE mc_cache SET data=jsonb_set(data,'{openingDetection,manual}',$2::jsonb) WHERE id=$1 AND data->'openingDetection'->>'version'=$3",
      [
        row.cache_id,
        JSON.stringify(
          Object.fromEntries(
            candidates
              .filter((v) => v.placement?.by === "manual")
              .map((v) => [v.id, v.placement]),
          ),
        ),
        OPENING_VERSION,
      ],
    );
    return { ok: true };
  });
}
export async function review(
  owner: string,
  batch: string,
  id: string,
  approved: boolean,
) {
  return batchLock(owner, batch, async (c, b) => {
    if (["cleaning", "cleaned"].includes(b.state))
      throw new VideoError("批次已进入清理", 409);
    const found = (
      await c.query(
        "SELECT 1 FROM mc_outputs m JOIN vw_outputs o ON o.project_id=m.project_id AND o.project_version=m.version WHERE m.batch_id=$1 AND m.project_id=$2",
        [batch, id],
      )
    ).rowCount;
    if (!found) throw new VideoError("成片尚未完成", 409);
    await c.query(
      "UPDATE mc_outputs SET approved=$3 WHERE batch_id=$1 AND project_id=$2",
      [batch, id, approved],
    );
    return { ok: true };
  });
}
export async function retry(owner: string, batch: string, id: string) {
  return batchLock(owner, batch, async (c, b) => {
    if (b.state === "cleaned") throw new VideoError("批次已清理", 409);
    const j = (
      await c.query(
        "SELECT * FROM vw_jobs WHERE id=$1 AND owner_id=$2 AND payload->>'batchId'=$3 FOR UPDATE",
        [id, owner, batch],
      )
    ).rows[0];
    if (!j || j.state !== "failed")
      throw new VideoError("只能继续失败的原任务", 409);
    await c.query(
      "UPDATE vw_jobs SET state='queued',stage='继续原任务',error=null,run_after=now(),updated_at=now() WHERE id=$1",
      [id],
    );
    if (j.kind === "mix-ingest")
      await c.query(
        "UPDATE vw_assets SET status='queued',error=null WHERE id=$1",
        [j.target_id],
      );
    return { ok: true };
  });
}
export async function clean(owner: string, batch: string, raw: unknown) {
  const x = z
    .object({
      confirmed: z.literal(true),
      retention: z.enum(["transcript", "none"]),
      discard: z.boolean().default(false),
    })
    .strict()
    .parse(raw);
  return batchLock(owner, batch, async (c, b) => {
    if (["cleaning", "cleaned"].includes(b.state)) return { state: b.state };
    await assertAutomationCleanupAllowed(c, b);
    if (
      (
        await c.query(
          "SELECT 1 FROM vw_jobs WHERE payload->>'batchId'=$1 AND state IN ('queued','waiting','running')",
          [batch],
        )
      ).rowCount
    )
      throw new VideoError("仍有任务执行，请等待结束后清理", 409);
    if (
      (
        await c.query(
          "SELECT 1 FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1 AND a.asr->>'state'='submitted' AND (a.asr->>'expires')::bigint>extract(epoch from now())",
          [batch],
        )
      ).rowCount
    )
      throw new VideoError(
        "语音识别原请求仍待核对，暂不能删除它使用的音频",
        409,
      );
    if (!x.discard) {
      const rows = (
        await c.query(
          "SELECT m.approved,o.id FROM mc_outputs m LEFT JOIN vw_outputs o ON o.project_id=m.project_id AND o.project_version=m.version WHERE m.batch_id=$1",
          [batch],
        )
      ).rows;
      if (!rows.length || rows.some((r) => !r.approved || !r.id))
        throw new VideoError("请先验收全部成片，或选择放弃批次", 409);
    }
    if (
      (
        await c.query(
          "SELECT 1 FROM mc_downloads WHERE batch_id=$1 AND expires_at>now()",
          [batch],
        )
      ).rowCount
    )
      throw new VideoError("正在预览或下载，请结束后再清理", 409);
    await c.query(
      "UPDATE mc_batches SET state='cleaning',retention=$2,updated_at=now() WHERE id=$1",
      [batch, x.retention],
    );
    return addJob(c, owner, batch, "mix-clean", batch);
  });
}
export async function ignoreSource(owner: string, batch: string, id: string) {
  return batchLock(owner, batch, async (c, b) => {
    if (b.state !== "uploading")
      throw new VideoError("混剪开始后不能忽略素材", 409);
    if (
      (
        await c.query(
          "SELECT 1 FROM vw_jobs WHERE target_id=$1 AND state IN ('queued','running','waiting')",
          [id],
        )
      ).rowCount
    )
      throw new VideoError("请等待此素材识别结束", 409);
    const found = await c.query(
      "UPDATE mc_sources SET duplicate=true WHERE batch_id=$1 AND asset_id=$2 RETURNING asset_id",
      [batch, id],
    );
    if (!found.rowCount) throw new VideoError("素材不存在", 404);
    await c.query(
      "UPDATE vw_assets SET status='ignored',stage='已忽略，完成批次时清理' WHERE id=$1",
      [id],
    );
    return { ok: true };
  });
}
export async function adjust(
  owner: string,
  batch: string,
  id: string,
  raw: unknown,
) {
  const x = z
    .object({
      index: z.number().int().min(0).max(5),
      start: z.number().finite().min(0),
      end: z.number().finite().positive(),
    })
    .strict()
    .parse(raw);
  const { validateCuts } = await import("./rules");
  return batchLock(owner, batch, async (c, b) => {
    if (
      ["cleaning", "cleaned"].includes(b.state) ||
      (
        await c.query(
          "SELECT 1 FROM vw_jobs WHERE payload->>'batchId'=$1 AND state IN ('queued','running','waiting')",
          [batch],
        )
      ).rowCount
    )
      throw new VideoError("请等待当前任务结束再调整", 409);
    const row = (
      await c.query(
        "SELECT * FROM mc_outputs WHERE batch_id=$1 AND project_id=$2 FOR UPDATE",
        [batch, id],
      )
    ).rows[0];
    const cut = row?.plan as import("./rules").Cut | undefined,
      clip = cut?.clips[x.index];
    if (!cut || !clip) throw new VideoError("片段不存在", 404);
    const a = (
      await c.query(
        "SELECT duration,utterances FROM vw_assets WHERE id=$1 AND owner_id=$2",
        [clip.assetId, owner],
      )
    ).rows[0];
    if (
      !a ||
      x.end > a.duration ||
      x.end <= x.start ||
      Math.abs(x.start - clip.start) > 0.5 ||
      Math.abs(x.end - clip.end) > 0.5
    )
      throw new VideoError("每次微调最多 0.5 秒，且不能超出原片");
    if (
      x.start < (clip.visualStart ?? clip.start) ||
      x.end > (clip.visualEnd ?? clip.end)
    )
      throw new VideoError("不能超出已核对画面的范围，以免混入相邻前贴");
    const words = a.utterances.flatMap((u: any) =>
      u.words?.length ? u.words : [u],
    );
    const inside = words.filter(
      (w: any) => w.start >= clip.start - 0.01 && w.end <= clip.end + 0.01,
    );
    if (
      !inside.length ||
      x.start > inside[0].start ||
      x.end < inside.at(-1).end ||
      words.some(
        (w: any) =>
          (x.start > w.start + 0.005 && x.start < w.end - 0.005) ||
          (x.end > w.start + 0.005 && x.end < w.end - 0.005),
      )
    )
      throw new VideoError("此切点会截断原话，请保留完整发音");
    clip.start = x.start;
    clip.end = x.end;
    const others = (
      await c.query(
        "SELECT plan FROM mc_outputs WHERE batch_id=$1 AND project_id<>$2",
        [batch, id],
      )
    ).rows.map((r) => r.plan);
    const all = [cut, ...others],
      sources = (
        await c.query(
          "SELECT count(*) n FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id WHERE s.batch_id=$1 AND a.status='ready' AND NOT s.duplicate AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(a.analysis->'mixCandidates','[]')) c WHERE c->'placement'->>'kind' IN ('opening','body') AND c->'placement'->>'version'='visual-placement-v1')",
          [batch],
        )
      ).rows[0].n;
    const check = all.map((v, i) => ({
      ...v,
      clips: v.clips.map((s: any) => ({ ...s, id: i + ":" + s.id })),
    }));
    validateCuts(
      {
        videos: check.map((v) => ({
          title: v.title,
          segmentIds: v.clips.map((s: any) => s.id),
        })),
      },
      check.flatMap((v) => v.clips),
      { ...b.options, count: all.length },
      Number(sources),
    );
    const version = Number(row.version) + 1;
    await c.query(
      "UPDATE mc_outputs SET plan=$2,approved=false,version=$3 WHERE project_id=$1",
      [id, JSON.stringify(cut), version],
    );
    await c.query(
      "UPDATE vw_projects SET edits=$2,version=$3,status='rendering' WHERE id=$1",
      [
        id,
        JSON.stringify(
          cut.clips.map((s) => ({
            assetId: s.assetId,
            in: s.start,
            out: s.end,
            reason: s.text,
          })),
        ),
        version,
      ],
    );
    const p = (await c.query("SELECT * FROM vw_projects WHERE id=$1", [id]))
      .rows[0];
    await c.query("UPDATE mc_batches SET state='rendering' WHERE id=$1", [
      batch,
    ]);
    await reserveSpace(c, 0);
    return addJob(
      c,
      owner,
      batch,
      "mix-render",
      id,
      { snapshot: p, mixcut: true },
      "mix-render:" + id + ":" + version,
    );
  });
}

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { PoolClient } from "pg";
import { getDb } from "../db";
import { mediaPath } from "../media";
import { initVideoWorkbench } from "../video-workbench/store";
import { VideoError } from "../video-workbench/types";
import { createSchema, MAX_BATCH_BYTES } from "./rules";
let ready: Promise<void> | undefined;
export const mixDepartment = () =>
  process.env.MIXCUT_DEPARTMENT_ID ||
  process.env.DIGITAL_HUMAN_DEPARTMENT_ID ||
  "";
export async function canUseMixcut(owner: string) {
  if (process.env.MIXCUT_ENABLED !== "true" || !mixDepartment()) return false;
  return !!(
    await getDb().query(
      "SELECT 1 FROM department_memberships WHERE user_id=$1 AND department_id=$2",
      [owner, mixDepartment()],
    )
  ).rowCount;
}
export async function initMixcut() {
  return (ready ??= (async () => {
    await initVideoWorkbench();
    const c = await getDb().connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(775180)");
      await c.query(`
 CREATE TABLE IF NOT EXISTS mc_batches(id uuid PRIMARY KEY,owner_id uuid NOT NULL REFERENCES users(id),department_id uuid NOT NULL REFERENCES departments(id),name text NOT NULL,brief text NOT NULL DEFAULT '',retention text NOT NULL CHECK(retention IN ('transcript','none')),state text NOT NULL DEFAULT 'uploading',options jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),cleaned_at timestamptz);
 CREATE TABLE IF NOT EXISTS mc_cache(id uuid PRIMARY KEY,owner_id uuid NOT NULL REFERENCES users(id),department_id uuid NOT NULL REFERENCES departments(id),sha256 text NOT NULL,version text NOT NULL,canonical_id uuid NOT NULL REFERENCES vw_assets(id),name text NOT NULL,duration double precision,state text NOT NULL DEFAULT 'processing',data jsonb NOT NULL DEFAULT '{}',UNIQUE(owner_id,department_id,sha256,version));
 CREATE TABLE IF NOT EXISTS mc_sources(asset_id uuid PRIMARY KEY REFERENCES vw_assets(id),batch_id uuid NOT NULL REFERENCES mc_batches(id),cache_id uuid REFERENCES mc_cache(id),sha256 text,retained boolean NOT NULL DEFAULT true,duplicate boolean NOT NULL DEFAULT false);
 ALTER TABLE mc_sources ADD COLUMN IF NOT EXISTS has_preroll boolean NOT NULL DEFAULT false;
 ALTER TABLE mc_batches ADD COLUMN IF NOT EXISTS source_flow text NOT NULL DEFAULT 'manual';
 CREATE INDEX IF NOT EXISTS mc_sources_batch ON mc_sources(batch_id);
 CREATE TABLE IF NOT EXISTS mc_outputs(project_id uuid PRIMARY KEY REFERENCES vw_projects(id),batch_id uuid NOT NULL REFERENCES mc_batches(id),plan jsonb NOT NULL,approved boolean NOT NULL DEFAULT false,version integer NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS mc_calls(batch_id uuid NOT NULL REFERENCES mc_batches(id),call_id uuid NOT NULL REFERENCES vw_model_calls(id),PRIMARY KEY(batch_id,call_id));
 CREATE TABLE IF NOT EXISTS mc_downloads(id uuid PRIMARY KEY,batch_id uuid NOT NULL REFERENCES mc_batches(id),expires_at timestamptz NOT NULL);
 `);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  })().catch((e) => {
    ready = undefined;
    throw e;
  }));
}
export async function batchLock<T>(
  owner: string,
  id: string,
  fn: (c: PoolClient, b: any) => Promise<T>,
) {
  await initMixcut();
  if (!(await canUseMixcut(owner)))
    throw new VideoError("自动混剪仅限已授权部门成员使用", 403);
  const c = await getDb().connect();
  try {
    await c.query("BEGIN");
    const b = (
      await c.query(
        "SELECT * FROM mc_batches WHERE id=$1 AND owner_id=$2 AND department_id=$3 FOR UPDATE",
        [id, owner, mixDepartment()],
      )
    ).rows[0];
    if (!b) throw new VideoError("批次不存在", 404);
    const v = await fn(c, b);
    await c.query("COMMIT");
    return v;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function assertAutomationCleanupAllowed(c: PoolClient, batch: { id: string; source_flow: string }) {
  if (batch.source_flow !== "sucai") return;
  const { rows } = await c.query(
    `SELECT state, EXISTS (
       SELECT 1 FROM sa_returns t WHERE t.run_id = r.id AND t.phase <> 'returned'
     ) AS has_open_return FROM sa_runs r WHERE id = $1 FOR UPDATE OF r`,
    [batch.id],
  );
  const run = rows[0];
  if (!run || !["returned", "needs_review"].includes(run.state) || run.has_open_return)
    throw new VideoError("此批次仍有自动任务或待核对的回传成片，请完成原站核验后再清理", 409);
}

export async function createBatch(owner: string, raw: unknown, sourceFlow = "manual") {
  if (!["manual", "sucai"].includes(sourceFlow)) throw new VideoError("批次来源不正确");
  const x = createSchema.parse(raw);
  await initMixcut();
  if (!(await canUseMixcut(owner)))
    throw new VideoError("无权使用自动混剪", 403);
  const c = await getDb().connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,775181))", [
      owner,
    ]);
    const old = (
      await c.query("SELECT * FROM mc_batches WHERE id=$1", [x.requestId])
    ).rows[0];
    if (old) {
      if (
        old.owner_id !== owner ||
        old.department_id !== mixDepartment() ||
        old.name !== x.name ||
        old.brief !== x.brief ||
        old.retention !== x.retention || old.source_flow !== sourceFlow
      )
        throw new VideoError("请求编号已使用", 409);
      await c.query("COMMIT");
      return old;
    }
    if (
      Number(
        (
          await c.query(
            "SELECT count(*) n FROM mc_batches WHERE owner_id=$1 AND source_flow=$2 AND state<>'cleaned' AND ($2='manual' OR state NOT IN ('review','complete'))",
            [owner,sourceFlow],
          )
        ).rows[0].n,
      ) >= 5
    )
      throw new VideoError("请先完成并清理已有批次，最多同时保留五批", 409);
    const b = (
      await c.query(
        "INSERT INTO mc_batches(id,owner_id,department_id,name,brief,retention,source_flow) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [x.requestId, owner, mixDepartment(), x.name, x.brief, x.retention,sourceFlow],
      )
    ).rows[0];
    await c.query("COMMIT");
    return b;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function reserveSpace(c: PoolClient, additional: number) {
  // Shared reservation prevents multiple upload requests passing the same free-space check.
  await c.query("SELECT pg_advisory_xact_lock(775182)");
  await fs.mkdir(mediaPath("mixcut"), { recursive: true });
  const s = await fs.statfs(mediaPath("mixcut"));
  const reserved = Number(
    (
      await c.query(
        `SELECT coalesce(sum(greatest(a.bytes*5,coalesce(a.duration,0)*600000)-a.received),0) n
         FROM mc_sources s JOIN mc_batches b ON b.id=s.batch_id JOIN vw_assets a ON a.id=s.asset_id
         WHERE b.state NOT IN ('cleaned','cleaning') AND a.status NOT IN ('ready','duplicate','ignored')`,
      )
    ).rows[0].n,
  );
  const outputReserve = Number(
    (
      await c.query(
        `SELECT coalesce(sum(
           CASE WHEN b.state='planning' THEN (b.options->>'count')::numeric ELSE (
             SELECT count(*) FROM mc_outputs m WHERE m.batch_id=b.id AND NOT EXISTS (
               SELECT 1 FROM vw_outputs v WHERE v.project_id=m.project_id AND v.project_version=m.version
             )
           ) END * (b.options->>'target')::numeric * 1.22 * 1000000 * 3
         ),0) n FROM mc_batches b WHERE b.state IN ('planning','rendering')`,
      )
    ).rows[0].n,
  );
  const floor = Number(process.env.MIXCUT_FREE_RESERVE_BYTES || 10 * 1024 ** 3);
  if (s.bavail * s.bsize < floor + reserved + outputReserve + additional * 5)
    throw new VideoError("可用空间不足，请先下载并清理已有批次", 409);
}
export async function addJob(
  c: PoolClient,
  owner: string,
  batch: string,
  kind: string,
  target: string,
  payload: object = {},
  dedupe = kind + ":" + target,
) {
  return (
    await c.query(
      "INSERT INTO vw_jobs(id,owner_id,kind,target_id,payload,dedupe_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO UPDATE SET dedupe_key=EXCLUDED.dedupe_key RETURNING *",
      [
        randomUUID(),
        owner,
        kind,
        target,
        JSON.stringify({ ...payload, batchId: batch }),
        dedupe,
      ],
    )
  ).rows[0];
}
export async function snapshot(owner: string, id?: string) {
  await initMixcut();
  if (!(await canUseMixcut(owner)))
    throw new VideoError("无权使用自动混剪", 403);
  const db = getDb(),
    batches = (
      await db.query(
        "SELECT * FROM mc_batches WHERE owner_id=$1 AND department_id=$2 ORDER BY created_at DESC LIMIT 100",
        [owner, mixDepartment()],
      )
    ).rows;
  const b = id ? batches.find((b) => b.id === id) || (await db.query(
    "SELECT * FROM mc_batches WHERE id=$1 AND owner_id=$2 AND department_id=$3", [id, owner, mixDepartment()]
  )).rows[0] : batches[0];
  if (b && !batches.some(item => item.id === b.id)) batches.push(b);
  if (id && !b) throw new VideoError("批次不存在", 404);
  if (!b) return { batches, batch: null, sources: [], outputs: [], jobs: [] };
  const sources = (
    await db.query(
      `SELECT a.id,a.name,a.bytes,a.received,a.status,a.stage,a.error,a.duration,s.duplicate,s.has_preroll,s.cache_id IS NOT NULL AND a.asr->>'state'='cached' cached,coalesce(c.data->>'text',a.transcript) transcript,coalesce(a.analysis->'mixCandidates','[]') candidates FROM mc_sources s JOIN vw_assets a ON a.id=s.asset_id LEFT JOIN mc_cache c ON c.id=s.cache_id WHERE s.batch_id=$1 ORDER BY a.created_at`,
      [b.id],
    )
  ).rows;
  const outputs = (
    await db.query(
      `SELECT m.project_id id,p.name,m.plan,m.approved,m.version,o.id output_id,o.duration,o.bytes FROM mc_outputs m JOIN vw_projects p ON p.id=m.project_id LEFT JOIN vw_outputs o ON o.project_id=p.id AND o.project_version=m.version WHERE m.batch_id=$1 ORDER BY p.created_at,p.id`,
      [b.id],
    )
  ).rows;
  const jobs = (
    await db.query(
      "SELECT id,kind,target_id,state,stage,progress,error,updated_at FROM vw_jobs WHERE payload->>'batchId'=$1 ORDER BY created_at DESC LIMIT 200",
      [b.id],
    )
  ).rows;
  return {
    batches,
    batch: b,
    sources,
    outputs,
    jobs,
    limits: { batchBytes: MAX_BATCH_BYTES },
  };
}

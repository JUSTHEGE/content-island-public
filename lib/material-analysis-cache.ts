import { createHash } from "node:crypto";
import { ensureSchema, getDb } from "@/lib/db";
import { releaseLockedClient } from "./db-lock";
import type { ModelProfile } from "@/lib/models";
import { generateMaterialAnalysis, MATERIAL_ANALYSIS_VERSION, parseMaterialAnalysis } from "@/lib/material-analysis";

export function normalizeScoringTranscript(transcript: string) {
  // Only normalize transport-level line endings and outer whitespace. Do not
  // erase punctuation/numbers/inner spaces which may change the meaning.
  return transcript.replace(/\r\n?/g, "\n").trim();
}

export function scoringFingerprint(transcript: string, version = MATERIAL_ANALYSIS_VERSION) {
  return createHash("sha256").update(JSON.stringify([version, normalizeScoringTranscript(transcript)])).digest("hex");
}

export class MaterialAnalysisNeedsReview extends Error {
  constructor() { super("上次素材分析已进入模型提交阶段，结果待核对。请核对供应商记录后再手动分析。"); }
}

export async function analyzeMaterial(model: ModelProfile, _title: string, transcript: string, dispatch?: {jobId: string; materialId: string}) {
  const normalized = normalizeScoringTranscript(transcript);
  if (!normalized) throw new Error("EMPTY_SCORING_TRANSCRIPT");
  await ensureSchema();
  const fingerprint = scoringFingerprint(normalized);
  const lockId = BigInt.asIntN(64, BigInt(`0x${fingerprint.slice(0, 16)}`)).toString();
  const client = await getDb().connect();
  try {
    // Session lock spans generation, including across app/worker processes.
    // A duplicate waits, then reads the winner; it never makes a second call.
    await client.query("SELECT pg_advisory_lock($1::bigint)", [lockId]);
    const cached = await client.query(
      "SELECT analysis,analysis_model FROM material_analysis_cache WHERE rubric_version=$1 AND fingerprint=$2",
      [MATERIAL_ANALYSIS_VERSION, fingerprint],
    );
    if (cached.rows[0]) {
      return { ...parseMaterialAnalysis(cached.rows[0].analysis), analysisModel: cached.rows[0].analysis_model as string, scoringFingerprint: fingerprint };
    }
    if (dispatch) {
      if (!process.env[model.apiKeyEnv]) throw new Error("素材分析模型凭据未配置");
      const claim = await client.query(
        "INSERT INTO material_analysis_dispatches(job_id,material_id) VALUES($1,$2) ON CONFLICT(job_id) DO NOTHING",
        [dispatch.jobId, dispatch.materialId],
      );
      if (!claim.rowCount) throw new MaterialAnalysisNeedsReview();
    }
    const analysis = await generateMaterialAnalysis(model, "", normalized).catch(error => {
      if (dispatch) throw new MaterialAnalysisNeedsReview();
      throw error;
    });
    await client.query(
      "INSERT INTO material_analysis_cache(rubric_version,fingerprint,analysis,analysis_model) VALUES($1,$2,$3::jsonb,$4)",
      [MATERIAL_ANALYSIS_VERSION, fingerprint, JSON.stringify(analysis), model.model],
    );
    return { ...analysis, analysisModel: model.model, scoringFingerprint: fingerprint };
  } finally {
    await releaseLockedClient(client, "SELECT pg_advisory_unlock($1::bigint)", [lockId]);
  }
}

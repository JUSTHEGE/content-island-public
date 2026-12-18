import { query } from "@/lib/db";

const columns = `id, material_id AS "materialId", profile_id AS "profileId",
  source_title AS "sourceTitle", profile_name AS "profileName", provider_label AS provider,
  model_label AS model, title, rewrite_type AS "rewriteType", rewrite_kind AS "rewriteKind",
  checks, created_at AS "createdAt"`;
const pageSize = 30;

export async function readRewritePage(departmentId: string, params: URLSearchParams) {
  const values = [departmentId];
  const conditions = ["department_id=$1"];
  for (const [parameter, column] of [["model", "model_label"], ["profile", "profile_name"], ["type", "rewrite_type"]]) {
    const value = params.get(parameter);
    if (value) {
      values.push(value);
      conditions.push(`${column}=$${values.length}`);
    }
  }
  const where = conditions.join(" AND ");
  const requested = Number(params.get("page"));
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const summary = await query<{ total: number; matched: number; models: string[]; profiles: string[] }>(
    `SELECT count(*)::int AS total, (count(*) FILTER (WHERE ${where}))::int AS matched,
       coalesce(array_agg(DISTINCT model_label ORDER BY model_label) FILTER (WHERE model_label <> ''), '{}') AS models,
       coalesce(array_agg(DISTINCT profile_name ORDER BY profile_name) FILTER (WHERE profile_name <> ''), '{}') AS profiles
     FROM rewrite_records WHERE department_id=$1`, values,
  );
  const stats = summary.rows[0];
  const currentPage = Math.min(page, Math.max(1, Math.ceil(stats.matched / pageSize)));
  const result = await query(
    `SELECT ${columns}, left(script, 180) AS preview FROM rewrite_records
     WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${pageSize} OFFSET $${values.length + 1}`,
    [...values, (currentPage - 1) * pageSize],
  );
  return { ...stats, rewrites: result.rows, page: currentPage, pageSize };
}

export async function readRewriteDetail(id: string, departmentId: string) {
  const result = await query(`SELECT ${columns}, script FROM rewrite_records WHERE id=$1 AND department_id=$2`, [id, departmentId]);
  return result.rows[0];
}

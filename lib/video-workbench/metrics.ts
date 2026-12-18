import { createHash, randomUUID } from "node:crypto";
import { getDb } from "../db";
import { VideoError, type Platform } from "./types";
export type Metrics = {
  views: number | null;
  likes: number | null;
  comments: number | null;
  favorites: number | null;
  shares: number | null;
};
export function metricNumber(value: unknown): number | null {
  if (
    value === null ||
    value === undefined ||
    String(value).trim() === "" ||
    ["—", "-", "--", "暂无"].includes(String(value).trim())
  )
    return null;
  const t = String(value).replace(/[,，\s]/g, "");
  const m = t.match(/^(\d+(?:\.\d+)?)(万|亿|[kKmM])?$/);
  if (!m) return null;
  const scale =
    m[2] === "万"
      ? 10000
      : m[2] === "亿"
        ? 1e8
        : /k/i.test(m[2] || "")
          ? 1000
          : /m/i.test(m[2] || "")
            ? 1e6
            : 1;
  return Math.round(Number(m[1]) * scale);
}
export function externalId(platform: Platform, url: string) {
  try {
    const u = new URL(url);
    if (platform === "douyin" && /(^|\.)douyin\.com$/.test(u.hostname))
      return (
        u.pathname.match(/\/(?:video|note)\/(\d+)/)?.[1] ||
        u.searchParams.get("item_id") ||
        u.searchParams.get("modal_id")
      );
    if (
      platform === "xiaohongshu" &&
      /(^|\.)xiaohongshu\.com$/.test(u.hostname)
    )
      return (
        u.pathname.match(
          /\/(?:explore|discovery\/item|note)\/([a-f0-9]{24})/i,
        )?.[1] || u.searchParams.get("note_id")
      );
    if (platform === "channels" && /(^|\.)weixin\.qq\.com$/.test(u.hostname))
      return (
        u.searchParams.get("objectId") ||
        u.searchParams.get("feed_id") ||
        u.searchParams.get("object_id")
      );
  } catch {}
  return null;
}
export function csvRows(text: string) {
  const out: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" && !quoted) {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((x) => x.trim())) out.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (quoted) throw new VideoError("CSV 引号未闭合");
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    out.push(row);
  }
  return out;
}
export function parseMetricsCsv(text: string, platform: Platform) {
  const rows = csvRows(text.replace(/^\uFEFF/, ""));
  if (rows.length < 2 || rows.length > 2001)
    throw new VideoError("CSV 需要表头及 1–2000 条数据");
  const headers = rows[0].map((x) => x.trim());
  const read = (row: string[], names: string[]) => {
    const i = headers.findIndex((h) => names.includes(h));
    return i >= 0 ? row[i] || "" : "";
  };
  const idNames = [
    "作品ID",
    "作品 ID",
    "视频ID",
    "笔记ID",
    "external_id",
    "视频id",
    "笔记id",
  ];
  if (
    !headers.some((h) => idNames.includes(h)) &&
    !headers.some((h) =>
      ["作品链接", "视频链接", "笔记链接", "url"].includes(h),
    )
  )
    throw new VideoError("CSV 需要作品ID或作品链接列，不能按标题猜测归属");
  return rows.slice(1).map((row, i) => {
    const url = read(row, ["作品链接", "视频链接", "笔记链接", "url"]),
      id = read(row, idNames) || externalId(platform, url);
    if (!id || !/^[\w=-]{3,180}$/.test(id))
      throw new VideoError(`CSV 第 ${i + 2} 行缺少有效作品 ID`);
    const metrics: Metrics = {
      views: metricNumber(
        read(
          row,
          platform === "xiaohongshu"
            ? ["阅读量", "观看量", "views"]
            : ["播放量", "播放次数", "views"],
        ),
      ),
      likes: metricNumber(read(row, ["点赞", "点赞量", "点赞数", "likes"])),
      comments: metricNumber(
        read(row, ["评论", "评论量", "评论数", "comments"]),
      ),
      favorites: metricNumber(
        read(row, ["收藏", "收藏量", "收藏数", "favorites"]),
      ),
      shares: metricNumber(
        read(row, ["分享", "分享量", "转发", "转发量", "shares"]),
      ),
    };
    if (Object.values(metrics).every((v) => v === null))
      throw new VideoError(`CSV 第 ${i + 2} 行没有可识别的数据指标`);
    return {
      externalId: id,
      url,
      title: read(row, [
        "标题",
        "作品标题",
        "视频标题",
        "笔记标题",
        "title",
      ]).slice(0, 300),
      metrics,
    };
  });
}
export async function saveSnapshots(
  owner: string,
  account: any,
  rows: {
    externalId: string;
    url?: string;
    title?: string;
    metrics: Metrics;
  }[],
  source: string,
  capturedAt: string,
  evidence: Record<string, unknown> = {},
) {
  let count = 0;
  const c = await getDb().connect();
  try {
    await c.query("BEGIN");
    for (const row of rows) {
      if (!/^[\w=-]{3,180}$/.test(row.externalId)) continue;
      const p = (
        await c.query(
          "INSERT INTO vw_publications(id,owner_id,account_id,platform,external_id,url,title) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(account_id,external_id) DO UPDATE SET title=CASE WHEN vw_publications.title='' THEN EXCLUDED.title ELSE vw_publications.title END RETURNING id",
          [
            randomUUID(),
            owner,
            account.id,
            account.platform,
            row.externalId,
            row.url || "",
            row.title || "",
          ],
        )
      ).rows[0];
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            account: account.id,
            id: row.externalId,
            capturedAt,
            metrics: row.metrics,
            source,
          }),
        )
        .digest("hex");
      const inserted = await c.query(
        "INSERT INTO vw_metric_snapshots(id,publication_id,captured_at,metrics,source,evidence,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(fingerprint) DO NOTHING",
        [
          randomUUID(),
          p.id,
          capturedAt,
          JSON.stringify(row.metrics),
          source,
          JSON.stringify(evidence),
          fingerprint,
        ],
      );
      count += inserted.rowCount || 0;
    }
    await c.query("COMMIT");
    return count;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

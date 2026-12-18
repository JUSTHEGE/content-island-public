import { randomUUID } from "node:crypto";
import { getDb } from "../db";
import { streamMedia } from "../video-workbench/media";
import { VideoError } from "../video-workbench/types";
import { batchLock } from "./store";
export async function openMedia(
  request: Request,
  owner: string,
  batch: string,
  kind: string,
  id: string,
) {
  const lease = randomUUID();
  const file = await batchLock(owner, batch, async (c, b) => {
    if (["cleaning", "cleaned"].includes(b.state))
      throw new VideoError("文件已清理或正在清理", 410);
    let key: string | undefined,
      name = "",
      type = "video/mp4";
    if (kind === "source") {
      const a = (
        await c.query(
          "SELECT a.* FROM vw_assets a JOIN mc_sources s ON s.asset_id=a.id WHERE s.batch_id=$1 AND a.id=$2",
          [batch, id],
        )
      ).rows[0];
      key = a?.proxy_key;
      name = a?.name || "素材.mp4";
    } else {
      const a = (
        await c.query(
          "SELECT o.*,p.name FROM vw_outputs o JOIN mc_outputs m ON m.project_id=o.project_id AND m.version=o.project_version JOIN vw_projects p ON p.id=m.project_id WHERE m.batch_id=$1 AND m.project_id=$2",
          [batch, id],
        )
      ).rows[0];
      key = kind === "poster" ? a?.poster_key : a?.object_key;
      name = a?.name + ".mp4";
      if (kind === "poster") type = "image/jpeg";
    }
    if (!key) throw new VideoError("文件尚未准备好", 404);
    await c.query(
      "INSERT INTO mc_downloads(id,batch_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
      [lease, batch],
    );
    return { key, name, type };
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  const finish = async () => {
    if (timer) clearInterval(timer);
    await getDb()
      .query("DELETE FROM mc_downloads WHERE id=$1", [lease])
      .catch(() => {});
  };
  try {
    const r = await streamMedia(request, file.key, file.type, file.name);
    if (!r.body) {
      await finish();
      return r;
    }
    const reader = r.body.getReader();
    timer = setInterval(() => {
      void getDb()
        .query(
          "UPDATE mc_downloads SET expires_at=now()+interval '5 minutes' WHERE id=$1",
          [lease],
        )
        .catch(() => {});
    }, 30000);
    timer.unref();
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const x = await reader.read();
          if (x.done) {
            controller.close();
            await finish();
          } else controller.enqueue(x.value);
        } catch (e) {
          controller.error(e);
          await finish();
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          await finish();
        }
      },
    });
    const headers = new Headers(r.headers);
    headers.set("Cache-Control", "private, no-store");
    if (new URL(request.url).searchParams.get("download") === "1")
      headers.set(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      );
    return new Response(body, { status: r.status, headers });
  } catch (e) {
    await finish();
    throw e;
  }
}

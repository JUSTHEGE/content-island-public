import { z } from "zod";
import { currentUser } from "@/lib/auth";
import { requireSameOrigin } from "@/lib/http";
import { VideoError } from "@/lib/video-workbench/types";
import { jsonBody, boundedBody } from "@/lib/video-workbench/uploads";
import {
  createBatch,
  snapshot,
  canUseMixcut,
  initMixcut,
} from "@/lib/mixcut/store";
import {
  upload,
  chunk,
  complete,
  start,
  review,
  retry,
  clean,
  ignoreSource,
  adjust,
  setPlacement,
  markPreroll,
} from "@/lib/mixcut/actions";
import { openMedia } from "@/lib/mixcut/media";
import { CHUNK } from "@/lib/mixcut/rules";
import { sourceEnabled } from "@/lib/sucai/config";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
async function route(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const user = await currentUser();
    if (!user) return json({ error: "请先登录" }, 401);
    if (!(await canUseMixcut(user.id)))
      return json({ error: "自动混剪仅限已授权部门成员使用" }, 403);
    if (request.method !== "GET") {
      const denied = requireSameOrigin(request);
      if (denied) return denied;
    }
    await initMixcut();
    const { path } = await context.params,
      [kind, batch, action, id] = path,
      url = new URL(request.url),
      method = request.method;
    if (method === "GET" && kind === "bootstrap")
      return json(
        { ...await snapshot(user.id, url.searchParams.get("batch") || undefined), sucaiEnabled: sourceEnabled() },
      );
    if (kind !== "batches") return json({ error: "接口不存在" }, 404);
    if (path.length === 1 && method === "POST")
      return json(await createBatch(user.id, await jsonBody(request)));
    z.uuid().parse(batch);
    if (id) z.uuid().parse(id);
    if (
      method === "GET" &&
      ["source", "video", "poster"].includes(action) &&
      id
    )
      return await openMedia(request, user.id, batch, action, id);
    if (method === "POST" && action === "upload")
      return json(await upload(user.id, batch, await jsonBody(request)));
    if (method === "PUT" && action === "chunk" && id)
      return json(
        await chunk(
          user.id,
          batch,
          id,
          Number(url.searchParams.get("offset")),
          await boundedBody(request, CHUNK),
        ),
      );
    if (method === "POST" && action === "complete" && id)
      return json(await complete(user.id, batch, id));
    if (method === "POST" && action === "ignore" && id)
      return json(await ignoreSource(user.id, batch, id));
    if (method === "POST" && action === "start")
      return json(await start(user.id, batch, await jsonBody(request)));
    if (method === "POST" && action === "review" && id) {
      const x = z
        .object({ approved: z.boolean() })
        .strict()
        .parse(await jsonBody(request));
      return json(await review(user.id, batch, id, x.approved));
    }
    if (method === "POST" && action === "adjust" && id)
      return json(await adjust(user.id, batch, id, await jsonBody(request)));
    if (method === "POST" && action === "preroll" && id)
      return json(
        await markPreroll(user.id, batch, id, await jsonBody(request)),
      );
    if (method === "POST" && action === "placement" && id)
      return json(
        await setPlacement(user.id, batch, id, await jsonBody(request)),
      );
    if (method === "POST" && action === "retry" && id)
      return json(await retry(user.id, batch, id));
    if (method === "POST" && action === "clean")
      return json(await clean(user.id, batch, await jsonBody(request)));
    return json({ error: "接口不存在" }, 404);
  } catch (e) {
    if (e instanceof VideoError) return json({ error: e.message }, e.status);
    if (e instanceof z.ZodError)
      return json({ error: "参数无效，请核对文件大小、数量或选项" }, 400);
    console.error("Mixcut request failed", {
      type: e instanceof Error ? e.name : "unknown",
    });
    return json({ error: "操作未完成，已保存的进度保留，请稍后重试" }, 500);
  }
}
export { route as GET, route as POST, route as PUT };

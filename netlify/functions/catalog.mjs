import { createHash, timingSafeEqual } from "node:crypto";
import { getStore } from "@netlify/blobs";
function authorized(request, password) {
  const cookie = (request.headers.get("cookie") || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("austin_studio_dashboard_auth="));
  const token = cookie?.slice("austin_studio_dashboard_auth=".length);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(
    Buffer.from(token, "hex"),
    createHash("sha256").update(password).digest(),
  );
}
import jpeg from "jpeg-js";
const hash = (b) => createHash("sha256").update(b).digest("hex");
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const reply = (data, status = 200) => Response.json(data, { status, headers });
const digest = /^[a-f0-9]{64}$/;
const chunk =
  /^(options|assignments|variants|groups|rooms|rules|settings|categories)\/[a-f0-9]{64}$/;
const bad = () => reply("Invalid catalog data or image", 400);
export async function handle(req, password, open) {
  if (!password || !authorized(req, password))
    return reply("Sign in at the Studio Hub in another tab, then retry.", 401);
  const url = new URL(req.url),
    key = url.searchParams.get("key") || "head";
  if (
    req.method !== "GET" &&
    (req.method !== "POST" ||
      req.headers.get("origin") !== url.origin ||
      req.headers.get("X-Catalog") !== "1")
  )
    return reply("Forbidden", 403);
  try {
    const store = open();
    if (req.method === "GET") {
      if (/^(thumb|image)\/[a-f0-9]{64}$/.test(key)) {
        const bytes = await store.get(key, { type: "arrayBuffer" });
        return bytes
          ? new Response(bytes, {
              headers: { ...headers, "Content-Type": "image/jpeg" },
            })
          : reply("Missing image", 404);
      }
      if (
        key !== "head" &&
        !chunk.test(key) &&
        !/^history\/[a-f0-9]{64}$/.test(key)
      )
        return bad();
      const data = await store.get(key, { type: "json" });
      return data
        ? reply(data)
        : key === "head"
          ? reply({ revision: null, keys: [] })
          : reply("Missing catalog version", 404);
    }
    if (key === "image") {
      const bytes = Buffer.from(await req.arrayBuffer());
      if (
        bytes.length > 3900000 ||
        req.headers.get("content-type") !== "image/jpeg"
      )
        return bad();
      let img;
      try {
        img = jpeg.decode(bytes, {
          maxResolutionInMP: 5,
          maxMemoryUsageInMB: 180,
          tolerantDecoding: false,
        });
      } catch {
        return bad();
      }
      const { width, height, data } = img,
        id = hash(bytes),
        scale = Math.min(1, 160 / Math.max(width, height)),
        w = Math.max(1, Math.round(width * scale)),
        h = Math.max(1, Math.round(height * scale)),
        thumb = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          thumb.writeUInt32LE(
            data.readUInt32LE(
              4 * (Math.floor(y / scale) * width + Math.floor(x / scale)),
            ),
            4 * (y * w + x),
          );
      await Promise.all([
        store.set("image/" + id, bytes, { metadata: { width, height } }),
        store.set(
          "thumb/" + id,
          jpeg.encode({ data: thumb, width: w, height: h }, 86).data,
        ),
      ]);
      return reply(id);
    }
    const raw = await req.text();
    if (raw.length > 1000000) return bad();
    let body;
    try {
      body = JSON.parse(raw, (k, v) => {
        if (
          [
            "__proto__",
            "constructor",
            "prototype",
            "price",
            "pricing",
          ].includes(k) ||
          (typeof v === "string" && /^data:/i.test(v)) ||
          (k === "image" && v && !digest.test(v))
        )
          throw Error();
        return v;
      });
    } catch {
      return bad();
    }
    if (chunk.test(key)) {
      if (!Array.isArray(body) || key.split("/")[1] !== hash(raw)) return bad();
      await store.set(key, raw, { onlyIfNew: true });
      return reply(true);
    }
    if (
      key !== "head" ||
      !Array.isArray(body.keys) ||
      !body.keys.length ||
      !body.keys.every((k) => typeof k === "string" && chunk.test(k))
    )
      return bad();
    const current = await store.getWithMetadata("head", { type: "json" });
    const conflict = () =>
      reply(
        "Newer version saved elsewhere. Export pending work before reloading.",
        409,
      );
    if ((current?.data.revision ?? null) !== body.revision) return conflict();
    const next = {
      revision: hash(raw),
      parent: body.revision,
      keys: body.keys,
      time: new Date().toISOString(),
    };
    await store.setJSON("history/" + next.revision, next);
    const result = await store.setJSON(
      "head",
      next,
      current ? { onlyIfMatch: current.etag } : { onlyIfNew: true },
    );
    return result.modified ? reply(next) : conflict();
  } catch (e) {
    console.error("Catalog operation failed", e.name);
    return reply("Storage unavailable. Retry.", 503);
  }
}
export default (req) =>
  handle(req, process.env.PROTECTED_PAGE_PASSWORD, () =>
    getStore({ name: "lookbook-catalog-workspace-v1", consistency: "strong" }),
  );

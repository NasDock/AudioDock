import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

/**
 * 极空间音乐（ZSpace）开发代理。
 *
 * 极空间 NAS 业务接口要求带 `Cookie` 请求头（token + zenithtoken + nas_id 等），
 * 且不返回业务 CORS 头；浏览器里既不能跨域直连，也禁止脚本设置 `Cookie`。
 *
 * 前端请求 `/{origin}/__zspace/...` 时带上两个自定义头：
 *   - `x-zspace-base: https://nas.example.com`（极空间 NAS 地址，scheme://host）
 *   - `x-zspace-cookie: token=...; nas_id=...`（可选，登录前接口可空）
 * 这里把自定义头还原成上游的 `Cookie` 头再转发。`redirect: "manual"` 避免
 * 未登录被静默跟随成 HTML。
 *
 * 极空间云端接口（`api.zenithspace.net`）自带 CORS `*`，前端直连不经过本代理；
 * 播放直链（`/splay/...?nas_id=`）与封面（`?nas_id=`）同样免 Cookie 直连。
 *
 * 只在 `vite dev` 生效（`apply: "serve"`）。
 */
const PREFIX = "/__zspace";

const readBody = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

export function zspaceProxyPlugin(): Plugin {
  return {
    name: "audiodock-zspace-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const rawUrl = req.url || "";
        if (rawUrl !== PREFIX && !rawUrl.startsWith(`${PREFIX}/`)) return next();

        const parsed = new URL(rawUrl, "http://localhost");
        const path = parsed.pathname.slice(PREFIX.length) || "/";

        const headerBase = req.headers["x-zspace-base"];
        const baseRaw = typeof headerBase === "string" ? headerBase : "";
        if (!baseRaw) {
          res.statusCode = 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ code: -400, msg: "缺少 x-zspace-base 参数" }));
          return;
        }

        let base: URL;
        try {
          base = new URL(baseRaw);
        } catch {
          res.statusCode = 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ code: -400, msg: `服务器地址不合法：${baseRaw}` }));
          return;
        }
        if (base.protocol !== "http:" && base.protocol !== "https:") {
          res.statusCode = 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ code: -400, msg: `不支持的协议：${base.protocol}` }));
          return;
        }

        const headers = new Headers();
        const allow = ["accept", "accept-language", "content-type", "range", "if-none-match"];
        allow.forEach((name) => {
          const value = req.headers[name];
          if (typeof value === "string" && value) headers.set(name, value);
        });
        if (!headers.has("accept")) headers.set("accept", "*/*");
        const cookieHeader = req.headers["x-zspace-cookie"];
        const cookie = typeof cookieHeader === "string" ? cookieHeader : "";
        if (cookie) headers.set("cookie", cookie);

        const target = `${base.origin}${path}${parsed.search || ""}`;
        const method = (req.method || "GET").toUpperCase();
        const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);

        try {
          const upstream = await fetch(target, {
            method,
            headers,
            body,
            redirect: "manual",
          });
          const contentType = upstream.headers.get("content-type") || "";
          res.statusCode = upstream.status;
          ["content-type", "content-length", "cache-control"].forEach((name) => {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name, value);
          });
          const buffer = Buffer.from(await upstream.arrayBuffer());
          res.setHeader("content-length", String(buffer.byteLength));
          if (!contentType) res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(buffer);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          server.config.logger.warn(`[zspace-proxy] ${method} ${target} 失败：${detail}`);
          res.statusCode = 502;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ code: -502, msg: `请求极空间音乐失败：${detail}`, data: null }));
        }
      });
    },
  };
}

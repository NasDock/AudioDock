import AsyncStorage from "@react-native-async-storage/async-storage";
import { normalizeMusicSourceAddress, SOURCEMAP } from "@soundx/services";
import * as Network from 'expo-network';
import {
  getMappedSourceType,
  isFnosRelayAddress,
} from "../constants/sources";

export async function checkServerConnectivity(address: string, sourceType: string): Promise<boolean> {
  if (!address) return false;

  const mappedType = SOURCEMAP[sourceType as keyof typeof SOURCEMAP] || "audiodock";

  // 地址先归一化（飞牛补 .fnos.net / 5666、绿联补 https / 9999），
  // 保证「探测地址」和「适配器实际请求地址」一致。
  // 注意这里用统一的归一化入口：selectBestServer 的另外两个调用点（源管理、
  // 自动切服）传的是存储里的原始地址，不保证已归一化。
  const target = normalizeMusicSourceAddress(mappedType, address);

  // Simple URL validation
  if (!target.startsWith("http://") && !target.startsWith("https://")) {
    return false;
  }

  // 绿联 UGOS：没有 /hello 端点，必须走免登录的 verify/check。
  // POST {username} 会返回 JSON 信封 + X-Rsa-Token 公钥头，能拿到 code=200 即说明网关活着。
  // username 这里只用于取公钥（接口不校验真实用户），用占位值即可。
  if (mappedType === "ugreen") {
    const clean = target.replace(/\/+$/, "");
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const response = await fetch(`${clean}/ugreen/v1/verify/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "audiodock" }),
        signal: controller.signal as any,
        credentials: "omit",
      });
      clearTimeout(timeoutId);
      if (!response.ok) return false;
      const payload = (await response.json()) as { code?: number };
      return payload?.code === 200;
    } catch {
      return false;
    }
  }

  // 极空间 ZSpace：/key/pub 是免登录公钥接口。
  // 注意裸调 /key/pub 在部分固件上会返回「nas_id not found」的 JSON 错误信封（也是极空间）；
  // 若本地已缓存 nas_id 则一并带上以拿到完整公钥。SPA fallback 返回 HTML，据此排除误判。
  if (mappedType === "zspace") {
    const clean = target.replace(/\/+$/, "");
    try {
      const lastNasId = await AsyncStorage.getItem("zspace_last_nas_id");
      const query =
        `signme=1&webagent=v2&rnd=${Date.now()}_${Math.floor(Math.random() * 10000)}` +
        (lastNasId ? `&nas_id=${encodeURIComponent(lastNasId)}` : "");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const response = await fetch(`${clean}/key/pub?${query}`, {
        signal: controller.signal as any,
        credentials: "omit",
      });
      clearTimeout(timeoutId);
      if (!response.ok) return false;
      const finalUrl = response.url || "";
      if (finalUrl && /login|signin/i.test(finalUrl)) return false;
      const text = await response.text();
      if (!text.trim().startsWith("{")) return false;
      const payload = JSON.parse(text) as { code?: unknown; msg?: string; data?: { key?: string } };
      if (payload?.code === undefined || payload?.code === null) return false;
      if (payload.data?.key) return true;
      return /nas_id/i.test(String(payload.msg || ""));
    } catch {
      return false;
    }
  }

  // Audiobookshelf 的 /api/authorize 需要 token，未登录时返回 401；
  // 401 说明服务可达。部署可能在根路径或 /audiobookshelf 子路径，两个都试。
  if (mappedType === "audiobookshelf") {
    const clean = target.replace(/\/+$/, "");
    for (const path of ["/api/authorize", "/audiobookshelf/api/authorize"]) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const response = await fetch(`${clean}${path}`, {
          signal: controller.signal as any,
          credentials: "omit",
        });
        clearTimeout(timeoutId);
        if (response.ok || response.status === 401) return true;
      } catch {
        // 试下一个候选路径
      }
    }
    return false;
  }

  const headers: Record<string, string> = {};
  if (mappedType === "fnos" && isFnosRelayAddress(target)) {
    // FN Connect 中继（*.fnos.net / *.5ddd.com）不带 `Cookie: mode=relay`
    // 会被网关 302 到 FN Connect 登录页，探测必然失败。
    headers.Cookie = "mode=relay";
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);

    // Determine the ping URL based on source type
    const pingUrl =
      mappedType === "subsonic"
        ? `${target.replace(/\/+$/, "")}/rest/ping.view?v=1.16.1&c=SoundX&f=json`
        : mappedType === "emby"
          ? `${target.replace(/\/+$/, "")}/emby/System/Info/Public`
          : mappedType === "fnos"
            ? `${target.replace(/\/+$/, "")}/music/api/v1/sys/config`
            : `${target.replace(/\/+$/, "")}/hello`;

    const response = await fetch(pingUrl, {
      signal: controller.signal as any,
      headers,
      // 必须 omit：RN 的 XHR 默认 withCredentials=true，
      // Android 侧 OkHttp 会用平台 cookie jar 里的 cookie **覆盖**我们手动设的
      // `Cookie: mode=relay`（jar 非空时 BridgeInterceptor 直接 header() 覆盖），
      // 覆盖后中继又变成 302 → 登录页。omit 会让 RN 用 CookieJar.NO_COOKIES，
      // 手动设的头原样发出。
      credentials: "omit",
    });
    clearTimeout(timeoutId);

    console.log(
      `[Connectivity] ${mappedType} ${pingUrl} -> ${response.status}`
    );

    if (
      response.ok ||
      (mappedType === "subsonic" && response.status === 401)
    ) {
      // 飞牛的 /sys/config 免登录，但中继未放行时会 302 到 SPA 登录页
      // （fetch 默认跟随重定向 → 200 + HTML），只判状态码会误判成「连上了」。
      // 这里再确认一次响应体是飞牛的 JSON 信封。
      if (mappedType === "fnos") {
        // RN 的 Response.redirected 恒为 false，只能看最终 URL 是不是登录页
        const finalUrl = response.url || "";
        if (finalUrl && finalUrl !== pingUrl && /login|signin/i.test(finalUrl)) {
          return false;
        }
        try {
          const payload = (await response.json()) as { code?: number } | null;
          return payload?.code === 0;
        } catch {
          return false;
        }
      }
      return true;
    }
  } catch (error) {
    return false;
  }
  return false;
}

export async function selectBestServer(
  internalAddress: string,
  externalAddress: string,
  sourceType: string
): Promise<string | null> {
  const networkState = await Network.getNetworkStateAsync();
  const isWifi = networkState.type === Network.NetworkStateType.WIFI;

  const mappedType = getMappedSourceType(sourceType);
  // 地址先归一化再探测，返回值也是归一化后的地址（存下来就是适配器要用的地址）
  const internal = normalizeMusicSourceAddress(mappedType, internalAddress);
  const external = normalizeMusicSourceAddress(mappedType, externalAddress);

  console.log('Network State:', networkState.type, 'Is WiFi:', isWifi);
  console.log('Candidates:', { internalAddress: internal, externalAddress: external });

  // 内网优先、外网兜底，两个都试（对齐 hm 端 selectBestServer）。
  // 不要按 WiFi / 蜂窝跳过内网：expo-network 在 iOS 上对网络类型的判定有
  // 不确定性（WiFi 可能被判为 UNKNOWN / CELLULAR）。一旦误判，原逻辑只探外网，
  // 填在「内网地址」框里的地址会被整个跳过 → 明明同一地址 hm 能连，
  // iOS 却提示「无法连接到任一服务器地址」。多探一个地址没有副作用。
  if (internal) {
    const internalAlive = await checkServerConnectivity(internal, sourceType);
    if (internalAlive) return internal;
  }
  if (external) {
    const externalAlive = await checkServerConnectivity(external, sourceType);
    if (externalAlive) return external;
  }

  return null;
}

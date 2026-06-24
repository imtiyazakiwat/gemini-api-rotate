import { withUser, json } from "@/lib/http";
import { listUpstreamKeys, getRotationMeta, toPublicUpstream } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/status -> live rotation view: each key's quota/cooling state + current.
export const GET = withUser(async (_req, user) => {
  const now = Date.now();
  const [keys, rot] = await Promise.all([
    listUpstreamKeys(user.uid),
    getRotationMeta(user.uid),
  ]);

  const view = keys.map((k) => {
    const cooling = k.status !== "disabled" && k.cooldownUntil > now;
    return {
      ...toPublicUpstream(k),
      // Effective live state (cooldown may have expired without a write).
      liveStatus: k.status === "disabled" ? "disabled" : cooling ? "cooling" : "active",
      cooldownRemainingMs: cooling ? k.cooldownUntil - now : 0,
      isCurrent: rot.currentKeyId === k.id,
    };
  });

  const usable = view.filter((k) => k.liveStatus === "active").length;

  return json({
    currentKeyId: rot.currentKeyId,
    totalKeys: keys.length,
    usableKeys: usable,
    coolingKeys: view.filter((k) => k.liveStatus === "cooling").length,
    disabledKeys: view.filter((k) => k.liveStatus === "disabled").length,
    keys: view,
  });
});

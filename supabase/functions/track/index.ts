// Public endpoint: look up an order or commission by its private code.
// Returns progress only — never names, emails, addresses or amounts.
import { allow, browserGate, clean, clientIp, CODE_RE, codeHash, db, json, limiterKey, readJson, shippingUrl } from "../_shared/util.ts";

Deno.serve(async (req) => {
  const gate = browserGate(req);
  if (gate) return gate;
  try {
    const sb = db();
    // 10 lookups per 10 minutes per visitor. Codes are 80 bits, so guessing is not practical.
    if (!(await allow(sb, await limiterKey("track-ip", clientIp(req)), 10, 600))) return json(req, 429, { error: "rate" });
    const input = await readJson(req, 500);
    const code = clean(input?.code, 40).toUpperCase().replace(/\s+/g, "");
    if (!CODE_RE.test(code)) return json(req, 404, { error: "not_found" });
    const hash = await codeHash(code);

    const { data: c } = await sb.from("commissions")
      .select("kind,status,stage,public_note,updated_at").eq("code_hash", hash).maybeSingle();
    if (c) {
      return json(req, 200, {
        type: "commission",
        title: c.kind + " commission",
        state: c.status === "accepted" ? "active" : c.status,
        stage: c.stage,
        note: c.public_note,
        updated: String(c.updated_at).slice(0, 10),
        shippingLink: "",
      });
    }
    const { data: o } = await sb.from("orders")
      .select("title,stage,public_note,shipping_link,updated_at").eq("code_hash", hash).maybeSingle();
    if (o) {
      return json(req, 200, {
        type: "order",
        title: o.title,
        state: "active",
        stage: o.stage,
        note: o.public_note,
        updated: String(o.updated_at).slice(0, 10),
        shippingLink: shippingUrl(o.shipping_link),
      });
    }
    return json(req, 404, { error: "not_found" });
  } catch {
    return json(req, 500, { error: "server" });
  }
});

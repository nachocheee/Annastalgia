// Shared helpers for the Annastalgia Edge Functions.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const env = (name: string) => Deno.env.get(name) ?? "";
export const SITE_ORIGIN = env("SITE_ORIGIN").replace(/\/+$/, ""); // e.g. https://annastalgia.com
const PEPPER = env("TRACK_PEPPER");

export function db(): SupabaseClient {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/* ---------- HTTP ---------- */
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "600",
  };
  if (SITE_ORIGIN && origin === SITE_ORIGIN) h["Access-Control-Allow-Origin"] = origin;
  return h;
}

export function json(req: Request | null, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(req ? corsHeaders(req) : {}),
    },
  });
}

/** Common gate for browser-facing endpoints. Returns a Response to send, or null to continue. */
export function browserGate(req: Request): Response | null {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "method" });
  if (!SITE_ORIGIN || req.headers.get("origin") !== SITE_ORIGIN) return json(req, 403, { error: "origin" });
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return json(req, 415, { error: "content-type" });
  }
  return null;
}

export async function readJson(req: Request, maxBytes = 12_000): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/* ---------- input cleaning ---------- */
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u001F\u007F]/g;
// deno-lint-ignore no-control-regex
const CONTROL_KEEP_NEWLINE = /[\u0000-\u0009\u000B-\u001F\u007F]/g;
export const clean = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(CONTROL, " ").trim().slice(0, max) : "";
export const cleanMulti = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(CONTROL_KEEP_NEWLINE, " ").trim().slice(0, max) : "";
export const isEmail = (v: string) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/.test(v) && v.length <= 254;
export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const intIn = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

/* ---------- crypto ---------- */
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- tracking codes ---------- */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars, no look-alikes
export const CODE_RE = /^ANNA(-[A-Z0-9]{4}){4}$/;

export function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = Array.from(bytes, (b) => ALPHABET[b % 32]);
  return "ANNA-" + [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}

/** Only this keyed hash is stored, so a database leak does not reveal usable codes. */
export function codeHash(code: string): Promise<string> {
  if (PEPPER.length < 32) throw new Error("TRACK_PEPPER is not set");
  return hmacHex(PEPPER, "code:" + code);
}

/* ---------- rate limiting ---------- */
export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
}

/** Raw IPs and emails are never stored: the limiter key is a keyed hash. */
export async function limiterKey(scope: string, value: string): Promise<string> {
  return scope + ":" + (await hmacHex(PEPPER || "unset", "rl:" + value.toLowerCase())).slice(0, 32);
}

/** Fails closed: if the limiter cannot be reached, the request is refused. */
export async function allow(sb: SupabaseClient, key: string, max: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await sb.rpc("hit_rate_limit", { p_key: key, p_max: max, p_window_seconds: windowSeconds });
  return !error && data === true;
}

/* ---------- email (Resend) ---------- */
export type Mail = { to: string; subject: string; text: string; kind: string; replyTo?: string };

export async function sendEmail(sb: SupabaseClient, mail: Mail): Promise<boolean> {
  const subject = clean(mail.subject, 150);
  let ok = false;
  let error = "";
  try {
    if (!isEmail(mail.to)) throw new Error("bad recipient");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env("RESEND_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env("EMAIL_FROM"),
        to: [mail.to],
        subject,
        text: mail.text, // plain text only: nothing a customer types can become markup
        reply_to: mail.replyTo && isEmail(mail.replyTo) ? mail.replyTo : env("ADMIN_EMAIL") || undefined,
      }),
    });
    ok = res.ok;
    if (!ok) error = ("HTTP " + res.status + " " + (await res.text())).slice(0, 300);
  } catch (e) {
    error = String(e).slice(0, 300);
  }
  await sb.from("email_log").insert({ to_email: mail.to, subject, kind: mail.kind, ok, error });
  return ok;
}

export const notifyAdmin = (sb: SupabaseClient, subject: string, text: string, replyTo?: string) =>
  env("ADMIN_EMAIL")
    ? sendEmail(sb, { to: env("ADMIN_EMAIL"), subject, text, kind: "admin", replyTo })
    : Promise.resolve(false);

const SIGN_OFF = "\n\n— Annastalgia\n" + SITE_ORIGIN;
export const trackBlurb = (code: string) =>
  `Your private tracking code:\n\n    ${code}\n\nCheck progress any time at ${SITE_ORIGIN}/track.html\nKeep this code to yourself — anyone with it can see the status (never your personal details).`;
export const body = (...parts: string[]) => parts.filter(Boolean).join("\n\n") + SIGN_OFF;

export const ORDER_STAGES = ["Order received", "Being prepared", "Shipped", "Delivered"];
export const COMMISSION_STAGES = ["Accepted", "Sketching", "In progress", "Finishing touches", "Complete"];
export const money = (cents: number, currency = "usd") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);

const SHIP_HOSTS = ["tools.usps.com", "www.ups.com", "www.fedex.com", "www.dhl.com"];
export function shippingUrl(v: unknown): string {
  try {
    const u = new URL(clean(v, 500));
    return u.protocol === "https:" && SHIP_HOSTS.includes(u.hostname) ? u.href : "";
  } catch {
    return "";
  }
}

/* ---------- orders ---------- */
export type NewOrder = {
  source: "stripe" | "paypal" | "manual";
  externalId: string | null;
  productId: string | null;
  title: string;
  amountCents: number;
  currency: string;
  name: string;
  email: string;
  shipping: Record<string, string>;
  attention?: string;
};

/** Creates an order, marks a one-of-a-kind product sold, and emails the customer and the admin. */
export async function createOrder(sb: SupabaseClient, o: NewOrder): Promise<{ ok: boolean; duplicate?: boolean }> {
  let attention = o.attention ?? "";
  if (o.productId) {
    const { data: claimed, error } = await sb.rpc("claim_product", { p_id: o.productId });
    if (error) attention = attention || "Could not update the product's sold status.";
    else if (claimed === false) attention = "DOUBLE SALE: this one-of-a-kind piece was already sold. Refund or contact the buyer.";
  }
  const code = newCode();
  const { error } = await sb.from("orders").insert({
    source: o.source,
    external_id: o.externalId,
    product_id: o.productId,
    title: clean(o.title, 200) || "Annastalgia order",
    amount_cents: Math.max(0, Math.round(o.amountCents) || 0),
    currency: clean(o.currency, 8).toLowerCase() || "usd",
    customer_name: clean(o.name, 200),
    customer_email: clean(o.email, 254),
    shipping: o.shipping,
    needs_attention: attention !== "",
    attention_reason: attention,
    code_hash: await codeHash(code),
  });
  if (error) {
    if (error.code === "23505") return { ok: true, duplicate: true }; // already recorded
    return { ok: false };
  }
  const title = clean(o.title, 200) || "your order";
  if (isEmail(o.email)) {
    await sendEmail(sb, {
      to: o.email,
      kind: "order-confirmation",
      subject: "Your Annastalgia order: " + title,
      text: body(
        `Hi ${clean(o.name, 80) || "there"},`,
        `Thank you for your order of "${title}" (${money(o.amountCents, o.currency)}). I'll email you again when it ships.`,
        trackBlurb(code),
      ),
    });
  }
  await notifyAdmin(
    sb,
    (attention ? "[ACTION NEEDED] " : "") + "New order: " + title,
    `New ${o.source} order for "${title}" (${money(o.amountCents, o.currency)}).` +
      (attention ? `\n\nAttention: ${attention}` : "") +
      `\n\nOpen the admin view: ${SITE_ORIGIN}/admin.html`,
  );
  return { ok: true };
}

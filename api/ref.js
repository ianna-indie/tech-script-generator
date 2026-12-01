// Style references by link, for the Supers step.
// GET /api/ref?url=<link>  — finds the pictures behind a link: a direct image, a YouTube video's stills,
//                            a Steam store page's screenshots, or any page's preview image. Returns { title, images: [urls] }.
// GET /api/ref?img=<url>   — passes one of those pictures through, so the tool can read its pixels.
// Only signed-in indie.io accounts may call it. Public https pages only; nothing on a private network is fetched.
const dns = require("dns").promises;
const net = require("net");
const verifyGoogle = require("./_auth");

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const MAX_IMG = 4.2e6, MAX_HTML = 1.5e6;
const un = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').trim();

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split(".").map(Number);
    return p[0] === 0 || p[0] === 10 || p[0] === 127 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 192 && p[1] === 0) || p[0] >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}
async function safeUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return privateIp(host) ? null : u;
  if (!host.includes(".") || /\.(local|internal|localhost)$/i.test(host)) return null;
  try { const a = await dns.lookup(host, { all: true }); if (!a.length || a.some((x) => privateIp(x.address))) return null; } catch (e) { return null; }
  return u;
}
// fetch that re-checks every redirect hop
async function get(raw, accept) {
  let url = raw;
  for (let hop = 0; hop < 5; hop++) {
    const u = await safeUrl(url);
    if (!u) throw new Error("That link can't be opened from here (it must be a public https address).");
    const r = await fetch(u.toString(), { headers: { "User-Agent": UA, Accept: accept, "Accept-Language": "en" }, redirect: "manual" });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), u).toString(); continue; }
    return { r, url: u.toString() };
  }
  throw new Error("Too many redirects.");
}
async function body(r, max) {
  const len = Number(r.headers.get("content-length") || 0);
  if (len > max) throw new Error("too large");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new Error("too large");
  return buf;
}
const ytId = (u) => { const m = String(u).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/); return m ? m[1] : null; };

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET." });
  const email = await verifyGoogle(req);
  if (!email) return res.status(401).json({ error: "Sign in with your indie.io Google account." });
  const { url, img } = req.query || {};
  try {
    if (img) {
      // YouTube only keeps the large stills for some videos: try the large one, fall back to the standard one.
      const m = String(img).match(/^https:\/\/i\.ytimg\.com\/vi\/([A-Za-z0-9_-]{11})\/(?:maxres|hq)(default|[123])\.jpg$/);
      const tries = m ? ["maxres", "hq"].map((q) => "https://i.ytimg.com/vi/" + m[1] + "/" + q + m[2] + ".jpg") : [String(img)];
      for (const t of tries) {
        const { r } = await get(t, "image/avif,image/webp,image/png,image/jpeg,image/*");
        const type = String(r.headers.get("content-type") || "").split(";")[0].trim();
        if (!r.ok || !/^image\/(png|jpe?g|webp|gif|avif)$/i.test(type)) continue;
        let buf; try { buf = await body(r, MAX_IMG); } catch (e) { return res.status(413).json({ error: "That picture is too large to pass through (over 4 MB). Download it and upload it instead." }); }
        res.setHeader("Content-Type", type); res.setHeader("Cache-Control", "private, max-age=3600"); res.setHeader("X-Content-Type-Options", "nosniff");
        return res.status(200).send(buf);
      }
      return res.status(502).json({ error: "That link didn't return a picture." });
    }
    if (!url) return res.status(400).json({ error: "Missing link." });
    const id = ytId(url);
    if (id) return res.status(200).json({ title: "YouTube video", images: ["default", "1", "2", "3"].map((n) => "https://i.ytimg.com/vi/" + id + "/maxres" + n + ".jpg") });
    const { r, url: finalUrl } = await get(String(url), "text/html,image/*;q=0.9,*/*;q=0.5");
    if (!r.ok) return res.status(502).json({ error: "That page returned " + r.status + " — it may need a login or block automated requests. Save the picture and upload it instead." });
    const type = String(r.headers.get("content-type") || "").split(";")[0].trim();
    if (/^image\//i.test(type)) return res.status(200).json({ title: "", images: [finalUrl] });
    if (!/html/i.test(type)) return res.status(415).json({ error: "That link isn't a picture or a web page. For a video file, download it and upload it instead." });
    let html; try { html = (await body(r, MAX_HTML)).toString("utf8"); } catch (e) { return res.status(413).json({ error: "That page is too large to read. Save the picture and upload it instead." }); }
    const found = [];
    const add = (v) => { try { const a = new URL(un(v), finalUrl); if (a.protocol === "https:" && !found.includes(a.toString())) found.push(a.toString()); } catch (e) {} };
    // Steam store pages: the full-size screenshots
    (html.match(/https:\/\/[a-z0-9.-]*steamstatic\.com\/[^"'\s\\]+?\/ss_[a-f0-9]+\.1920x1080\.jpg/g) || []).slice(0, 12).forEach(add);
    const metas = html.match(/<meta\b[^>]*>/gi) || [];
    for (const tag of metas) {
      if (!/(?:property|name)=["'](?:og:image(?::secure_url|:url)?|twitter:image(?::src)?)["']/i.test(tag)) continue;
      const c = tag.match(/content=["']([^"']+)["']/i); if (c) add(c[1]);
    }
    const title = un((html.match(/<title[^>]*>([^<]{1,160})/i) || [])[1] || "");
    if (!found.length) return res.status(404).json({ error: "No picture found on that page. Save the picture and upload it instead." });
    return res.status(200).json({ title, images: found.slice(0, 6) });
  } catch (e) {
    return res.status(502).json({ error: (e && e.message) || "Couldn't open that link." });
  }
};

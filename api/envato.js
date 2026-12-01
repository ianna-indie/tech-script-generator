// GET /api/envato?q=dark+industrial+trailer — reads Envato Elements' public music search page and returns the tracks on it
// (title, author, length, tempo, item link and the public preview MP3).
// GET /api/envato?preview=<preview url> — passes one of those preview MP3s through, so the tool can measure its tempo and energy.
// Only signed-in indie.io accounts may call it. No Envato login or key is used: this is the same page anyone can open.
const verifyGoogle = require("./_auth");

const SITE = "https://elements.envato.com";
const PREVIEW_HOST = "public-assets.content-platform.envatousercontent.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const un = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
const attr = (tag, name) => { const m = String(tag || "").match(new RegExp("\\b" + name + '="([^"]*)"')); return m ? un(m[1]) : ""; };

function parse(html) {
  return String(html).split('data-testid="audio-card"').slice(1).map((c) => {
    const link = (c.match(/<a\b[^>]*data-testid="title-link"[^>]*>/) || [])[0];
    const author = (c.match(/<a\b[^>]*data-testid="author-link"[^>]*>/) || [])[0];
    const href = attr(link, "href");
    const preview = (c.match(new RegExp('src="(https://' + PREVIEW_HOST.replace(/\./g, "\\.") + '/[^"]+\\.mp3)"')) || [])[1] || "";
    const time = (c.match(/data-testid="time-display"[^>]*>\s*([\d:]+)/) || [])[1] || "";
    const bpm = (c.match(/data-testid="audio-bpm"[^>]*>(?:\s*<[^>]+>)*\s*(\d{2,3})/) || [])[1] || "";
    const p = time.split(":").map(Number);
    return {
      title: attr(link, "title"),
      author: (attr(author, "href").match(/\/user\/([^/]+)/) || [])[1] || "",
      url: href ? SITE + href : "",
      preview,
      duration: p.length === 2 ? p[0] * 60 + p[1] : p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : null,
      bpm: bpm ? Number(bpm) : null,
    };
  }).filter((x) => x.title && x.url && x.preview);
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET." });
  const email = await verifyGoogle(req);
  if (!email) return res.status(401).json({ error: "Sign in with your indie.io Google account." });
  const { q, preview } = req.query || {};
  try {
    if (preview) {
      let u; try { u = new URL(String(preview)); } catch (e) { u = null; }
      if (!u || u.protocol !== "https:" || u.hostname !== PREVIEW_HOST || !/\.mp3$/.test(u.pathname)) return res.status(400).json({ error: "Not an Envato preview link." });
      const r = await fetch(u.toString(), { headers: { "User-Agent": UA } });
      if (!r.ok) return res.status(502).json({ error: "Envato preview returned " + r.status + "." });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 4.2e6) return res.status(413).json({ error: "Preview is too large to pass through." });
      res.setHeader("Content-Type", "audio/mpeg"); res.setHeader("Cache-Control", "private, max-age=86400");
      return res.status(200).send(buf);
    }
    const slug = String(q || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    if (!slug) return res.status(400).json({ error: "Missing search terms." });
    const searchUrl = SITE + "/audio/royalty-free-music/" + slug;
    const r = await fetch(searchUrl, { headers: { "User-Agent": UA, Accept: "text/html", "Accept-Language": "en" }, redirect: "follow" });
    if (!r.ok) return res.status(502).json({ error: "Envato's search page returned " + r.status + " — it may be blocking automated requests right now.", searchUrl });
    const items = parse(await r.text());
    if (!items.length) return res.status(502).json({ error: "Envato's search page had no readable tracks for \"" + slug.replace(/-/g, " ") + "\" (no results, or its layout changed).", searchUrl });
    return res.status(200).json({ items: items.slice(0, 24), searchUrl });
  } catch (e) {
    return res.status(502).json({ error: "Couldn't reach Envato (" + ((e && e.message) || "network error") + ")." });
  }
};
module.exports.parse = parse;

"use strict";

/* ---------- Settings you can change ---------- */
const MAX_VIDEO_MB = 100;     // bigger videos should go on YouTube and be linked
const PART_MB = 20;           // GitHub refuses big uploads, so longer videos are stored in parts this size
const MAX_IMAGE_SIDE = 1920;  // bigger screenshots are shrunk to this many pixels
const TYPES = ["Door", "Farm", "Storage and sorting", "Flying machine", "Piston contraption",
  "Logic and computers", "Mini-game", "Trap", "Music", "Transport", "Other"];
const STATUSES = ["Working", "Still building", "Needs fixing"];

/* ---------- Small helpers ---------- */
const $ = (s, root = document) => root.querySelector(s);
const main = $("#main");

// Builds an element. Text is always added as plain text, never as HTML.
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k in node && typeof v !== "string") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids.flat().filter((k) => k != null && k !== false));
  return node;
}

const store = {
  get(k) { try { return localStorage.getItem(k) || sessionStorage.getItem(k); } catch { return null; } },
  set(k, v, keep = true) { try { (keep ? localStorage : sessionStorage).setItem(k, v); } catch { /* storage blocked */ } },
  del(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* storage blocked */ } },
};

const today = () => {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const niceDate = (s) => {
  const [y, m, d] = (s || "").split("-").map(Number);
  return y ? new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "";
};
const slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "project";
const youtubeId = (url) => (url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})(?![\w-])/) || [])[1];

/* ---------- Which repository this site lives in ---------- */
function guessRepo() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return "";
  return `${m[1]}/${location.pathname.split("/")[1] || m[1] + ".github.io"}`;
}
const repoName = () => store.get("rl-repo") || guessRepo();
const token = () => store.get("rl-token");

/* ---------- GitHub ---------- */
class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function github(path, { method = "GET", body, raw } = {}) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${repoName()}${path}`, {
      method,
      cache: "no-store",
      headers: { Authorization: `Bearer ${token()}`, Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new GitHubError(0, "Couldn't reach GitHub. Check your internet connection, then try again.");
  }
  if (res.ok) return raw ? res.text() : res.json();
  const detail = (await res.json().catch(() => ({}))).message || "";
  throw new GitHubError(res.status, {
    401: "GitHub didn't accept your key. It may have expired. Make a new one and save it in Settings.",
    403: `GitHub refused. Check that your key has "Contents: Read and write" permission. GitHub said: ${detail}`,
    404: `Your key can't open ${repoName()}. Check the repository name in Settings, and that the key includes this repository.`,
  }[res.status] || `GitHub returned error ${res.status}${detail && `: ${detail.replace(/\.$/, "")}`}.`);
}

const toBase64 = (blob) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.split(",")[1] || "");
  r.onerror = () => no(new Error("This file couldn't be read. Choose it again."));
  r.readAsDataURL(blob);
});

// Saves everything as one commit. `change` receives the newest project list and
// returns the new one, so work saved from another computer is not overwritten.
async function commit(message, change, { add = [], remove = [], progress = () => {} } = {}) {
  const { default_branch: branch } = await github("");
  const ref = `/git/refs/heads/${encodeURIComponent(branch)}`;
  const files = [];
  for (const [i, f] of add.entries()) {
    progress(`Uploading file ${i + 1} of ${add.length}…`);
    const { sha } = await github("/git/blobs", { method: "POST", body: { content: await toBase64(f.blob), encoding: "base64" } });
    files.push({ path: f.path, mode: "100644", type: "blob", sha });
  }
  progress("Saving…");
  for (let attempt = 0; ; attempt++) {
    const head = (await github(`/git/ref/heads/${encodeURIComponent(branch)}`)).object.sha;
    const base = (await github(`/git/commits/${head}`)).tree.sha;
    const all = (await github(`/git/trees/${base}?recursive=1`)).tree;
    const existing = new Set(all.map((t) => t.path));
    const list = existing.has("projects.json")
      ? JSON.parse(await github(`/contents/projects.json?ref=${head}`, { raw: true })) : [];
    const next = change(list);
    const tree = [
      ...files,
      ...remove.filter((p) => existing.has(p)).map((path) => ({ path, mode: "100644", type: "blob", sha: null })),
      { path: "projects.json", mode: "100644", type: "blob", content: JSON.stringify(next, null, 2) + "\n" },
    ];
    const newTree = await github("/git/trees", { method: "POST", body: { base_tree: base, tree } });
    const made = await github("/git/commits", { method: "POST", body: { message, tree: newTree.sha, parents: [head] } });
    try {
      await github(ref, { method: "PATCH", body: { sha: made.sha } });
      return next;
    } catch (e) {
      // Someone saved at the same moment: read the newest list and try again.
      if (![409, 422].includes(e.status) || attempt >= 2) throw e;
    }
  }
}

/* ---------- Data ---------- */
let projects = [];
let loadError = "";
const localUrls = new Map(); // files just uploaded, shown until GitHub Pages catches up

async function load() {
  loadError = "";
  if (token() && repoName()) {
    try { projects = JSON.parse(await github("/contents/projects.json", { raw: true })); return; }
    catch (e) { loadError = e.message; }
  }
  try {
    const res = await fetch(`projects.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error();
    projects = await res.json();
  } catch {
    loadError = location.protocol === "file:"
      ? "You opened this page from your computer. Put the files on GitHub and open the site's web address instead."
      : "The list of circuits and machines (projects.json) couldn't be loaded. Refresh the page. If that doesn't help, check that the file is in your repository.";
  }
}

const isSafePath = (p) => /^media\/[\w./-]+$/.test(p) && !p.includes("..");

// Just after publishing, new files aren't on the site yet, so fall back to GitHub's copy.
function mediaNode(tag, src, props = {}) {
  const node = el(tag, props);
  if (!isSafePath(src)) return node;
  node.addEventListener("error", () => {
    if (repoName() && !node.dataset.retried) {
      node.dataset.retried = "1";
      node.src = `https://raw.githubusercontent.com/${repoName()}/HEAD/${src}`;
    }
  });
  node.src = localUrls.get(src) || src + (tag === "video" ? "#t=0.1" : "");
  return node;
}

function cover(p) {
  const m = p.media.find((x) => x.type === "image") || p.media[0];
  if (!m) return el("div", { class: "shot" }, "No pictures yet");
  const still = m.type === "image" ? m.src : m.poster;
  if (m.parts && !still) return el("div", { class: "shot" }, "Video");
  const node = still ? mediaNode("img", still, { alt: "", loading: "lazy" })
    : m.type === "video" ? mediaNode("video", m.src, { muted: true, preload: "metadata", playsinline: true, tabindex: "-1" })
    : el("img", { src: `https://i.ytimg.com/vi/${m.id}/hqdefault.jpg`, alt: "", loading: "lazy" });
  return el("div", { class: "shot" }, node);
}

const sorted = () => [...projects].sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.created || "").localeCompare(a.created || ""));
// Every uploaded file a project uses, including its tutorial
const filesOf = (p) => [...p.media, ...(p.steps || []), p.tutorialVideo || {}]
  .flatMap((m) => [m.src, m.poster, ...(m.parts || [])]).filter(Boolean);
const summary = (p) => [p.type, niceDate(p.date)].filter(Boolean).join(", ");

/* ---------- Pages ---------- */
const filter = { type: "", text: "" };

function homePage() {
  const list = sorted();
  // Fill whole rows, so every row of lamps reaches the main wire
  const many = list.length > 60;
  const slots = many ? Math.ceil(list.length / 20) * 20 : Math.max(30, Math.ceil(list.length / 10) * 10);
  const lamps = el("div", { class: many ? "lamps many" : "lamps" });
  // The hint always keeps its space, and a lamp's name is laid over it, so nothing moves on hover
  const hint = el("span", {}, list.length
    ? `${list.length} ${list.length === 1 ? "lamp" : "lamps"} on the wall, one for each circuit or machine. Pick a lamp to open it.`
    : "Every circuit or machine you record lights a redstone lamp on this wall.");
  const lampName = el("span", { class: "lamp-name" });
  const readout = el("p", { class: "readout", "aria-hidden": "true" }, hint, lampName);
  const showName = (name) => { lampName.textContent = name; readout.classList.toggle("naming", Boolean(name)); };
  const count = el("p", { class: "meta", role: "status", style: null });
  const grid = el("ul", { class: "grid" });
  const idle = () => showName("");

  const draw = () => {
    const q = filter.text.trim().toLowerCase();
    const shown = new Set(list.filter((p) => (!filter.type || p.type === filter.type) &&
      (!q || [p.title, p.type, p.description, p.how, p.problems, p.version, p.edition, p.status, ...(p.steps || []).map((s) => s.text)].join(" ").toLowerCase().includes(q))));
    lamps.replaceChildren(
      ...[...list].reverse().map((p) => el("div", { class: "cell" }, el("a", {
        class: shown.has(p) ? "lamp lit" : "lamp", href: `#/p/${p.id}`, "aria-label": p.title,
        onmouseenter: () => showName(p.title), onfocus: () => showName(p.title),
        onmouseleave: idle, onblur: idle,
      }))),
      ...Array.from({ length: slots - list.length }, () => el("div", { class: "cell", "aria-hidden": "true" }, el("div", { class: "lamp socket" }))));
    [...lamps.children].forEach((lamp, i) => lamp.style.setProperty("--i", Math.min(i, 30))); // lamps light one after another
    grid.replaceChildren(...list.filter((p) => shown.has(p)).map((p) => el("li", {},
      el("span", { class: p.status === "Working" ? "repeater on" : "repeater", "aria-hidden": "true" }),
      el("a", { class: "item", href: `#/p/${p.id}` }, cover(p), el("h2", {}, p.title),
        el("p", { class: "meta" }, summary(p), p.status && p.status !== "Working" ? `. ${p.status}` : "", p.steps?.length || p.tutorialVideo ? ". Has a tutorial" : ""),
        el("p", { class: "say" }, p.description)))));
    count.textContent = shown.size ? "" : "No circuits and machines match. Try another word or turn the filter off.";
  };

  const types = [...new Set(list.map((p) => p.type).filter(Boolean))].sort();
  if (!types.includes(filter.type)) filter.type = "";
  const switches = types.map((t) => el("button", {
    class: "switch", type: "button", "aria-pressed": String(filter.type === t),
    onclick: () => {
      filter.type = filter.type === t ? "" : t;
      switches.forEach((b) => b.setAttribute("aria-pressed", String(b.textContent === filter.type)));
      draw();
    },
  }, t));

  idle(); draw();
  const body = el("div", { class: "wrap" });
  if (loadError) body.append(el("p", { class: "error", style: null }, loadError));
  if (list.length) {
    body.append(el("div", { class: "tools" },
      el("input", { type: "search", placeholder: "Search circuits and machines", "aria-label": "Search circuits and machines", value: filter.text, oninput: (e) => { filter.text = e.target.value; draw(); } }),
      switches), count, grid);
  } else if (!loadError) {
    body.append(el("div", { class: "empty" }, el("h2", {}, "No circuits and machines yet"),
      el("p", {}, token() ? "Add your first build: give it a name, drop in some screenshots or a video, and write what it does." : "Check back soon. If this is your site, sign in to add your first build."),
      token() ? el("a", { class: "btn", href: "#/new" }, "Add a circuit or machine") : el("a", { href: "#/settings" }, "Owner sign-in")));
  }
  return [el("section", { class: "wall" }, el("div", { class: "wrap" },
    el("div", {}, el("h1", { tabindex: "-1" }, "My redstone circuits and machines"), readout), lamps)), body];
}

const sizeOf = (m) => `${Math.max(1, Math.round(m.size / 1048576))} MB`;

// Downloads every part of a split video and joins them back into the original file
async function joinParts(m, progress) {
  const ready = localUrls.get(m.parts[0]);
  if (ready) return ready;
  const chunks = [];
  let got = 0;
  for (const path of m.parts) {
    if (!isSafePath(path)) throw new Error();
    let res = await fetch(path).catch(() => null);
    if (!res?.ok && repoName()) res = await fetch(`https://raw.githubusercontent.com/${repoName()}/HEAD/${path}`);
    if (!res?.ok) throw new Error();
    const reader = res.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      chunks.push(r.value); got += r.value.length;
      progress(Math.min(99, Math.floor(got / m.size * 100)));
    }
  }
  if (got !== m.size) throw new Error();
  const url = URL.createObjectURL(new Blob(chunks, { type: m.mime }));
  localUrls.set(m.parts[0], url);
  return url;
}

function splitPlayer(m, name) {
  const text = el("span", { role: "status" });
  const btn = el("button", { class: "btn", type: "button", onclick: async () => {
    btn.disabled = true; text.textContent = "Loading… 0%";
    try {
      const url = await joinParts(m, (n) => { text.textContent = `Loading… ${n}%`; });
      const video = el("video", { src: url, controls: true, playsinline: true, "aria-label": name });
      video.addEventListener("error", () => {
        video.replaceWith(box); btn.disabled = false;
        text.textContent = "This browser can't play this video. Try another browser, such as Chrome or Safari.";
      }, { once: true });
      box.replaceWith(video); video.focus();
      video.play().catch(() => { /* the person can press play */ });
    } catch { btn.disabled = false; text.textContent = "The video couldn't be loaded. Check your internet connection and try again."; }
  } }, `Play video (${sizeOf(m)})`);
  const box = el("div", { class: "shot split", role: "group", "aria-label": name }, m.poster && mediaNode("img", m.poster, { alt: "" }), el("div", { class: "split-bar" }, btn, text));
  return box;
}

function player(m, name) {
  if (m.parts) return splitPlayer(m, name);
  return m.type === "video" ? mediaNode("video", m.src, { controls: true, preload: "metadata", playsinline: true, "aria-label": name, poster: m.poster && isSafePath(m.poster) ? localUrls.get(m.poster) || m.poster : null })
    : el("iframe", { src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(m.id)}`, title: name, loading: "lazy", allow: "fullscreen; encrypted-media; picture-in-picture", allowfullscreen: true, referrerpolicy: "strict-origin-when-cross-origin" });
}

function projectPage(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) return [el("div", { class: "wrap empty" }, el("h2", {}, "Circuit or machine not found"), el("p", {}, loadError || "It may have been deleted, or the link is wrong."), el("a", { class: "btn", href: "#/" }, "See all circuits and machines"))];
  document.title = `${p.title} | Redstone Log`;

  const media = p.media.map((m, i) => el("figure", {},
    m.type === "image" ? mediaNode("img", m.src, { alt: m.caption || `${p.title}, screenshot ${i + 1}` })
      : player(m, m.caption || `${p.title}, video ${i + 1}`),
    m.caption && el("figcaption", {}, m.caption)));

  const section = (title, text) => text ? [el("h2", {}, title), el("p", { class: "prose" }, text)] : [];
  const facts = [["Status", p.status], ["Game", [p.edition, p.version].filter(Boolean).join(" ")], ["Size", p.size]].filter((f) => f[1]);
  const notes = el("div", { class: "notes" },
    section("What it does", p.description), section("How it works", p.how), section("Problems and fixes", p.problems),
    facts.length > 0 && el("dl", {}, facts.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    token() && el("div", { class: "row" }, el("a", { class: "btn plain", href: `#/edit/${p.id}` }, "Edit build"),
      el("button", { class: "link", type: "button", onclick: () => confirmDelete(p) }, "Delete build")));

  const steps = p.steps || [];
  const film = p.tutorialVideo;
  const tutorial = (steps.length > 0 || film) && el("section", { class: "tutorial" },
    el("h2", { tabindex: "-1" }, steps.length ? "Build it step by step" : "Video tutorial"),
    film && el("figure", { class: "film" }, player(film, `Video tutorial for ${p.title}`)),
    steps.length > 0 && el("ol", {}, steps.map((s, i) => el("li", { class: s.src ? "step" : "step no-picture" },
      el("div", {}, el("h3", {}, `Step ${i + 1}`), s.text && el("p", { class: "prose" }, s.text)),
      s.src && mediaNode("img", s.src, { alt: `Picture for step ${i + 1}`, loading: "lazy" })))));
  const jump = tutorial && el("button", { class: "link", type: "button", onclick: () => { const h = $("h2", tutorial); h.scrollIntoView(); h.focus({ preventScroll: true }); } }, `Go to the tutorial (${[film && "video", steps.length > 0 && `${steps.length} ${steps.length === 1 ? "step" : "steps"}`].filter(Boolean).join(" and ")})`);

  return [el("article", { class: "wrap project" }, el("a", { href: "#/" }, "All circuits and machines"),
    el("h1", { tabindex: "-1" }, p.title), el("p", { class: "meta" }, summary(p)), jump,
    el("div", { class: media.length ? "cols" : "cols single" }, media.length > 0 && el("div", { class: "media" }, media), notes), tutorial)];
}

function confirmDelete(p) {
  const err = el("p", { class: "error" });
  const yes = el("button", { class: "btn", type: "button", onclick: async () => {
    yes.disabled = true; err.textContent = "";
    try {
      const files = filesOf(p);
      projects = await commit(`Delete: ${p.title}`, (list) => list.filter((x) => x.id !== p.id), { remove: files });
      box.close(); say("Build deleted. Visitors will stop seeing it in a minute or two."); location.hash = "#/";
    } catch (e) { err.textContent = e.message; yes.disabled = false; }
  } }, "Delete build");
  const box = el("dialog", { onclose: () => box.remove() }, el("h2", {}, `Delete ${p.title}?`),
    el("p", {}, "This removes its notes, tutorial, screenshots and videos from the site. Old copies stay in your repository's history on GitHub."),
    err, el("div", { class: "row" }, yes, el("button", { class: "btn plain", type: "button", onclick: () => box.close() }, "Keep it")));
  document.body.append(box); box.showModal();
}

/* ---------- Add and edit ---------- */
let dirty = false;

async function shrinkImage(file) {
  if (file.type === "image/gif") return { blob: file, ext: "gif" }; // keeps the animation
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error(`${file.name} isn't a picture this browser can read. Use a PNG or JPG.`); }
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
  const c = el("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const make = (type) => new Promise((ok) => c.toBlob(ok, type, 0.9));
  let blob = await make("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await make("image/jpeg"); // older Safari
  if (!blob) throw new Error(`${file.name} is too large for this browser to open.`);
  return { blob, ext: blob.type === "image/webp" ? "webp" : "jpg" };
}

const isBig = (m) => Boolean(m?.blob) && m.type === "video" && m.blob.size > PART_MB * 1048576;

// Checks that this browser can play a video, and copies its starting frame to use as the cover
const inspectVideo = (url) => new Promise((done) => {
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.playsInline = true;
  const end = (ok, shot = null) => { clearTimeout(stop); v.removeAttribute("src"); v.load(); done({ ok, shot }); };
  const stop = setTimeout(() => end(v.readyState >= 1 && v.videoWidth > 0), 15000);
  v.addEventListener("error", () => { if (v.hasAttribute("src")) end(false); });
  v.addEventListener("loadeddata", () => {
    if (!v.videoWidth) { end(false); return; } // sound only: the picture can't be decoded
    v.addEventListener("seeked", () => {
      try {
        const c = el("canvas"), k = Math.min(1, 1280 / v.videoWidth);
        c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        c.toBlob((shot) => end(true, shot), "image/jpeg", 0.85);
      } catch { end(true); }
    }, { once: true });
    v.currentTime = 0.05;
  }, { once: true });
  v.src = url;
});

const cantPlay = (name) => `${name} uses a video format this browser can't play, so visitors might not see it either. Save it as an H.264 MP4 and add that instead. On a Mac, open it in QuickTime Player, choose File, Export As, then 1080p, and pick H.264 if it asks.`;

async function openVideo(file) {
  const url = URL.createObjectURL(file);
  const { ok, shot } = await inspectVideo(url);
  if (!ok) { URL.revokeObjectURL(url); throw new Error(cantPlay(file.name)); }
  return { url, shot, poster: shot && URL.createObjectURL(shot) };
}

function checkVideo(f) {
  if (!f.type.startsWith("video/")) throw new Error(`${f.name} isn't a video.`);
  if (f.size > MAX_VIDEO_MB * 1048576) throw new Error(`${f.name} is ${Math.ceil(f.size / 1048576)} MB. Videos can be up to ${MAX_VIDEO_MB} MB. Trim it, or put it on YouTube and paste the link instead.`);
  const ext = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" }[f.type];
  if (!ext) throw new Error(`${f.name} is a video type that browsers can't play. Use MP4 or WebM.`);
  return ext;
}

function formPage(id) {
  if (!token() || !repoName()) return settingsPage("Only the site's owner can add or change circuits and machines. If that's you, connect with your GitHub key.");
  const old = id && projects.find((x) => x.id === id);
  if (id && !old) return projectPage(id);

  const draftKey = `rl-draft-${id || "new"}`;
  let draft = {};
  try { draft = JSON.parse(store.get(draftKey) || "{}"); } catch { /* ignore a broken draft */ }
  const start = { date: today(), status: "Working", edition: "Java", ...old, ...draft };
  let items = old ? old.media.map((m) => ({ ...m })) : [];

  const field = (label, name, node, hint) => {
    node.name = name; if (start[name]) node.value = start[name];
    return el("label", { class: "field" }, el("span", {}, label), node, hint && el("span", { class: "hint", style: null }, hint));
  };
  const select = (options) => el("select", {}, options.map((o) => el("option", { value: o }, o)));
  const fileList = el("ul", { class: "files" });
  const mediaError = el("p", { class: "error", role: "alert" });
  const checking = el("p", { class: "progress", role: "status" });
  const formError = el("p", { class: "error", role: "alert" });
  const progress = el("p", { class: "progress", role: "status" });

  const drawItems = () => {
    fileList.replaceChildren(...items.map((m, i) => {
      const move = (by) => { [items[i], items[i + by]] = [items[i + by], items[i]]; dirty = true; drawItems(); };
      const thumb = m.type === "youtube" ? el("img", { src: `https://i.ytimg.com/vi/${m.id}/hqdefault.jpg`, alt: "" })
        : m.parts ? (m.poster ? mediaNode("img", m.poster, { alt: "" }) : "Video")
        : m.url ? (m.poster ? el("img", { src: m.poster, alt: "" }) : el(m.type === "image" ? "img" : "video", { src: m.url, alt: "", muted: true }))
        : mediaNode(m.type === "image" ? "img" : "video", m.src, { alt: "", muted: true });
      return el("li", {}, el("div", { class: "shot" }, thumb), el("div", {},
        el("input", { type: "text", maxlength: "200", placeholder: "Caption (optional)", "aria-label": `Caption for item ${i + 1}`, value: m.caption || "", oninput: (e) => { m.caption = e.target.value; dirty = true; } }),
        el("div", { class: "mini" },
          el("button", { type: "button", class: "link", disabled: i === 0, onclick: () => move(-1) }, "Move up"),
          el("button", { type: "button", class: "link", disabled: i === items.length - 1, onclick: () => move(1) }, "Move down"),
          el("button", { type: "button", class: "link", onclick: () => { items.splice(i, 1); dirty = true; drawItems(); } }, "Remove"))));
    }));
  };

  let busy = 0;
  const addFiles = async (files) => {
    const problems = [];
    mediaError.textContent = ""; busy++; save.disabled = true;
    for (const f of files) {
      try {
        if (f.type.startsWith("image/")) {
          const { blob, ext } = await shrinkImage(f);
          items.push({ type: "image", blob, ext, url: URL.createObjectURL(blob), caption: "" });
        } else if (f.type.startsWith("video/")) {
          const ext = checkVideo(f);
          checking.textContent = `Checking ${f.name}…`;
          items.push({ type: "video", blob: f, ext, ...await openVideo(f), caption: "" });
        } else throw new Error(`${f.name} isn't a picture or video.`);
        dirty = true;
      } catch (e) { problems.push(e.message); }
    }
    checking.textContent = "";
    if (!--busy) save.disabled = false;
    mediaError.textContent = problems.join(" ");
    drawItems();
  };

  /* Video tutorial: one uploaded video or one YouTube link */
  let film = old?.tutorialVideo ? { ...old.tutorialVideo } : null;
  const filmError = el("p", { class: "error", role: "alert" });
  const filmBox = el("div", { class: "filmbox" });
  const setFilm = (f) => { film = f; dirty = true; filmError.textContent = ""; drawFilm(); };
  const filmChecking = el("p", { class: "progress", role: "status" });
  const pickFilm = async (f) => {
    if (!f) return;
    filmError.textContent = ""; busy++; save.disabled = true;
    try {
      const ext = checkVideo(f);
      filmChecking.textContent = `Checking ${f.name}…`;
      setFilm({ type: "video", blob: f, ext, ...await openVideo(f) });
    } catch (e) { filmError.textContent = e.message; }
    filmChecking.textContent = "";
    if (!--busy) save.disabled = false;
  };
  const filmLink = el("input", { type: "text", inputmode: "url", placeholder: "https://youtu.be/…", "aria-label": "YouTube link for the video tutorial" });
  const addFilmLink = () => {
    const vid = youtubeId(filmLink.value.trim());
    if (!vid) { filmError.textContent = "That isn't a YouTube video link. Copy the link from the video's Share button."; return false; }
    filmLink.value = ""; setFilm({ type: "youtube", id: vid }); return true;
  };
  filmLink.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addFilmLink(); } });
  const drawFilm = () => {
    if (film) {
      filmBox.replaceChildren(el("div", { class: "shot" }, film.type === "youtube" ? el("img", { src: `https://i.ytimg.com/vi/${film.id}/hqdefault.jpg`, alt: "YouTube video" })
        : film.parts ? (film.poster ? mediaNode("img", film.poster, { alt: "Video tutorial" }) : `Video (${sizeOf(film)})`)
        : film.url ? el("video", { src: film.url, controls: true, preload: "metadata", poster: film.poster }) : mediaNode("video", film.src, { controls: true, preload: "metadata" })),
        el("button", { class: "link", type: "button", onclick: () => setFilm(null) }, "Remove video tutorial"));
      return;
    }
    const pick = el("input", { type: "file", accept: "video/*", "aria-label": "Choose a video tutorial", onchange: () => { const f = pick.files[0]; pick.value = ""; pickFilm(f); } });
    const zone = el("label", { class: "drop" }, "Drop one video here, or choose it.", pick);
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); pickFilm(e.dataTransfer.files[0]); });
    filmBox.replaceChildren(zone, el("div", { class: "field" }, el("span", {}, "Or use a YouTube video"), filmLink,
      el("button", { class: "link", type: "button", onclick: addFilmLink }, "Use this link")));
  };

  /* Tutorial steps: each has text, a picture, or both */
  let steps = (old?.steps || []).map((s) => ({ ...s }));
  const stepList = el("ol", { class: "files steps" });
  const stepError = el("p", { class: "error", role: "alert" });
  const setPicture = async (s, file) => {
    if (!file) return;
    stepError.textContent = ""; busy++; save.disabled = true;
    try {
      if (!file.type.startsWith("image/")) throw new Error(`${file.name} isn't a picture. Each step takes one picture.`);
      const { blob, ext } = await shrinkImage(file);
      Object.assign(s, { blob, ext, url: URL.createObjectURL(blob), src: undefined });
      dirty = true;
    } catch (e) { stepError.textContent = e.message; }
    if (!--busy) save.disabled = false;
    drawSteps();
  };
  const drawSteps = () => {
    stepList.replaceChildren(...steps.map((s, i) => {
      const n = i + 1, has = s.url || s.src;
      const move = (by) => { [steps[i], steps[i + by]] = [steps[i + by], steps[i]]; dirty = true; drawSteps(); };
      const pick = el("input", { type: "file", accept: "image/*", "aria-label": `${has ? "Change" : "Add"} picture for step ${n}`, onchange: () => setPicture(s, pick.files[0]) });
      return el("li", {
        ondragover: (e) => e.preventDefault(),
        ondrop: (e) => { e.preventDefault(); setPicture(s, e.dataTransfer.files[0]); },
        onpaste: (e) => { const f = e.clipboardData?.files[0]; if (f) { e.preventDefault(); e.stopPropagation(); setPicture(s, f); } },
      },
        el("div", {}, el("div", { class: "shot" }, s.url ? el("img", { src: s.url, alt: "" }) : s.src ? mediaNode("img", s.src, { alt: "" }) : "No picture"),
          el("label", { class: "pick" }, has ? "Change picture" : "Add picture", pick)),
        el("div", {}, el("h3", {}, `Step ${n}`),
          el("textarea", { maxlength: "2000", "aria-label": `Instructions for step ${n}`, placeholder: "What to do in this step", oninput: (e) => { s.text = e.target.value; } }, s.text || ""),
          el("div", { class: "mini" },
            el("button", { type: "button", class: "link", disabled: i === 0, onclick: () => move(-1) }, "Move up"),
            el("button", { type: "button", class: "link", disabled: n === steps.length, onclick: () => move(1) }, "Move down"),
            has && el("button", { type: "button", class: "link", onclick: () => { s.blob = s.url = s.src = undefined; dirty = true; drawSteps(); } }, "Remove picture"),
            el("button", { type: "button", class: "link", onclick: () => { steps.splice(i, 1); dirty = true; drawSteps(); } }, "Remove step"))));
    }));
    addStep.textContent = steps.length ? "Add another step" : "Add the first step";
  };
  const addStep = el("button", { class: "btn plain", type: "button", onclick: () => { steps.push({ text: "" }); dirty = true; drawSteps(); $("li:last-child textarea", stepList).focus(); } });

  const picker = el("input", { type: "file", accept: "image/*,video/*", multiple: true, onchange: () => { const f = [...picker.files]; picker.value = ""; addFiles(f); } });
  const drop = el("label", { class: "drop" }, "Drop screenshots and videos here, or choose them. You can also paste a screenshot.", picker);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles([...e.dataTransfer.files]); });

  const yt = el("input", { type: "text", inputmode: "url", placeholder: "https://youtu.be/…", "aria-label": "YouTube link" });
  const addYt = () => {
    const vid = youtubeId(yt.value.trim());
    if (!vid) { mediaError.textContent = "That isn't a YouTube video link. Copy the link from the video's Share button."; return false; }
    mediaError.textContent = ""; items.push({ type: "youtube", id: vid, caption: "" }); yt.value = ""; dirty = true; drawItems(); return true;
  };
  yt.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addYt(); } });

  const label = old ? "Save changes" : "Publish build";
  const save = el("button", { class: "btn", type: "submit" }, label);
  const names = ["title", "date", "type", "status", "edition", "version", "size", "description", "how", "problems"];
  const values = () => Object.fromEntries(names.map((n) => [n, form.elements[n].value.trim()]));

  const form = el("form", {
    novalidate: true,
    oninput: (e) => { dirty = true; if (names.includes(e.target.name)) store.set(draftKey, JSON.stringify(values())); },
    onpaste: (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } },
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      formError.textContent = "";
      const v = values();
      const missing = !v.title ? ["title", "Give your build a name."] : !v.description ? ["description", "Write a sentence or two about what it does."] : !v.date ? ["date", "Pick the date you built it."] : null;
      if (missing) { formError.textContent = missing[1]; form.elements[missing[0]].focus(); return; }
      if (yt.value.trim() && !addYt()) { yt.focus(); return; }
      if (!film && filmLink.value.trim() && !addFilmLink()) { filmLink.focus(); return; }

      save.disabled = true; save.textContent = old ? "Saving…" : "Publishing…";
      // Freeze the form so nothing changes halfway through the upload.
      const sets = form.querySelectorAll("fieldset"); sets.forEach((s) => { s.disabled = true; });
      const stamp = Date.now().toString(36);
      let pid = old?.id || slugify(v.title);
      if (!old && projects.some((p) => p.id === pid)) pid += `-${stamp}`;
      const add = [];
      // Small videos are stored whole. Big ones are cut into parts that GitHub accepts.
      const storeVideo = (m, base) => {
        const poster = m.shot ? { poster: `${base}-poster.jpg` } : {};
        if (m.shot) add.push({ path: poster.poster, blob: m.shot, url: m.poster });
        if (!isBig(m)) {
          add.push({ path: `${base}.${m.ext}`, blob: m.blob, url: m.url });
          return { type: "video", src: `${base}.${m.ext}`, ...poster };
        }
        const step = PART_MB * 1048576, parts = [];
        for (let at = 0; at < m.blob.size; at += step) {
          const path = `${base}-part-${parts.length + 1}.bin`;
          add.push({ path, blob: m.blob.slice(at, at + step), url: at ? null : m.url });
          parts.push(path);
        }
        return { type: "video", parts, size: m.blob.size, mime: m.ext === "webm" ? "video/webm" : "video/mp4", ...poster };
      };
      const media = items.map((m, i) => {
        const caption = (m.caption || "").trim();
        if (m.type === "youtube") return { type: m.type, id: m.id, caption };
        if (!m.blob) return { ...m, caption };
        if (m.type === "video") return { ...storeVideo(m, `media/${pid}/${stamp}-${i + 1}`), caption };
        const path = `media/${pid}/${stamp}-${i + 1}.${m.ext}`;
        add.push({ path, blob: m.blob, url: m.url });
        return { type: m.type, src: path, caption };
      });
      const tutorial = steps.filter((s) => s.text.trim() || s.url || s.src).map((s, i) => {
        const text = s.text.trim();
        if (!s.blob) return s.src ? { text, src: s.src } : { text };
        const path = `media/${pid}/${stamp}-step-${i + 1}.${s.ext}`;
        add.push({ path, blob: s.blob, url: s.url });
        return { text, src: path };
      });
      let tutorialVideo = null;
      if (film?.type === "youtube") tutorialVideo = { type: "youtube", id: film.id };
      else if (film?.blob) tutorialVideo = storeVideo(film, `media/${pid}/${stamp}-tutorial`);
      else if (film) tutorialVideo = { ...film };
      const keep = new Set(filesOf({ media, steps: tutorial, tutorialVideo }));
      const remove = old ? filesOf(old).filter((s) => !keep.has(s)) : [];
      const entry = { id: pid, ...v, media, steps: tutorial, tutorialVideo, created: old?.created || new Date().toISOString() };
      try {
        projects = await commit(`${old ? "Update" : "Add"}: ${v.title}`, (list) => {
          const at = list.findIndex((p) => p.id === pid);
          if (at < 0) return [...list, entry];
          if (!old) throw new Error("A build with this name was just added from another computer. Change the name and try again.");
          return list.map((p, i) => (i === at ? entry : p));
        }, { add, remove, progress: (t) => { progress.textContent = t; } });
        add.forEach((f) => { if (f.url) localUrls.set(f.path, f.url); });
        store.del(draftKey); dirty = false;
        say(`${old ? "Changes saved" : "Build published"}. Visitors will see it in a minute or two.`);
        location.hash = `#/p/${pid}`;
      } catch (err) {
        formError.textContent = `${err.message} Nothing was published, and your build is still here.`;
        progress.textContent = ""; sets.forEach((s) => { s.disabled = false; });
        save.disabled = false; save.textContent = label;
      }
    },
  },
    el("h1", { tabindex: "-1" }, old ? `Edit ${old.title}` : "Add a circuit or machine"),
    el("fieldset", {}, el("legend", {}, "The build"),
      field("Name", "title", el("input", { type: "text", maxlength: "100", autocomplete: "off" })),
      field("What it does", "description", el("textarea")),
      el("div", { class: "pair" },
        field("Type", "type", el("input", { type: "text", list: "types", maxlength: "40", autocomplete: "off" }), "Pick one or type your own."),
        field("Date built", "date", el("input", { type: "date" })),
        field("Status", "status", select(STATUSES))),
      el("datalist", { id: "types" }, [...new Set([...TYPES, ...projects.map((p) => p.type).filter(Boolean)])].map((t) => el("option", { value: t })))),
    el("fieldset", {}, el("legend", {}, "Screenshots and videos"), drop, checking, mediaError, fileList,
      el("div", { class: "field" }, el("span", {}, "Add a YouTube video"), yt,
        el("button", { class: "link", type: "button", onclick: addYt }, "Add this link")),
      el("p", { class: "hint" }, `The first screenshot is the cover. Videos can be up to ${MAX_VIDEO_MB} MB.`)),
    el("fieldset", {}, el("legend", {}, "More notes (optional)"),
      field("How it works", "how", el("textarea"), "The circuits, the timing, the order things happen in."),
      field("Problems and fixes", "problems", el("textarea"), "What broke, and how you fixed it."),
      el("div", { class: "pair" },
        field("Edition", "edition", select(["Java", "Bedrock"])),
        field("Game version", "version", el("input", { type: "text", maxlength: "30" })),
        field("Size in blocks", "size", el("input", { type: "text", maxlength: "40", placeholder: "9 × 5 × 7" })))),
    el("fieldset", {}, el("legend", {}, "Video tutorial (optional)"),
      el("p", { class: "hint" }, `Show how to build it in one video, up to ${MAX_VIDEO_MB} MB. For a longer one, use YouTube.`),
      filmBox, filmChecking, filmError),
    el("fieldset", {}, el("legend", {}, "Step-by-step tutorial (optional)"),
      el("p", { class: "hint" }, "Show other people how to build it. Give each step a picture and say what to do."),
      stepList, stepError, addStep),
    formError, el("div", { class: "row" }, save, el("a", { href: old ? `#/p/${id}` : "#/" }, "Cancel"), progress));

  drawItems(); drawFilm(); drawSteps();
  return [el("div", { class: "wrap" }, form)];
}

/* ---------- Settings ---------- */
function settingsPage(message) {
  const on = Boolean(token());
  const repo = el("input", { type: "text", value: repoName(), placeholder: "your-name/redstone-log", autocomplete: "off", spellcheck: "false" });
  const key = el("input", { type: "password", autocomplete: "off", placeholder: on ? "Saved. Paste a new key to replace it." : "github_pat_…" });
  const keep = el("input", { type: "checkbox" }); keep.checked = true;
  const err = el("p", { class: "error", role: "alert" });
  const btn = el("button", { class: "btn", type: "submit" }, on ? "Save settings" : "Connect");

  const form = el("form", { novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    const name = repo.value.trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) { err.textContent = "Write the repository as your-name/repository-name."; return; }
    const newKey = key.value.trim();
    if (!newKey && !on) { err.textContent = "Paste your GitHub key."; return; }
    const before = [store.get("rl-repo"), token()];
    btn.disabled = true;
    store.set("rl-repo", name);
    if (newKey) { store.del("rl-token"); store.set("rl-token", newKey, keep.checked); }
    try {
      const info = await github("");
      if (info.permissions && !info.permissions.push) throw new Error("This key can read the repository but can't add to it. Give it \"Contents: Read and write\" permission.");
      await load(); say(`Connected to ${name}.`);
      if (location.hash === "#/new") render(); else location.hash = "#/new";
    } catch (x) {
      store.del("rl-repo"); store.del("rl-token");
      if (before[0]) store.set("rl-repo", before[0]);
      if (before[1]) store.set("rl-token", before[1]);
      err.textContent = x.message; btn.disabled = false;
    }
  } },
    el("label", { class: "field" }, el("span", {}, "Repository"), repo),
    el("label", { class: "field" }, el("span", {}, "GitHub key"), key),
    el("label", { class: "check" }, keep, "Remember the key on this computer"),
    err, el("div", { class: "row" }, btn, on && el("button", { class: "link", type: "button", onclick: () => { store.del("rl-token"); say("Disconnected. The key is gone from this browser."); render(); } }, "Disconnect")));

  return [el("div", { class: "wrap settings" }, el("h1", { tabindex: "-1" }, on ? "Settings" : "Owner sign-in"),
    el("p", {}, message || (on ? "This browser can add, edit and delete circuits and machines." : "Only the site's owner needs this. Anyone can look at the circuits and machines without connecting.")),
    el("h2", { style: null }, "How to get a key"),
    el("ol", {},
      el("li", {}, "Open ", el("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener" }, "GitHub's new token page"), " and give the token a name."),
      el("li", {}, "Under Repository access, choose Only select repositories and pick this site's repository."),
      el("li", {}, "Under Permissions, add Contents and set it to Read and write."),
      el("li", {}, "Generate the token, copy it, and paste it below.")),
    el("p", { class: "hint" }, "Treat the key like a password. It stays in this browser and is only sent to GitHub. Don't remember it on a shared computer."),
    form)];
}

/* ---------- Moving between pages ---------- */
function say(text) { $("#notice").textContent = text; fresh = true; }
let fresh = false;      // keep a new message through the next page change
let current = location.hash;

function render() {
  document.title = "Redstone Log";
  // Only the owner sees the button. GitHub itself rejects changes made without the key.
  $("#add").hidden = !token();
  $("#owner").textContent = token() ? "Settings" : "Owner sign-in";
  const [, page, id] = location.hash.split("/");
  const pages = { p: () => projectPage(id), new: () => formPage(), edit: () => formPage(id), settings: () => settingsPage() };
  main.replaceChildren(...(pages[page] || homePage)());
  if (fresh) fresh = false; else $("#notice").textContent = "";
}

addEventListener("hashchange", () => {
  if (location.hash === current) return;
  if (dirty && !confirm("Leave this page? Your writing is kept as a draft, but added screenshots, videos, captions and tutorials will be lost.")) {
    history.replaceState(null, "", current || "#/");
    return;
  }
  dirty = false; current = location.hash;
  render(); scrollTo(0, 0); $("h1", main)?.focus({ preventScroll: true });
});
addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });
$("#skip").addEventListener("click", (e) => { e.preventDefault(); main.focus(); });

// The lever turns the whole circuit on and off. It's just for show.
const power = (on) => {
  document.documentElement.classList.toggle("off", !on);
  $("#lever").setAttribute("aria-pressed", String(on));
};
$("#lever").addEventListener("click", () => power(document.documentElement.classList.contains("off")));

load().then(() => { render(); requestAnimationFrame(() => requestAnimationFrame(() => power(true))); });

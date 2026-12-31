import { BASE, ICON, api, app, form, h, homeView, steps } from "./lib.js";
import { marked } from "./vendor/marked.js";
import DOMPurify from "./vendor/purify.js";

function md(src) {
  const frag = DOMPurify.sanitize(marked.parse(src, { gfm: true, breaks: true }), {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "img", "form", "input", "button", "video", "audio", "svg", "math"], FORBID_ATTR: ["style", "class", "id"],
  });
  for (const a of frag.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  return h("div", { className: "md" }, frag);
}

function linkify(text) {
  return text.split(/(https?:\/\/[^\s<>"「」（）、。]+)/).map((p, i) =>
    i % 2 ? h("a", { href: p, target: "_blank", rel: "noopener noreferrer" }, p) : p);
}

const waiting = (item) => item.status === "queued" || item.status === "running";
/** 処理中の表示。進み具合が届くたびに作り直すので、輪の角度を時刻に合わせて途切れなく回す。 */
function work(text, hint) {
  const ring = h("span", { className: "ring" });
  ring.style.animationDelay = `-${performance.now() % 1000}ms`;
  return h("div", { className: "work", role: "status" }, ring, h("span", {}, text, hint && h("small", {}, hint)));
}

async function home() {
  const me = await api("/me");
  if (me.rooms.length === 1) return location.replace(`${BASE}/r/${me.rooms[0].id}`);
  homeView(
    h("h1", {}, me.rooms.length ? "旅行" : "たび"),
    !me.rooms.length && steps(["qr", "ホストの QR をスマホのカメラで読むか、届いたリンクを開く"], ["key", "合言葉と名前を入れる"]),
    !me.rooms.length && h("p", { className: "lead" }, "参加済みの人は、最初に使ったブラウザで開いてください。"),
    me.rooms.length > 0 && h("nav", { className: "rooms" }, me.rooms.map((r) =>
      h("a", { href: `${BASE}/r/${r.id}` }, h("b", {}, r.name), h("span", {}, r.members.join("、"))))),
  );
}

async function join(ticket) {
  const { joined } = await api("/ticket", { ticket });
  if (joined) return location.replace(`${BASE}/r/${joined}`);
  document.title = "旅行に参加する";
  homeView(
    h("div", {}, h("h1", {}, "旅行に参加する"), h("p", { className: "lead" }, "合言葉はホストに聞いてください。")),
    form({
      button: "参加する",
      fields: [
        { name: "passphrase", label: "合言葉", maxLength: 100, autocomplete: "off", autocapitalize: "none" },
        { name: "name", label: "あなたの名前", hint: "ほかの人と重ならない名前にしてください。入り直すときは、前と同じ名前を入れます。", maxLength: 20, autocomplete: "nickname" },
      ],
      submit: async (v) => { location.replace(`${BASE}/r/${(await api("/join", { ticket, ...v })).id}`); },
    }),
  );
}

function roomPage(id) {
  let state = null;
  const progress = new Map();
  const nodes = new Map();
  const opened = new Set();
  let tab = "post";

  const title = h("h1", {}, "読み込み中");
  const members = h("p");
  const banner = h("p", { className: "banner", role: "status", hidden: true });
  const guide = h("div", { className: "scroll guide" });
  const busy = h("div", { className: "busy", hidden: true }, work("AI が投稿を処理しています"));
  const panes = {
    post: talkPane("post", "情報を送る", "予約や行きたい場所"),
    guide: { el: h("section", { className: "pane guide-pane" }, h("h2", {}, "しおり"), busy, guide) },
    chat: talkPane("chat", "AI に相談", "質問や、旅程の変更"),
  };
  const tabs = Object.fromEntries([["post", "情報を送る"], ["chat", "AI に相談"], ["guide", "しおり"]].map(([k, name]) =>
    [k, h("button", { role: "tab", onclick: () => show(k) }, h("span", { html: ICON[k] }), name)]));

  // ほかの旅行にも入っている人にだけ、一覧へ戻る口を見せる。
  const list = h("a", { className: "icon-btn", href: `${BASE}/`, "aria-label": "旅行の一覧へ", html: ICON.back, hidden: true });
  api("/me").then((me) => { list.hidden = me.rooms.length < 2; }).catch(() => {});

  app.replaceChildren(
    h("header", { className: "bar" }, list, h("div", { className: "title" }, title, members)),
    banner,
    h("div", { className: "panes" }, Object.values(panes).map((p) => p.el)),
    h("nav", { className: "tabs", role: "tablist" }, Object.values(tabs)),
  );
  show("post");
  trackKeyboard();

  const es = new EventSource(`${BASE}/api/rooms/${id}/events`);
  es.onmessage = (m) => handle(JSON.parse(m.data));
  es.onerror = async () => {
    // 参加していないルームなら、つなぎ直しても直らないので入口へ戻す。
    if (es.readyState === EventSource.CLOSED) {
      const me = await api("/me").catch(() => null);
      if (me && !me.rooms.some((r) => r.id === id)) return fail(new Error("このルームに入っていません。ホストの QR コードから参加してください"));
    }
    notice("接続が切れました。つなぎ直しています…");
  };

  function handle(e) {
    if (e.type === "state") {
      state = e;
      progress.clear();
      document.title = title.textContent = e.name;
      notice("");
      drawMembers();
      for (const k of ["post", "chat"]) drawAll(k);
      drawGuide();
      drawWaiting();
    } else if (e.type === "item") {
      const i = state.items.findIndex((x) => x.id === e.item.id);
      if (i < 0) state.items.push(e.item); else state.items[i] = e.item;
      if (e.item.status !== "running") progress.delete(e.item.id);
      drawItem(e.item);
      drawWaiting();
      if (e.item.status === "done" || e.item.status === "failed") mark(e.item.kind);
    } else if (e.type === "progress") {
      progress.set(e.id, { ...(e.text === undefined ? {} : progress.get(e.id)), ...e });
      const item = state.items.find((x) => x.id === e.id);
      if (item) drawItem(item);
    } else if (e.type === "members") {
      state.members = e.members;
      drawMembers();
    } else if (e.type === "files") {
      if (JSON.stringify(e.files) === JSON.stringify(state.files)) return;
      state.files = e.files;
      drawGuide();
      mark("guide");
    }
  }

  function notice(text) { banner.textContent = text; banner.hidden = !text; }
  function drawMembers() { members.textContent = state.members.map((m) => (m === state.me ? `${m}（自分）` : m)).join("、"); }
  /** AI の処理中と、情報の有無で変わる案内を描き直す。 */
  function drawWaiting() {
    busy.hidden = !state.items.some(waiting);
    if (!state.items.some((i) => i.kind === "chat")) drawAll("chat");
    if (!state.files.some((f) => f.name === "itinerary.md")) drawGuide();
  }
  function mark(k) { if (k !== tab) tabs[k].classList.add("new"); }
  function show(k) {
    tab = k;
    for (const [n, p] of Object.entries(panes)) {
      p.el.classList.toggle("on", n === k);
      tabs[n].setAttribute("aria-selected", n === k);
    }
    tabs[k].classList.remove("new");
    if (panes[k].scroll) toEnd(panes[k]);
  }
  function toEnd(p) { p.scroll.scrollTop = p.scroll.scrollHeight; }

  function talkPane(kind, name, placeholder) {
    const list = h("div", { className: "list" });
    const scroll = h("div", { className: "scroll" }, list);
    const input = h("textarea", { rows: 1, placeholder, "aria-label": placeholder, maxLength: 50000 });
    const btn = h("button", { className: "send", "aria-label": "送る", html: ICON.send });
    const err = h("p", { className: "banner", role: "alert", hidden: true });
    let image = null;
    const file = h("input", { type: "file", accept: "image/*", hidden: true });
    const preview = h("div", { className: "attached", hidden: true });
    const attach = (jpeg) => {
      image = jpeg;
      preview.hidden = !jpeg;
      preview.replaceChildren(...(jpeg ? [h("img", { src: `data:image/jpeg;base64,${jpeg}`, alt: "付けた画像" }), h("button", { type: "button", className: "icon-btn", "aria-label": "画像を外す", html: ICON.close, onclick: () => attach(null) })] : []));
    };
    file.addEventListener("change", async () => {
      const f = file.files[0];
      file.value = "";
      if (!f) return;
      err.hidden = true;
      lock(true);
      try { attach(await toJpeg(f)); } catch { err.textContent = "この画像は読み込めませんでした"; err.hidden = false; }
      lock(false);
    });
    const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", fit);
    const pick = h("button", { type: "button", className: "icon-btn", "aria-label": "画像を付ける", html: ICON.image, onclick: () => file.click() });
    // 送信中や画像の変換中に入力を変えられると、成功時に一緒に消してしまう。
    const lock = (on) => { btn.disabled = pick.disabled = on; input.readOnly = on; preview.inert = on; };
    const f = h("form", {
      className: "composer",
      onsubmit: async (e) => {
        e.preventDefault();
        if ((!input.value.trim() && !image) || btn.disabled) return;
        lock(true);
        err.hidden = true;
        try {
          await api(`/rooms/${id}/items`, { kind, text: input.value, ...(image ? { image } : {}) });
          input.value = "";
          attach(null);
          fit();
        } catch (x) { err.textContent = x.message; err.hidden = false; }
        lock(false);
      },
    }, pick, file, input, btn);
    // 送信は Ctrl/⌘ + Enter。Enter だけで送ると、変換の確定や改行と衝突する。
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) f.requestSubmit(); });
    return { el: h("section", { className: "pane" }, h("h2", {}, name), scroll, err, preview, f), list, scroll, input, fit };
  }

  function drawAll(kind) {
    const p = panes[kind];
    p.list.replaceChildren();
    const items = state.items.filter((i) => i.kind === kind);
    for (const i of items) { nodes.delete(i.id); drawItem(i); }
    if (!items.length) p.list.append(emptyView(kind));
    toEnd(p);
  }

  function emptyView(kind) {
    if (kind === "post") {
      return h("div", { className: "empty" }, h("b", {}, "旅行の情報をここに送ってください"),
        steps(["mail", "予約メールの本文や写真"], ["link", "気になる場所のリンク"], ["check", "決まったこと"]),
        h("p", {}, "AI が調べて返答し、旅行の記録に加えます。投稿と返答は参加者全員に見えます。"));
    }
    return h("div", { className: "empty" }, h("b", {}, "AI に何でも聞けます"),
      steps(["chat", "「雨の日はどうする？」"], ["guide", "「宿の予約番号は？」"]),
      h("p", {}, "質問と返答は参加者全員に見えます。"), hasInfo() ? askPlan() : h("p", {}, "情報を送ると、ここから旅程を作れます。"));
  }

  /** 旅程作りはだれもが最初に頼むことなので、文章を考えなくても 1 回押せば始まるようにする。 */
  const askPlan = () => h("button", { className: "btn", disabled: state.items.some((i) => i.kind === "chat" && waiting(i)), onclick: async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api(`/rooms/${id}/items`, { kind: "chat", text: "集まった情報から旅程を作って" });
      show("chat");
    } catch (x) { notice(x.message); btn.disabled = false; }
  } }, "旅程を作ってもらう");
  const hasInfo = () => state.items.some((i) => i.kind === "post");

  function drawItem(item) {
    const p = panes[item.kind];
    const stick = p.scroll.scrollHeight - p.scroll.scrollTop - p.scroll.clientHeight < 120;
    p.list.querySelector(".empty")?.remove();
    const el = item.kind === "chat" ? chatItem(item) : postItem(item);
    const old = nodes.get(item.id);
    if (old) old.replaceWith(el); else p.list.append(el);
    nodes.set(item.id, el);
    if (stick || (!old && item.author === state.me)) toEnd(p);
  }

  const time = (iso) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const meta = (item) => h("p", { className: "meta" }, h("span", {}, item.author), h("time", {}, time(item.at)));

  function reply(item) {
    if (item.status === "done") return h("div", { className: "reply" }, md(item.reply));
    if (item.status === "failed") {
      return h("div", { className: "fail" }, h("span", {}, `返答できませんでした: ${item.error}`),
        h("button", { onclick: (e) => { e.target.disabled = true; api(`/rooms/${id}/items/${item.id}/retry`, {}).catch((x) => notice(x.message)); } }, "もう一度"));
    }
    const g = progress.get(item.id) ?? {};
    return h("div", { className: "reply" }, g.text && md(g.text),
      item.status === "queued" ? work("受け付けました", "前の投稿が終わると始まります")
        : g.text ? work("書いています") : work(g.activity ?? "考えています", "1 分ほどかかることがあります"));
  }

  const picture = (item) => {
    if (!item.image) return null;
    const src = `${BASE}/api/rooms/${id}/items/${item.id}/image`;
    return h("a", { href: src, target: "_blank", className: "picture" }, h("img", { src, alt: "投稿された画像", loading: "lazy" }));
  };

  /** 文章なしで画像だけを送ると、サーバーが「（画像）」という本文を付ける。画面では画像だけで分かる。 */
  const onlyImage = (item) => item.image && item.text === "（画像）";

  function chatItem(item) {
    return h("article", { className: `msg${item.author === state.me ? " mine" : ""}` },
      h("div", { className: "said" }, meta(item), picture(item), !onlyImage(item) && h("div", { className: "bubble" }, linkify(item.text))), reply(item));
  }

  function postItem(item) {
    const long = item.text.length > 220 || item.text.split("\n").length > 6;
    const raw = !onlyImage(item) && h("div", { className: `raw${long ? " long" : ""}${opened.has(item.id) ? " open" : ""}` }, linkify(item.text));
    const more = long && h("button", { className: "more", onclick: () => {
      const open = raw.classList.toggle("open");
      if (open) opened.add(item.id); else opened.delete(item.id);
      more.textContent = open ? "たたむ" : "全文を見る";
    } }, opened.has(item.id) ? "たたむ" : "全文を見る");
    return h("article", { className: "post" }, meta(item), picture(item), raw, more, reply(item));
  }

  function drawGuide() {
    const open = new Set([...guide.querySelectorAll("details[open]")].map((d) => d.dataset.name));
    const main = state.files.find((f) => f.name === "itinerary.md");
    const rest = state.files.filter((f) => f !== main);
    guide.replaceChildren(
      main ? md(main.body) : h("div", { className: "empty" }, h("b", {}, "しおりはまだありません"),
        h("p", {}, hasInfo() ? "集まった情報から、AI が旅程を作ります。" : "まず、予約や行きたい場所を送ってください。"),
        hasInfo() ? askPlan() : h("button", { className: "btn", onclick: () => { show("post"); panes.post.input.focus(); } }, "情報を送る")),
      rest.length ? h("div", { className: "notes" }, rest.map((f) => {
        const d = h("details", { open: open.has(f.name) }, h("summary", {}, f.body.match(/^#\s+(.+)$/m)?.[1] ?? f.name), md(f.body));
        d.dataset.name = f.name;
        return d;
      })) : "",
    );
  }
}

/** 大きな写真を縮め、撮影場所などの付帯情報を落とした JPEG（base64）にする。 */
async function toJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = h("canvas", { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) });
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  } finally { URL.revokeObjectURL(url); }
}

function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const fit = () => {
    const open = window.innerHeight - vv.height > 120 && vv.scale === 1;
    document.body.classList.toggle("keyboard", open);
    app.style.setProperty("--vh", open ? `${vv.height}px` : "auto");
    app.style.setProperty("--vtop", open ? `${vv.offsetTop}px` : "0");
    if (!open) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
}

function fail(e) {
  homeView(h("div", {}, h("h1", {}, "開けませんでした"), h("p", { className: "lead" }, e.message)),
    h("button", { className: "btn wide", onclick: () => location.reload() }, "読み込み直す"));
}

const [page, key] = location.pathname.slice(BASE.length + 1).split("/");
try {
  if (page === "r") roomPage(key);
  else if (page === "join") await join(location.hash.slice(1));
  else await home();
} catch (e) { fail(e); }

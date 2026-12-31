import { marked } from "/vendor/marked.js";
import DOMPurify from "/vendor/purify.js";

const app = document.getElementById("app");
const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H10l-5 4v-4H4z"/></svg>',
  post: '<svg viewBox="0 0 24 24"><path d="M4 13v6h16v-6M12 15V4M8 8l4-4 4 4"/></svg>',
  guide: '<svg viewBox="0 0 24 24"><path d="M6 4h12v16H6zM10 4v16M13 9h2M13 13h2"/></svg>',
};

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}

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

async function api(path, body) {
  const res = await fetch(`/api${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => { throw new Error("サーバーにつながりません。通信を確かめてください"); });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `エラーが起きました (${res.status})`);
  return json;
}

function form({ label, button, attrs = {}, submit }) {
  const input = h("input", { required: true, ...attrs });
  const err = h("p", { className: "err", role: "alert" });
  const btn = h("button", { className: "btn" }, button);
  return h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = "";
      try { await submit(input.value); } catch (x) { err.textContent = x.message; }
      btn.disabled = false;
    },
  }, h("label", { className: "field" }, label, input), err, btn);
}

const homeView = (...kids) => app.replaceChildren(h("div", { className: "scroll" }, h("main", { className: "home" }, ...kids)));

async function home() {
  const me = await api("/me");
  homeView(
    h("div", {}, h("h1", {}, "たび"), h("p", { className: "lead" }, me.host ? "旅行ごとにルームを作り、招待リンクを配ります。" : "参加するには、ホストから届いた招待リンクを開いてください。")),
    me.rooms.length > 0 && h("nav", { className: "rooms" }, me.rooms.map((r) =>
      h("a", { href: r.joined ? `/r/${r.id}` : `/join/${r.invite}` }, h("b", {}, r.name), h("span", {}, r.members.join("、") || "まだ誰もいません")))),
    me.host
      ? form({ label: "新しい旅行の名前", button: "ルームを作る", attrs: { placeholder: "例: 3月の金沢", maxLength: 60 },
          submit: async (name) => { location.href = `/join/${(await api("/rooms", { name })).invite}`; } })
      : h("details", {}, h("summary", {}, "ホストの方はこちら"),
          form({ label: "合言葉", button: "ホストとして入る", attrs: { type: "password", autocomplete: "current-password" },
            submit: async (passcode) => { await api("/host", { passcode }); await home(); } })),
  );
}

async function join(invite) {
  const room = await api(`/invites/${invite}`);
  if (room.joined) return location.replace(`/r/${room.id}`);
  document.title = room.name;
  homeView(
    h("div", {}, h("h1", {}, room.name), h("p", { className: "lead" }, room.members.length ? `${room.members.join("、")} が参加しています。` : "最初の参加者になります。")),
    form({ label: "みんなに見せる名前", button: "参加する", attrs: { maxLength: 20, autocomplete: "nickname" },
      submit: async (name) => { await api(`/invites/${invite}/join`, { name }); location.replace(`/r/${room.id}`); } }),
  );
}

function roomPage(id) {
  let state = null;
  const progress = new Map();
  const nodes = new Map();
  const opened = new Set();
  let tab = "chat";

  const title = h("h1", {}, "読み込み中");
  const members = h("p");
  const invite = h("button", { className: "btn quiet", hidden: true, onclick: share }, "招待");
  const banner = h("p", { className: "banner", role: "status", hidden: true });
  const guide = h("div", { className: "scroll guide" });
  const panes = {
    post: talkPane("post", "情報", "メールやリンクを貼る", "投稿"),
    guide: { el: h("section", { className: "pane guide-pane" }, h("h2", {}, "しおり"), guide) },
    chat: talkPane("chat", "チャット", "旅程の相談や質問", "送る"),
  };
  const tabs = Object.fromEntries([["chat", "チャット"], ["post", "情報"], ["guide", "しおり"]].map(([k, name]) =>
    [k, h("button", { role: "tab", onclick: () => show(k) }, h("span", { html: ICON[k] }), name)]));

  app.replaceChildren(
    h("header", { className: "bar" }, h("a", { className: "icon-btn", href: "/", "aria-label": "一覧へ戻る", html: ICON.back }), h("div", { className: "title" }, title, members), invite),
    banner,
    h("div", { className: "panes" }, Object.values(panes).map((p) => p.el)),
    h("nav", { className: "tabs", role: "tablist" }, Object.values(tabs)),
  );
  show("chat");
  trackKeyboard();

  const es = new EventSource(`/api/rooms/${id}/events`);
  es.onmessage = (m) => handle(JSON.parse(m.data));
  es.onerror = async () => {
    // 参加していないルームなら、つなぎ直しても直らないので入口へ戻す。
    if (es.readyState === EventSource.CLOSED) {
      const me = await api("/me").catch(() => null);
      if (me && !me.rooms.some((r) => r.id === id && r.joined)) return fail(new Error("このルームに入っていません。招待リンクから参加してください"));
    }
    notice("接続が切れました。つなぎ直しています…");
  };

  function handle(e) {
    if (e.type === "state") {
      state = e;
      progress.clear();
      document.title = title.textContent = e.name;
      invite.hidden = !e.invite;
      notice(e.aiReady ? "" : "AI は未接続です（OpenRouter の API キーが未設定）。投稿はできますが、返答はエラーになります。");
      drawMembers();
      for (const k of ["post", "chat"]) drawAll(k);
      drawGuide();
    } else if (e.type === "item") {
      const i = state.items.findIndex((x) => x.id === e.item.id);
      if (i < 0) state.items.push(e.item); else state.items[i] = e.item;
      if (e.item.status !== "running") progress.delete(e.item.id);
      drawItem(e.item);
      if (e.item.status === "done") mark(e.item.kind);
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
  function drawMembers() { members.textContent = state.members.join("、"); }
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

  async function share() {
    const url = `${location.origin}/join/${state.invite}`;
    if (navigator.share) return navigator.share({ title: state.name, url }).catch(() => {});
    try {
      await navigator.clipboard.writeText(url);
      invite.textContent = "コピーしました";
      setTimeout(() => { invite.textContent = "招待"; }, 1800);
    } catch { prompt("招待リンク", url); }
  }

  function talkPane(kind, name, placeholder, button) {
    const list = h("div", { className: "list" });
    const scroll = h("div", { className: "scroll" }, list);
    const input = h("textarea", { rows: 1, placeholder, "aria-label": placeholder, maxLength: 50000 });
    const btn = h("button", { className: "btn" }, button);
    const err = h("p", { className: "banner", role: "alert", hidden: true });
    const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener("input", fit);
    const f = h("form", {
      className: "composer",
      onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value.trim() || btn.disabled) return;
        btn.disabled = true;
        err.hidden = true;
        try {
          await api(`/rooms/${id}/items?kind=${kind}`, { text: input.value });
          input.value = "";
          fit();
        } catch (x) { err.textContent = x.message; err.hidden = false; }
        btn.disabled = false;
      },
    }, input, btn);
    // 送信は Ctrl/⌘ + Enter。Enter だけで送ると、変換の確定や改行と衝突する。
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) f.requestSubmit(); });
    return { el: h("section", { className: "pane" }, h("h2", {}, name), scroll, err, f), list, scroll, input, fit };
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
      return h("div", { className: "empty" }, h("b", {}, "旅行の情報をここに集めます"),
        h("p", {}, "予約メールの本文、決まったこと、気になる場所のリンク。貼るだけで記録され、リンクは中身を調べて返します。"));
    }
    return h("div", { className: "empty" }, h("b", {}, "何から決めますか"),
      ["集まった情報から旅程のたたき台を作って", "まだ決まっていないことを教えて", "雨の日の代わりの案を出して"].map((t) =>
        h("button", { onclick: () => { panes.chat.input.value = t; panes.chat.fit(); panes.chat.input.focus(); } }, t)));
  }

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
      h("p", { className: "work" }, item.status === "queued" ? "順番を待っています" : g.text ? "書いています" : g.activity ?? "考えています"));
  }

  function chatItem(item) {
    return h("article", { className: `msg${item.author === state.me ? " mine" : ""}` },
      h("div", { className: "said" }, meta(item), h("div", { className: "bubble" }, linkify(item.text))), reply(item));
  }

  function postItem(item) {
    const long = item.text.length > 220 || item.text.split("\n").length > 6;
    const raw = h("div", { className: `raw${long ? " long" : ""}${opened.has(item.id) ? " open" : ""}` }, linkify(item.text));
    const more = long && h("button", { className: "more", onclick: () => {
      const open = raw.classList.toggle("open");
      if (open) opened.add(item.id); else opened.delete(item.id);
      more.textContent = open ? "たたむ" : "全文を見る";
    } }, opened.has(item.id) ? "たたむ" : "全文を見る");
    return h("article", { className: "post" }, meta(item), raw, more, reply(item));
  }

  function drawGuide() {
    const open = new Set([...guide.querySelectorAll("details[open]")].map((d) => d.dataset.name));
    const main = state.files.find((f) => f.name === "itinerary.md");
    const rest = state.files.filter((f) => f !== main);
    guide.replaceChildren(
      main ? md(main.body) : h("div", { className: "empty" }, h("b", {}, "しおりはまだありません"),
        h("p", {}, "情報がいくつか集まったら、チャットで旅程の作成を頼んでください。")),
      rest.length ? h("div", { className: "notes" }, rest.map((f) => {
        const d = h("details", { open: open.has(f.name) }, h("summary", {}, f.body.match(/^#\s+(.+)$/m)?.[1] ?? f.name), md(f.body));
        d.dataset.name = f.name;
        return d;
      })) : "",
    );
  }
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
    h("button", { className: "btn", onclick: () => location.reload() }, "読み込み直す"), h("a", { href: "/" }, "最初の画面へ"));
}

const [, page, key] = location.pathname.split("/");
try {
  if (page === "r") roomPage(key);
  else if (page === "join") await join(key);
  else await home();
} catch (e) { fail(e); }

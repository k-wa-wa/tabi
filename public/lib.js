/** 画面の置き場所（例: /tabi）。HTML に埋め込まれた値を読む。 */
export const BASE = document.documentElement.dataset.base;
export const app = document.getElementById("app");

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const ICON = {
  back: svg("M15 5l-7 7 7 7"),
  chat: svg("M4 5h16v11H10l-5 4v-4H4z"),
  post: svg("M4 13v6h16v-6M12 4v11M8 11l4 4 4-4"),
  image: svg("M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01"),
  guide: svg("M6 4h12v16H6zM10 4v16M13 9h2M13 13h2"),
  send: svg("M4 12l16-8-6 16-3-6zM11 14l9-10"),
  close: svg("M6 6l12 12M18 6L6 18"),
  mail: svg("M3 6h18v12H3zM3 7l9 7 9-7"),
  link: svg("M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"),
  check: svg("M4 12l5 5L20 6"),
  route: svg("M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"),
  key: svg("M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11h9v4M17 11v3"),
  qr: svg("M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h2"),
  plus: svg("M12 5v14M5 12h14"),
  share: svg("M12 15V4M8 8l4-4 4 4M5 12v8h14v-8"),
  user: svg("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20a8 8 0 0 1 16 0"),
};
export const icon = (name) => h("span", { className: "icon", html: ICON[name] });
/** アイコンと短い言葉で、できることや手順を並べる。 */
export const steps = (...rows) => h("ul", { className: "steps" }, rows.map(([name, text]) => h("li", {}, icon(name), h("span", {}, text))));

export function h(tag, props = {}, ...kids) {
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

export async function api(path, body) {
  const res = await fetch(`${BASE}/api${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => { throw new Error("サーバーにつながりません。通信を確かめてください"); });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `エラーが起きました (${res.status})`);
  return json;
}

/** fields: [{ name, label, ...input の属性 }]。送信中は二重に押せないようにし、失敗は欄の下に出す。 */
export function form({ fields, button, mark, submit }) {
  const inputs = fields.map(({ name, label, ...attrs }) => ({ name, label, el: h("input", { required: true, name, ...attrs }) }));
  const err = h("p", { className: "err", role: "alert" });
  const btn = h("button", { className: "btn wide" }, mark && icon(mark), button);
  return h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = "";
      try { await submit(Object.fromEntries(inputs.map((i) => [i.name, i.el.value]))); } catch (x) { err.textContent = x.message; }
      btn.disabled = false;
    },
  }, inputs.map((i) => h("label", { className: "field" }, i.label, i.el)), err, btn);
}

export const homeView = (...kids) => app.replaceChildren(h("div", { className: "scroll" }, h("main", { className: "home" }, ...kids)));

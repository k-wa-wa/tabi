/** 画面の置き場所（例: /tabi）。HTML に埋め込まれた値を読む。 */
export const BASE = document.documentElement.dataset.base;
export const app = document.getElementById("app");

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
export function form({ fields, button, submit }) {
  const inputs = fields.map(({ name, label, ...attrs }) => ({ name, label, el: h("input", { required: true, name, ...attrs }) }));
  const err = h("p", { className: "err", role: "alert" });
  const btn = h("button", { className: "btn" }, button);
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

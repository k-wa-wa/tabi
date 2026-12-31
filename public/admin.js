import { api, form, h, homeView } from "./lib.js";

const passcode = (label, autocomplete) => [{ name: "passcode", label, type: "password", maxLength: 200, autocomplete }];
const heading = (title, lead) => h("div", {}, h("h1", {}, title), lead && h("p", { className: "lead" }, lead));

async function main() {
  const s = await api("/state");
  if (!s.configured) {
    return homeView(heading("最初の設定", "この画面に入るための合言葉を決めてください。ゲストに教える合言葉とは別のものです。"),
      form({ button: "決める", fields: passcode("ホストの合言葉（8 文字以上）", "new-password"), submit: async (v) => { await api("/setup", v); await main(); } }));
  }
  if (!s.authed) {
    return homeView(heading("たび ホスト用"),
      form({ button: "入る", fields: passcode("ホストの合言葉", "current-password"), submit: async (v) => { await api("/login", v); await main(); } }));
  }
  homeView(
    heading("たび ホスト用", "旅行を作り、QR コードと合言葉でゲストを招きます。"),
    s.rooms.length > 0 && h("div", { className: "rooms" }, s.rooms.map((r) =>
      h("button", { onclick: () => room(r) }, h("b", {}, r.name), h("span", {}, r.members.join("、") || "まだ誰もいません")))),
    form({
      button: "旅行を作る",
      fields: [
        { name: "name", label: "新しい旅行の名前", placeholder: "例: 3月の金沢", maxLength: 60, autocomplete: "off" },
        { name: "passphrase", label: "ゲストに教える合言葉（4 文字以上）", minLength: 4, maxLength: 100, autocomplete: "off", autocapitalize: "none" },
      ],
      submit: async (v) => {
        const { id } = await api("/rooms", v);
        room((await api("/state")).rooms.find((r) => r.id === id));
      },
    }),
  );
}

function room(r) {
  const out = h("div", { className: "ticket" });
  const err = h("p", { className: "err", role: "alert" });
  const issue = (hours) => async (e) => {
    e.target.disabled = true;
    err.textContent = "";
    try {
      const t = await api(`/rooms/${r.id}/ticket`, { hours });
      const until = new Date(t.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const copy = h("button", { className: "btn quiet", onclick: () => share(t.url, copy) }, "リンクを送る");
      out.replaceChildren(
        h("div", { className: "qr", role: "img", "aria-label": "参加用の QR コード", html: t.svg }),
        h("p", {}, `${until} まで使えます。`),
        h("div", { className: "row" }, copy, h("a", { className: "btn quiet", href: t.url }, "自分も参加する")),
      );
    } catch (x) { err.textContent = x.message; }
    e.target.disabled = false;
  };
  homeView(
    heading(r.name, r.members.length ? `${r.members.join("、")} が参加しています。` : "まだ誰も参加していません。"),
    h("dl", { className: "pass" }, h("dt", {}, "ゲストに教える合言葉"), h("dd", {}, r.passphrase)),
    h("div", { className: "row" }, h("button", { className: "btn", onclick: issue(1) }, "QR を出す（1 時間）"), h("button", { className: "btn quiet", onclick: issue(24) }, "24 時間")),
    h("p", { className: "lead small" }, "出し直すと、前の QR コードは使えなくなります。すでに参加した人には影響しません。"),
    err, out,
    h("button", { className: "btn quiet", onclick: () => main() }, "一覧へ戻る"),
  );
}

async function share(url, btn) {
  if (navigator.share) return navigator.share({ url }).catch(() => {});
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = "コピーしました";
  } catch { prompt("参加用のリンク", url); }
}

main().catch((e) => homeView(heading("開けませんでした", e.message), h("button", { className: "btn", onclick: () => location.reload() }, "読み込み直す")));

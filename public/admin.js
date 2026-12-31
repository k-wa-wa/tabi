import { api, form, h, homeView, icon } from "./lib.js";

const passcode = (label, autocomplete) => [{ name: "passcode", label, type: "password", maxLength: 200, autocomplete }];
const heading = (title, lead) => h("div", {}, h("h1", {}, title), lead && h("p", { className: "lead" }, lead));
const back = () => h("button", { className: "text-btn", onclick: () => main().catch(failed) }, icon("back"), "旅行の一覧");

/** 合言葉の案。書き換えてもよい。QR コードも要り、10 回間違えると使えなくなるので、短くて言いやすい方を取る。 */
const WORDS = ["わさび", "こけし", "たぬき", "みかん", "だるま", "ゆのはな", "かもめ", "すだち", "とうふ", "ほたる", "まつり", "らくだ", "ひつじ", "うちわ", "おにぎり", "つくし"];
function suggest() {
  const [a, b] = crypto.getRandomValues(new Uint32Array(2));
  return `${WORDS[a % WORDS.length]}${100 + (b % 900)}`;
}

async function main() {
  const s = await api("/state");
  if (!s.configured) {
    return homeView(heading("はじめに"),
      form({ button: "決める", fields: passcode("ホスト用の合言葉を決める（8 文字以上）", "new-password"), submit: async (v) => { await api("/setup", v); await main(); } }));
  }
  if (!s.authed) {
    return homeView(heading("たび"),
      form({ button: "開く", fields: passcode("ホスト用の合言葉", "current-password"), submit: async (v) => { await api("/login", v); await main(); } }));
  }
  if (!s.rooms.length) return create(true);
  homeView(
    heading("旅行"),
    h("div", { className: "rooms" }, s.rooms.map((r) =>
      h("button", { onclick: () => room(r).catch(failed) }, h("b", {}, r.name), h("span", {}, r.members.join("、") || "まだ誰もいません")))),
    h("button", { className: "btn wide", onclick: () => create(false) }, icon("plus"), "旅行を作る"),
  );
}

function create(first) {
  homeView(
    !first && back(),
    heading("旅行を作る"),
    form({
      button: "作る",
      fields: [
        { name: "name", label: "旅行の名前", placeholder: "例: 3月の金沢", maxLength: 60, autocomplete: "off" },
        { name: "passphrase", label: "参加用の合言葉", value: suggest(), minLength: 4, maxLength: 100, autocomplete: "off", autocapitalize: "none" },
      ],
      submit: async (v) => {
        const { id } = await api("/rooms", v);
        await room((await api("/state")).rooms.find((r) => r.id === id));
      },
    }),
  );
}

async function room(r, renew = false) {
  const t = await api(`/rooms/${r.id}/ticket`, { renew });
  const until = new Date(t.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const send = h("button", { className: "btn wide", onclick: () => share(t.url, send) }, icon("share"), "リンクを送る");
  homeView(
    back(),
    heading(r.name, r.members.length ? r.members.join("、") : null),
    h("div", { className: "invite" },
      h("div", { className: "qr", role: "img", "aria-label": "参加用の QR コード", html: t.svg }),
      h("p", { className: "pass" }, icon("key"), h("span", {}, "合言葉"), h("b", {}, r.passphrase))),
    send,
    h("a", { className: "btn quiet wide", href: t.url }, "自分も参加する"),
    h("p", { className: "lead small" }, `${until} まで`,
      h("button", { className: "text-btn inline", onclick: (e) => {
        if (!confirm("いままでの QR とリンクは使えなくなります。作り直しますか？")) return;
        e.target.disabled = true; room(r, true).catch(failed);
      } }, "QR を作り直す")),
  );
}

async function share(url, btn) {
  if (navigator.share) return navigator.share({ url }).catch(() => {});
  try {
    await navigator.clipboard.writeText(url);
    btn.replaceChildren(icon("check"), "コピーしました");
  } catch { prompt("参加用のリンク", url); }
}

function failed(e) {
  homeView(heading("開けませんでした", e.message), h("button", { className: "btn wide", onclick: () => location.reload() }, "読み込み直す"));
}
main().catch(failed);

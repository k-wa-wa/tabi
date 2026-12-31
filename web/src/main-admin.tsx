import { Key, Plus, Share } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, message } from "./api";
import { Failed } from "./Entry";
import { Alert, AppShell, BackButton, Button, ListItem, ListSection, LoadingState, Page, TextField, ToastProvider, useToast } from "@nuage/ui";
import "@nuage/ui/styles.css";
import "./style.css";

type Room = { id: string; name: string; passphrase: string; members: string[] };
type State = { configured: boolean; authed: boolean; rooms?: Room[] };
type Ticket = { url: string; expiresAt: string; svg: string };

/** 合言葉の案。書き換えてもよい。QR コードも要り、10 回間違えると使えなくなるので、短くて言いやすい方を取る。 */
const WORDS = ["わさび", "こけし", "たぬき", "みかん", "だるま", "ゆのはな", "かもめ", "すだち", "とうふ", "ほたる", "まつり", "らくだ", "ひつじ", "うちわ", "おにぎり", "つくし"];
function suggest(): string {
  const [a, b] = crypto.getRandomValues(new Uint32Array(2));
  return `${WORDS[a % WORDS.length]}${100 + (b % 900)}`;
}

function Admin() {
  const [state, setState] = useState<State>();
  const [error, setError] = useState("");
  const [at, setAt] = useState<string | null>(null);
  const load = useCallback(() => api<State>("/state").then(setState, (e) => setError(message(e))), []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <Failed error={error} />;
  if (!state) return <LoadingState fill />;
  if (!state.authed) {
    const first = !state.configured;
    return (
      <Page title="たび" titleAs="h1">
        <Form button={first ? "決める" : "開く"} submit={async (v) => { await api(first ? "/setup" : "/login", v); await load(); }}>
          <TextField name="passcode" type="password" required maxLength={200} label={first ? "ホスト用の合言葉を決める（8 文字以上）" : "ホスト用の合言葉"} autoComplete={first ? "new-password" : "current-password"} />
        </Form>
      </Page>
    );
  }
  const rooms = state.rooms ?? [];
  const room = rooms.find((r) => r.id === at);
  const back = () => { setAt(null); void load(); };
  if (room) return <Invite key={room.id} room={room} onBack={back} reload={load} />;
  if (at === "new" || !rooms.length) {
    return (
      <Page title="旅行を作る" titleAs="h1" start={rooms.length > 0 && <BackButton onClick={back} />}>
        <Form button="作る" submit={async (v) => { const { id } = await api<{ id: string }>("/rooms", v); await load(); setAt(id); }}>
          <TextField name="name" label="旅行の名前" placeholder="例: 3月の金沢" required maxLength={60} autoComplete="off" />
          <TextField name="passphrase" label="参加用の合言葉" defaultValue={suggest()} required minLength={4} maxLength={100} autoComplete="off" autoCapitalize="none" />
        </Form>
      </Page>
    );
  }
  return (
    <Page title="旅行" titleAs="h1">
      <div className="entry">
        <ListSection>{rooms.map((r) => <ListItem key={r.id} title={r.name} subtitle={r.members.join("、") || "まだ誰もいません"} chevron onClick={() => setAt(r.id)} />)}</ListSection>
        <Button variant="primary" block icon={<Plus size={18} />} onClick={() => setAt("new")}>旅行を作る</Button>
      </div>
    </Page>
  );
}

function Invite({ room, onBack, reload }: { room: Room; onBack: () => void; reload: () => Promise<void> }) {
  const [ticket, setTicket] = useState<Ticket>();
  const [error, setError] = useState("");
  const toast = useToast();
  const issue = useCallback((renew: boolean) => api<Ticket>(`/rooms/${room.id}/ticket`, { renew }), [room.id]);
  useEffect(() => { issue(false).then(setTicket, (e) => setError(message(e))); }, [issue]);
  const renew = () => {
    if (confirm("いままでの QR とリンクは使えなくなります。作り直しますか？")) issue(true).then(setTicket, (e) => toast(message(e), "warn"));
  };
  const remove = async (name: string) => {
    if (!confirm(`「${name}」さんを外しますか？ QR とリンクも新しくなります。`)) return;
    try {
      await api(`/rooms/${room.id}/remove`, { name });
      setTicket(await issue(false));
      await reload();
    } catch (e) { toast(message(e), "warn"); }
  };
  const share = async (url: string) => {
    if (navigator.share) return navigator.share({ url }).catch(() => {});
    try { await navigator.clipboard.writeText(url); toast("コピーしました"); } catch { prompt("参加用のリンク", url); }
  };
  if (error) return <Failed error={error} />;
  return (
    <Page title={room.name} titleAs="h1" start={<BackButton onClick={onBack} />} loading={!ticket}>
      {ticket && (
        <div className="entry">
          <div className="invite">
            <div className="qr" role="img" aria-label="参加用の QR コード" dangerouslySetInnerHTML={{ __html: ticket.svg }} />
            <p className="pass"><Key size={18} />合言葉<b>{room.passphrase}</b></p>
          </div>
          <Button variant="primary" block icon={<Share size={18} />} onClick={() => void share(ticket.url)}>リンクを送る</Button>
          <Button block onClick={() => location.assign(ticket.url)}>自分も参加する</Button>
          <p className="until">{new Date(ticket.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} まで<Button variant="ghost" size="sm" onClick={renew}>QR を作り直す</Button></p>
          {room.members.length > 0 && (
            <ListSection title="参加者">
              {room.members.map((m) => <ListItem key={m} title={m} end={<Button variant="ghost" size="sm" onClick={() => void remove(m)}>外す</Button>} />)}
            </ListSection>
          )}
        </div>
      )}
    </Page>
  );
}

function Form({ button, submit, children }: { button: string; submit: (v: object) => Promise<void>; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError("");
    try { await submit(values); } catch (x) { setError(message(x)); }
    setBusy(false);
  };
  return <form className="entry" onSubmit={send}>{children}{error && <Alert>{error}</Alert>}<Button type="submit" variant="primary" block loading={busy}>{button}</Button></form>;
}

createRoot(document.getElementById("root")!).render(<AppShell><ToastProvider><Admin /></ToastProvider></AppShell>);

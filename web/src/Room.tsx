import { BookOpen, ChevronLeft, Image, MessageCircle, Send, Users, X } from "lucide-react";
import { type FormEvent, Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, BASE, type Item, message, type Progress, type RoomEvent, type State } from "./api";
import { Failed } from "./Entry";
import { Markdown } from "./Markdown";
import { Alert, Avatar, Button, Chat as ChatList, ChatDay, ChatRow, EmptyState, IconButton, LoadingState, Page, Spinner, TabBar, TextArea, useIsWide, useToast } from "@nuage/ui";

type View = "chat" | "guide";
const waiting = (i: Item) => i.status === "queued" || i.status === "running";
const ask = (id: string, body: object) => api<Item>(`/rooms/${id}/items`, body);

export function Room({ id }: { id: string }) {
  const [state, setState] = useState<State>();
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [view, setView] = useState<View>("chat");
  /** 見ていない側に届いた新しいもの。 */
  const [fresh, setFresh] = useState<View>();
  const [lost, setLost] = useState(false);
  const [error, setError] = useState("");
  const [many, setMany] = useState(false);
  const wide = useIsWide();
  const now = useRef(view);
  now.current = view;
  /** 書きかけ。しおりを見に行くと送信欄が消えるので、ここで持つ。 */
  const draft = useRef<Draft>({ text: "" });
  const files = useRef("");
  files.current = JSON.stringify(state?.files);

  useEffect(() => {
    api<{ rooms: unknown[] }>("/me").then((me) => setMany(me.rooms.length > 1), () => {});
    let es: EventSource;
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const open = () => {
      es = new EventSource(`${BASE}/api/rooms/${id}/events`);
      es.onmessage = (m) => {
        const e = JSON.parse(m.data) as RoomEvent;
        if (e.type === "state") {
          setLost(false);
          setProgress({});
          setState(e);
          document.title = e.name;
        } else if (e.type === "progress") {
          setProgress((p) => ({ ...p, [e.id]: { ...(e.text === undefined ? {} : p[e.id]), ...e } }));
        } else {
          const news = e.type === "files" ? "guide" : e.type === "item" && !waiting(e.item) ? "chat" : undefined;
          if (news && news !== now.current && !(e.type === "files" && JSON.stringify(e.files) === files.current)) setFresh(news);
          // 失敗してやり直すときに、前の書きかけを見せない。
          if (e.type === "item" && e.item.status !== "running") setProgress(({ [e.item.id]: _, ...rest }) => rest);
          setState((s) => {
            if (!s) return s;
            if (e.type === "members") return { ...s, members: e.members };
            if (e.type === "files") return { ...s, files: e.files };
            return { ...s, items: s.items.some((i) => i.id === e.item.id) ? s.items.map((i) => (i.id === e.item.id ? e.item : i)) : [...s.items, e.item] };
          });
        }
      };
      es.onerror = async () => {
        setLost(true);
        if (es.readyState !== EventSource.CLOSED) return;
        // サーバーの入れ替え中などに断られると、ブラウザは自分ではつなぎ直さない。
        const me = await api<{ rooms: { id: string }[] }>("/me").catch(() => null);
        if (left) return;
        if (me && !me.rooms.some((r) => r.id === id)) return setError("このルームに入っていません。ホストの QR コードから参加してください");
        timer = setTimeout(open, 3000);
      };
    };
    open();
    return () => { left = true; clearTimeout(timer); es.close(); };
  }, [id]);

  const show = useCallback((v: View) => { setView(v); setFresh(undefined); }, []);
  if (error) return <Failed error={error} />;
  if (!state) return <LoadingState fill />;

  const start = many && <IconButton label="旅行の一覧へ" icon={<ChevronLeft size={20} />} onClick={() => location.assign(`${BASE}/`)} />;
  const head = {
    title: state.name, titleAs: "h1" as const, start,
    subtitle: <span className="members"><Users size={12} />{state.members.join("、")}</span>,
  };
  const tab = (key: View, label: string, icon: React.ReactNode) =>
    ({ key, label, icon, dot: fresh === key, active: view === key, onSelect: () => show(key) });
  // 会話の末尾を見ていても、しおりを見ていても気づけるよう、上に固定する。
  const headerExtra = lost && <Alert tone="blocked">接続が切れました。つなぎ直しています…</Alert>;
  const chat = (extra: object) => <Chat key="chat" id={id} state={state} progress={progress} draft={draft} page={{ ...head, headerExtra, ...extra }} />;
  const guide = (extra: object) => <Guide key="guide" id={id} state={state} page={extra} onAsk={() => show("chat")} />;
  if (wide) return <div className="wide">{chat({})}{guide({ title: "しおり" })}</div>;
  return (
    <>
      {view === "chat" ? chat({}) : guide({ ...head, headerExtra })}
      <TabBar variant="docked" items={[tab("chat", "チャット", <MessageCircle size={20} />), tab("guide", "しおり", <BookOpen size={20} />)]} />
    </>
  );
}

type PageProps = Omit<Parameters<typeof Page>[0], "children">;

function Chat({ id, state, progress, page, draft }: { id: string; state: State; progress: Record<string, Progress>; page: object; draft: React.RefObject<Draft> }) {
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const list = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  // 中身が伸びただけでも末尾から離れるので、上へ動いたときだけ「読み返している」とみなす。
  const onScroll = (el: HTMLElement) => {
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) stick.current = true;
    else if (el.scrollTop < top.current) stick.current = false;
    top.current = el.scrollTop;
  };
  const any = state.items.length > 0;
  // 返答の続きや、後から読み込まれる画像で伸びても、キーボードで画面が縮んでも、最後の投稿を見せ続ける。
  useLayoutEffect(() => {
    if (!any) return;
    const end = () => { if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; };
    end();
    const seen = new ResizeObserver(end);
    seen.observe(list.current!);
    seen.observe(scroll.current!);
    return () => seen.disconnect();
  }, [any]);
  return (
    <Page {...(page as PageProps)} scrollRef={scroll} onScroll={(e) => onScroll(e.currentTarget)}
      footer={<Composer id={id} draft={draft} onSent={() => { stick.current = true; }} />}>
      {any ? (
        <ChatList ref={list}>
          {state.items.map((i, n) => (
            <Fragment key={i.id}>
              {day(i.at) !== day(state.items[n - 1]?.at) && <ChatDay>{day(i.at)}</ChatDay>}
              <Message room={id} item={i} mine={i.author === state.me} members={state.members} progress={progress[i.id]} />
            </Fragment>
          ))}
        </ChatList>
      ) : (
        <EmptyState><p className="empty-title">旅行のことを何でも送ってください</p><p>予約メール、写真、行きたい場所のリンク、質問。AI が調べて答え、しおりにまとめます。</p></EmptyState>
      )}
    </Page>
  );
}

const day = (iso?: string) => iso && new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
const time = (iso?: string) => iso && new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

const Message = memo(function Message({ room, item, mine, members, progress }: { room: string; item: Item; mine: boolean; members: string[]; progress?: Progress }) {
  const [open, setOpen] = useState(false);
  const long = item.text.length > 220 || item.text.split("\n").length > 6;
  const src = `${BASE}/api/rooms/${room}/items/${item.id}/image`;
  // 文章なしで画像だけを送ると、サーバーが「（画像）」という本文を付ける。画面では画像だけで分かる。
  const only = !!item.image && item.text === "（画像）";
  const who = mine ? { side: "end" as const } : { side: "start" as const, name: item.author, avatar: <Avatar name={item.author} others={members} /> };
  return (
    <>
      <ChatRow {...who} time={time(item.at)} plain={only}>
        {item.image && <a href={src} target="_blank" rel="noreferrer"><img className="picture" src={src} alt="投稿された画像" /></a>}
        {!only && <div className="raw" data-folded={long && !open}><Linked text={item.text} /></div>}
        {long && <button type="button" className="more" onClick={() => setOpen(!open)}>{open ? "たたむ" : "全文を見る"}</button>}
      </ChatRow>
      <Reply room={room} item={item} progress={progress} />
    </>
  );
});

function Reply({ room, item, progress }: { room: string; item: Item; progress?: Progress }) {
  const toast = useToast();
  const ai = { side: "start" as const, name: "AI", avatar: <Avatar name="AI" bot /> };
  if (item.status === "done") return <ChatRow {...ai} time={time(item.repliedAt)}><Markdown body={item.reply ?? ""} /></ChatRow>;
  if (item.status === "failed") {
    return (
      <ChatRow {...ai} tone="warn">
        AI が返答できませんでした
        <p className="reason">{item.error}</p>
        <div className="again"><Button size="sm" onClick={() => api(`/rooms/${room}/items/${item.id}/retry`, {}).catch((e) => toast(message(e), "warn"))}>もう一度</Button></div>
      </ChatRow>
    );
  }
  const step = item.status === "queued" ? "順番を待っています" : progress?.text ? "書いています" : (progress?.activity ?? "考えています");
  return (
    <ChatRow {...ai}>
      {progress?.text && <Markdown body={progress.text} />}
      <p className="work"><Spinner size={20} /><span key={step} className="step">{step}</span></p>
    </ChatRow>
  );
}

function Linked({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s<>"「」（）、。]+)/).map((p, i) =>
    i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : <Fragment key={i}>{p}</Fragment>);
}

type Draft = { text: string; image?: string };

function Composer({ id, draft, onSent }: { id: string; draft: React.RefObject<Draft>; onSent: () => void }) {
  const [text, setText] = useState(draft.current.text);
  const [image, setImage] = useState(draft.current.image);
  useEffect(() => { draft.current = { text, image }; }, [draft, text, image]);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy || (!text.trim() && !image)) return;
    setBusy(true);
    try {
      onSent();
      await ask(id, { text, ...(image ? { image } : {}) });
      // 送っている間にしおりへ移ると、この部品はもう無い。書きかけの控えも直に空にしないと、送った文が入力欄に戻る。
      draft.current = { text: "" };
      setText("");
      setImage(undefined);
    } catch (x) { toast(message(x), "warn"); }
    setBusy(false);
  };
  const pick = async (f?: File) => {
    if (!f) return;
    setBusy(true);
    try { setImage(await toJpeg(f)); } catch { toast("この画像は読み込めませんでした", "warn"); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      {image && (
        <div className="attached">
          <img src={`data:image/jpeg;base64,${image}`} alt="付けた画像" />
          <IconButton label="画像を外す" icon={<X size={18} />} onClick={() => setImage(undefined)} />
        </div>
      )}
      <div className="composer">
        <IconButton label="画像を付ける" icon={<Image size={18} />} disabled={busy} onClick={() => file.current?.click()} />
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        <TextArea aria-label="チャットに送る" placeholder="予約、リンク、質問など" value={text} readOnly={busy} maxLength={50000} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(); }} />
        <IconButton type="submit" variant="filled" label="送る" icon={<Send size={16} />} loading={busy} disabled={!text.trim() && !image} />
      </div>
    </form>
  );
}

function Guide({ id, state, page, onAsk }: { id: string; state: State; page: object; onAsk: () => void }) {
  const [sending, setSending] = useState(false);
  const toast = useToast();
  const busy = state.items.some(waiting);
  const main = state.files.find((f) => f.name === "itinerary.md");
  const rest = state.files.filter((f) => f !== main);
  const plan = async () => {
    setSending(true);
    try { await ask(id, { text: "集まった情報から旅程を作って" }); onAsk(); } catch (e) { toast(message(e), "warn"); }
    setSending(false);
  };
  return (
    <Page {...(page as PageProps)}>
      {busy && <p className="work busy"><Spinner size={16} />AI が処理しています</p>}
      {main ? <div className="guide"><Markdown body={main.body} schedule /></div> : (
        <EmptyState>
          <p className="empty-title">しおりはまだありません</p>
          {state.items.length ? <Button variant="primary" loading={sending} disabled={busy} onClick={plan}>旅程を作ってもらう</Button>
            : <p>チャットに予約や行きたい場所を送ると作れます。</p>}
        </EmptyState>
      )}
      {rest.map((f) => <details className="note" key={f.name}><summary>{f.body.match(/^#\s+(.+)$/m)?.[1] ?? f.name}</summary><Markdown body={f.body} /></details>)}
    </Page>
  );
}

/** 大きな写真を縮め、撮影場所などの付帯情報を落とした JPEG（base64）にする。 */
async function toJpeg(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new window.Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const g = canvas.getContext("2d")!;
    g.fillStyle = "white";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  } finally { URL.revokeObjectURL(url); }
}

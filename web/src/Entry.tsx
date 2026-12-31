import { Alert, Button, EmptyState, ListItem, ListSection, LoadingState, Page, TextField } from "@nuage/ui";
import { type FormEvent, useEffect, useState } from "react";
import { api, BASE, message } from "./api";

type Me = { rooms: { id: string; name: string; members: string[] }[] };

export function Home() {
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState("");
  useEffect(() => { api<Me>("/me").then(setMe, (e) => setError(message(e))); }, []);
  if (error) return <Failed error={error} />;
  if (!me) return <LoadingState fill />;
  return (
    <Page title="たび" titleAs="h1">
      {me.rooms.length ? (
        <div className="entry"><ListSection>
          {me.rooms.map((r) => <ListItem key={r.id} title={r.name} subtitle={r.members.join("、")} chevron onClick={() => location.assign(`${BASE}/r/${r.id}`)} />)}
        </ListSection></div>
      ) : <EmptyState>ホストの QR コードを読み取ると参加できます。</EmptyState>}
    </Page>
  );
}

export function Join({ ticket }: { ticket: string }) {
  const [last, setLast] = useState<string>();
  const [error, setError] = useState("");
  const [joined, setJoined] = useState(false);
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ joined: string | null; name: string }>("/ticket", { ticket }).then(
      ({ joined, name }) => (joined ? location.replace(`${BASE}/r/${joined}`) : setLast(name)),
      async (e) => {
        // 参加済みの人が、前にもらったリンクから開き直すこともある。
        setJoined(await api<Me>("/me").then((me) => me.rooms.length > 0, () => false));
        setError(message(e));
      });
  }, [ticket]);
  if (error) return <Failed error={error} home={joined} />;
  if (last === undefined) return <LoadingState fill />;
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setWrong("");
    try {
      const values = { ticket, ...Object.fromEntries(new FormData(e.currentTarget)) } as { name?: string };
      let res = await api<{ id?: string; taken?: boolean }>("/join", values);
      if (res.taken) {
        if (!confirm(`「${values.name?.trim()}」さんはもう参加しています。ご本人ですか？`)) {
          setWrong("別の名前を入れてください");
          setBusy(false);
          return;
        }
        res = await api("/join", { ...values, again: true });
      }
      location.replace(`${BASE}/r/${res.id}`);
    } catch (x) { setWrong(message(x)); setBusy(false); }
  };
  return (
    <Page title="旅行に参加する" titleAs="h1">
      <form className="entry" onSubmit={submit}>
        <TextField label="ホストに聞いた合言葉" name="passphrase" required maxLength={100} autoComplete="off" autoCapitalize="none" />
        <TextField label="名前" name="name" defaultValue={last} required maxLength={20} autoComplete="nickname" />
        {wrong && <Alert>{wrong}</Alert>}
        <Button type="submit" variant="primary" block loading={busy}>参加する</Button>
      </form>
    </Page>
  );
}

export function Failed({ error, home = false }: { error: string; home?: boolean }) {
  return (
    <div className="entry">
      <Alert title="開けませんでした">{error}</Alert>
      {home ? <Button variant="primary" block onClick={() => location.assign(`${BASE}/`)}>参加中の旅行を開く</Button>
        : <Button block onClick={() => location.reload()}>読み込み直す</Button>}
    </div>
  );
}

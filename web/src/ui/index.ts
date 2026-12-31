/**
 * @nuage/ui を包む層である。画面からは @nuage/ui を直接使わず、ここを通す。
 * ここに足した配色（theme.css）と会話の部品（Chat.tsx）は、@nuage/ui 本体へ移す想定で、このアプリに固有のことを持ち込まない。
 */
import "@nuage/ui/styles.css";
import "./theme.css";
import "./chat.css";

export {
  Alert, AppShell, BackButton, Button, EmptyState, IconButton, ListItem, ListSection, LoadingState, Page, Spinner, TabBar, TextArea, TextField, ToastProvider, useIsWide, useToast,
} from "@nuage/ui";
export { Avatar, ChatDay, ChatRow } from "./Chat";

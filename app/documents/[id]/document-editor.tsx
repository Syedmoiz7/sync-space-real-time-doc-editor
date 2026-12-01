"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { displayNameFromEmail } from "@/lib/types";
import { SharePanel } from "./share-panel";

const SAVE_DELAY_MS = 800;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type DocState = { title: string; content: string };
type Role = "owner" | "editor" | "viewer";
type LoadState =
  | { status: "loading" }
  | { status: "not-found" }
  | { status: "error"; message: string }
  | { status: "ready"; userId: string; email: string; role: Role };
type SaveStatus = "saved" | "unsaved" | "saving" | "error";
type ConnectionStatus = "connecting" | "live" | "reconnecting";
type Peer = { key: string; name: string; isSelf: boolean };
type UpdatePayload = DocState & { clientId: string };

export function DocumentEditor({ documentId }: { documentId: string }) {
  const router = useRouter();
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [doc, setDoc] = useState<DocState>({ title: "", content: "" });
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>("connecting");
  const [peers, setPeers] = useState<Peer[]>([]);

  // Refs hold the values realtime callbacks need, so they never read stale state.
  const latest = useRef<DocState>({ title: "", content: "" });
  const dirty = useRef(false);
  const missedBroadcast = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const subscribed = useRef(false);
  const clientId = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const canEdit = load.status === "ready" && load.role !== "viewer";

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  const fetchDocument = useCallback(async () => {
    return getSupabaseBrowserClient()
      .from("documents")
      .select("title, content, owner_id")
      .eq("id", documentId)
      .maybeSingle();
  }, [documentId]);

  const loadDocument = useCallback(async () => {
    if (!UUID_PATTERN.test(documentId)) {
      setLoad({ status: "not-found" });
      return;
    }
    const supabase = getSupabaseBrowserClient();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) {
      router.replace("/login");
      return;
    }
    const user = userData.user;

    // RLS returns no row for documents the user is not allowed to read, so a
    // guessed or foreign ID looks exactly like a missing one.
    const { data, error } = await fetchDocument();
    if (error) {
      setLoad({ status: "error", message: error.message });
      return;
    }
    if (!data) {
      setLoad({ status: "not-found" });
      return;
    }

    let role: Role = "owner";
    if (data.owner_id !== user.id) {
      const { data: membership } = await supabase
        .from("document_members")
        .select("role")
        .eq("document_id", documentId)
        .eq("user_id", user.id)
        .maybeSingle();
      role = membership?.role === "editor" ? "editor" : "viewer";
    }

    latest.current = { title: data.title, content: data.content };
    setDoc(latest.current);
    setLoad({ status: "ready", userId: user.id, email: user.email ?? "", role });
  }, [documentId, fetchDocument, router]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void loadDocument();
  }, [loadDocument]);

  // ---------------------------------------------------------------------------
  // Applying remote state without throwing the local caret around
  // ---------------------------------------------------------------------------

  const applyRemote = useCallback((next: DocState) => {
    const el = textareaRef.current;
    const previous = latest.current.content;
    latest.current = { title: next.title, content: next.content };
    setDoc(latest.current);

    if (!el || document.activeElement !== el || previous === next.content) return;

    let prefix = 0;
    const max = Math.min(previous.length, next.content.length);
    while (prefix < max && previous[prefix] === next.content[prefix]) prefix++;

    const delta = next.content.length - previous.length;
    const shift = (pos: number) => (pos > prefix ? Math.max(prefix, pos + delta) : pos);
    const start = shift(el.selectionStart);
    const end = shift(el.selectionEnd);
    requestAnimationFrame(() => el.setSelectionRange(start, end));
  }, []);

  const refreshFromServer = useCallback(async () => {
    const { data } = await fetchDocument();
    if (data && !dirty.current) applyRemote({ title: data.title, content: data.content });
  }, [applyRemote, fetchDocument]);

  // ---------------------------------------------------------------------------
  // Durable persistence (debounced) — separate from live broadcast
  // ---------------------------------------------------------------------------

  const save = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!dirty.current) return;

    dirty.current = false;
    const snapshot = latest.current;
    setSaveStatus("saving");

    const { error } = await getSupabaseBrowserClient()
      .from("documents")
      .update({ title: snapshot.title, content: snapshot.content })
      .eq("id", documentId)
      .select("id")
      .single();

    if (error) {
      dirty.current = true;
      setSaveError(error.message);
      setSaveStatus("error");
      return;
    }
    setSaveError(null);
    setSaveStatus(dirty.current ? "unsaved" : "saved");
  }, [documentId]);

  const scheduleSave = useCallback(() => {
    dirty.current = true;
    setSaveStatus("unsaved");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
  }, [save]);

  // ---------------------------------------------------------------------------
  // Live broadcast
  // ---------------------------------------------------------------------------

  const broadcastState = useCallback(() => {
    const channel = channelRef.current;
    if (!channel || !subscribed.current || !clientId.current) {
      missedBroadcast.current = true;
      return;
    }
    missedBroadcast.current = false;
    const payload: UpdatePayload = { ...latest.current, clientId: clientId.current };
    void channel.send({ type: "broadcast", event: "update", payload });
  }, []);

  function handleLocalChange(next: DocState) {
    latest.current = next;
    setDoc(next);
    broadcastState();
    scheduleSave();
  }

  const ready = load.status === "ready";
  const userName = load.status === "ready" ? displayNameFromEmail(load.email) : "";

  useEffect(() => {
    if (!ready) return;

    const supabase = getSupabaseBrowserClient();
    clientId.current ??= crypto.randomUUID();
    const selfKey = clientId.current;
    let cancelled = false;

    const channel = supabase.channel(`document:${documentId}`, {
      config: {
        private: true,
        broadcast: { self: false },
        presence: { key: selfKey },
      },
    });
    channelRef.current = channel;

    channel
      .on("broadcast", { event: "update" }, ({ payload }) => {
        const update = payload as UpdatePayload;
        if (update.clientId !== selfKey) applyRemote(update);
      })
      .on("broadcast", { event: "sync-request" }, () => {
        // A peer just (re)joined. Only clients holding unsaved edits know
        // something the database does not, so only they answer.
        if (dirty.current) broadcastState();
      })
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{ name: string }>();
        setPeers(
          Object.entries(state).map(([key, metas]) => ({
            key,
            name: metas[0]?.name ?? "Anonymous",
            isSelf: key === selfKey,
          })),
        );
      });

    void (async () => {
      await supabase.realtime.setAuth();
      if (cancelled) return;

      channel.subscribe(async (status, err) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED") {
          subscribed.current = true;
          setConnection("live");
          await channel.track({ name: userName });

          // Catch up on anything missed while disconnected: push our own
          // offline edits, otherwise reload the saved copy, then ask peers
          // for edits that are not saved yet.
          if (missedBroadcast.current || dirty.current) broadcastState();
          else await refreshFromServer();
          void channel.send({ type: "broadcast", event: "sync-request", payload: {} });
        } else {
          subscribed.current = false;
          setConnection("reconnecting");
          if (err) console.error("Realtime channel error", err);
        }
      });
    })();

    return () => {
      cancelled = true;
      subscribed.current = false;
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [ready, documentId, userName, applyRemote, broadcastState, refreshFromServer]);

  // Flush pending edits when leaving, and warn if they might be lost.
  useEffect(() => {
    const onPageHide = () => void save();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      void save();
    };
  }, [save]);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (load.status === "loading") {
    return <p className="p-6 text-muted">Loading document…</p>;
  }

  if (load.status === "not-found") {
    return (
      <main className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-xl font-semibold">Document not found</h1>
        <p className="text-muted">It doesn’t exist, or you don’t have access to it.</p>
        <Link href="/documents" className="text-accent underline">
          Back to your documents
        </Link>
      </main>
    );
  }

  if (load.status === "error") {
    return (
      <main className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-xl font-semibold">Couldn’t open this document</h1>
        <p className="text-sm text-danger">{load.message}</p>
        <button type="button" onClick={() => void loadDocument()} className="text-accent underline">
          Try again
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/documents" className="text-sm text-muted hover:text-foreground">
          ← All documents
        </Link>
        <div className="flex items-center gap-4 text-sm">
          <ConnectionBadge status={connection} />
          {canEdit && <SaveBadge status={saveStatus} />}
        </div>
      </div>

      <input
        value={doc.title}
        readOnly={!canEdit}
        onChange={(e) => handleLocalChange({ ...latest.current, title: e.target.value })}
        placeholder="Untitled document"
        maxLength={200}
        aria-label="Document title"
        className="bg-transparent text-3xl font-semibold tracking-tight outline-none"
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <PresenceList peers={peers} />
        {load.role === "viewer" && (
          <span className="rounded-full border border-line px-2 py-0.5 text-xs text-muted">
            View only
          </span>
        )}
      </div>

      {saveStatus === "error" && saveError && (
        <div role="alert" className="flex items-center justify-between rounded-lg border border-danger/30 bg-card px-3 py-2 text-sm">
          <span className="text-danger">Changes not saved: {saveError}</span>
          <button type="button" onClick={() => void save()} className="underline">
            Retry
          </button>
        </div>
      )}

      <textarea
        ref={textareaRef}
        value={doc.content}
        readOnly={!canEdit}
        onChange={(e) => handleLocalChange({ ...latest.current, content: e.target.value })}
        placeholder={canEdit ? "Start writing…" : "This document is empty."}
        aria-label="Document content"
        className="min-h-[60vh] flex-1 resize-none rounded-xl border border-line bg-card p-5 font-mono text-[15px] leading-relaxed outline-none focus:border-accent"
      />

      {load.role === "owner" && <SharePanel documentId={documentId} />}
    </main>
  );
}

function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const label = { connecting: "Connecting…", live: "Live", reconnecting: "Reconnecting…" }[status];
  const color = status === "live" ? "bg-accent" : "bg-amber-500";
  return (
    <span className="flex items-center gap-1.5 text-muted">
      <span className={`h-2 w-2 rounded-full ${color}`} />
      {label}
    </span>
  );
}

function SaveBadge({ status }: { status: SaveStatus }) {
  const label = { saved: "All changes saved", unsaved: "Unsaved changes", saving: "Saving…", error: "Save failed" }[status];
  return <span className={status === "error" ? "text-danger" : "text-muted"}>{label}</span>;
}

function PresenceList({ peers }: { peers: Peer[] }) {
  if (peers.length === 0) return <span className="text-sm text-muted">Connecting to collaborators…</span>;
  const sorted = [...peers].sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Viewing now:</span>
      {sorted.map((peer) => (
        <span
          key={peer.key}
          className={`rounded-full px-2.5 py-0.5 ${peer.isSelf ? "bg-accent text-accent-ink" : "border border-line bg-card"}`}
        >
          {peer.isSelf ? `${peer.name} (you)` : peer.name}
        </span>
      ))}
    </div>
  );
}

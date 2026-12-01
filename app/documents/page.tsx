"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { displayNameFromEmail, type DocumentSummary } from "@/lib/types";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; userId: string; email: string; documents: DocumentSummary[] };

export default function DocumentsPage() {
  const router = useRouter();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      router.replace("/login");
      return;
    }

    // RLS limits this to documents the user owns or has been shared.
    const { data, error } = await supabase
      .from("documents")
      .select("id, title, owner_id, updated_at")
      .order("updated_at", { ascending: false });

    if (error) {
      setState({ status: "error", message: error.message });
      return;
    }
    setState({
      status: "ready",
      userId: userData.user.id,
      email: userData.user.email ?? "",
      documents: data,
    });
  }, [router]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void load();
  }, [load]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setCreateError(null);

    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase
      .from("documents")
      .insert({ title: title.trim() || "Untitled document" })
      .select("id")
      .single();

    if (error) {
      setCreateError(error.message);
      setCreating(false);
      return;
    }
    router.push(`/documents/${data.id}`);
  }

  async function handleSignOut() {
    await getSupabaseBrowserClient().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 p-6">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your documents</h1>
          {state.status === "ready" && (
            <p className="text-sm text-muted">Signed in as {displayNameFromEmail(state.email)}</p>
          )}
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-card"
        >
          Sign out
        </button>
      </header>

      <form onSubmit={handleCreate} className="flex gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="New document title"
          maxLength={200}
          className="flex-1 rounded-lg border border-line bg-white px-3 py-2 outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={creating}
          className="rounded-lg bg-accent px-4 py-2 font-medium text-accent-ink disabled:opacity-60"
        >
          {creating ? "Creating…" : "Create"}
        </button>
      </form>
      {createError && (
        <p role="alert" className="-mt-6 text-sm text-danger">
          Could not create the document: {createError}
        </p>
      )}

      {state.status === "loading" && <p className="text-muted">Loading documents…</p>}

      {state.status === "error" && (
        <div role="alert" className="rounded-lg border border-danger/30 bg-card p-4 text-sm">
          <p className="text-danger">Could not load documents: {state.message}</p>
          <button type="button" onClick={() => void load()} className="mt-2 underline">
            Try again
          </button>
        </div>
      )}

      {state.status === "ready" && state.documents.length === 0 && (
        <p className="rounded-lg border border-dashed border-line p-8 text-center text-muted">
          No documents yet. Create your first one above.
        </p>
      )}

      {state.status === "ready" && state.documents.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
          {state.documents.map((doc) => (
            <li key={doc.id}>
              <Link
                href={`/documents/${doc.id}`}
                className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-background"
              >
                <span className="truncate font-medium">{doc.title || "Untitled document"}</span>
                <span className="flex shrink-0 items-center gap-3 text-xs text-muted">
                  {doc.owner_id !== state.userId && (
                    <span className="rounded-full border border-line px-2 py-0.5">Shared with you</span>
                  )}
                  {new Date(doc.updated_at).toLocaleString()}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

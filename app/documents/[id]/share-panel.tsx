"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Member = { user_id: string; email: string; role: "viewer" | "editor" };

export function SharePanel({ documentId }: { documentId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Member["role"]>("editor");
  const [pending, setPending] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  const loadMembers = useCallback(async () => {
    const { data, error } = await getSupabaseBrowserClient().rpc("list_document_members", {
      p_document_id: documentId,
    });
    if (error) {
      setListError(error.message);
      return;
    }
    setListError(null);
    setMembers(data ?? []);
  }, [documentId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial data fetch
    void loadMembers();
  }, [loadMembers]);

  async function handleShare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setShareError(null);
    const { error } = await getSupabaseBrowserClient().rpc("share_document", {
      p_document_id: documentId,
      p_email: email,
      p_role: role,
    });
    setPending(false);
    if (error) {
      setShareError(error.message);
      return;
    }
    setEmail("");
    void loadMembers();
  }

  async function handleRemove(userId: string) {
    const { error } = await getSupabaseBrowserClient()
      .from("document_members")
      .delete()
      .eq("document_id", documentId)
      .eq("user_id", userId);
    if (error) {
      setListError(error.message);
      return;
    }
    void loadMembers();
  }

  return (
    <section className="rounded-xl border border-line bg-card p-4">
      <h2 className="font-medium">Share</h2>
      <form onSubmit={handleShare} className="mt-3 flex flex-wrap gap-2">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Collaborator's email"
          className="min-w-0 flex-1 rounded-lg border border-line bg-white px-3 py-1.5 text-sm outline-none focus:border-accent"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as Member["role"])}
          className="rounded-lg border border-line bg-white px-2 py-1.5 text-sm"
        >
          <option value="editor">Can edit</option>
          <option value="viewer">Can view</option>
        </select>
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-60"
        >
          {pending ? "Sharing…" : "Share"}
        </button>
      </form>
      {shareError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {shareError}
        </p>
      )}
      {listError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {listError}
        </p>
      )}

      {members.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Only you have access. The person must have signed up first.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line text-sm">
          {members.map((member) => (
            <li key={member.user_id} className="flex items-center justify-between py-2">
              <span>
                {member.email}{" "}
                <span className="text-muted">· {member.role === "editor" ? "can edit" : "can view"}</span>
              </span>
              <button
                type="button"
                onClick={() => void handleRemove(member.user_id)}
                className="text-muted hover:text-danger"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

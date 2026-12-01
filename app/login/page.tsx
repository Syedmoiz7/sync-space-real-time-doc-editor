"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Mode = "sign-in" | "sign-up";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setNotice(null);

    const supabase = getSupabaseBrowserClient();
    const credentials = { email: email.trim(), password };

    if (mode === "sign-in") {
      const { error } = await supabase.auth.signInWithPassword(credentials);
      if (error) {
        setError(error.message);
        setPending(false);
        return;
      }
    } else {
      const { data, error } = await supabase.auth.signUp(credentials);
      if (error) {
        setError(error.message);
        setPending(false);
        return;
      }
      if (!data.session) {
        setNotice("Account created. Check your inbox to confirm your email, then sign in.");
        setMode("sign-in");
        setPending(false);
        return;
      }
    }

    router.replace("/documents");
    router.refresh();
  }

  const isSignIn = mode === "sign-in";

  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-card p-8 shadow-sm">
        <h1 className="text-2xl font-semibold tracking-tight">SyncSpace</h1>
        <p className="mt-1 text-sm text-muted">
          {isSignIn ? "Sign in to your documents." : "Create an account to start writing."}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-sm font-medium">
            Email
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-lg border border-line bg-white px-3 py-2 font-normal outline-none focus:border-accent"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Password
            <input
              type="password"
              required
              minLength={6}
              autoComplete={isSignIn ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-lg border border-line bg-white px-3 py-2 font-normal outline-none focus:border-accent"
            />
          </label>

          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          {notice && <p className="text-sm text-accent">{notice}</p>}

          <button
            type="submit"
            disabled={pending}
            className="rounded-lg bg-accent px-4 py-2 font-medium text-accent-ink disabled:opacity-60"
          >
            {pending ? "Please wait…" : isSignIn ? "Sign in" : "Create account"}
          </button>
        </form>

        <button
          type="button"
          onClick={() => {
            setMode(isSignIn ? "sign-up" : "sign-in");
            setError(null);
            setNotice(null);
          }}
          className="mt-4 w-full text-center text-sm text-muted underline-offset-4 hover:underline"
        >
          {isSignIn ? "No account? Create one" : "Already have an account? Sign in"}
        </button>
      </div>
    </main>
  );
}

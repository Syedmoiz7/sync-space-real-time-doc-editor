# SyncSpace

A small real-time collaborative document editor built with Next.js and Supabase. Signed-in users create documents, share them, and edit them together: an edit in one browser session appears in the other without refreshing.

## Features

- Email and password sign-up and sign-in (Supabase Auth)
- Document list showing documents you own and documents shared with you
- Create, rename, and edit documents in a plain textarea
- Live sync over a private Supabase Realtime channel (Broadcast)
- Presence labels showing who else is viewing the document
- Debounced save to Postgres, so a refresh still shows the latest text
- Sharing by email, with editor and viewer roles
- Row Level Security, so another account cannot open a private document by guessing its id

## Setup

1. Install dependencies.

   ```bash
   npm install
   ```

2. Create `.env.local` in the project root with the values from the Supabase dashboard (Project Settings → API Keys, and the Project URL from the Connect dialog):

   ```bash
   NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```

   Use the publishable key only. Never put the secret or service-role key in this file. `.env.local` is gitignored.

3. In the Supabase SQL editor, run the whole of:

   `supabase/migrations/20261201000000_init_syncspace.sql`

   It creates the tables, the row level security policies, the sharing functions, and the Realtime channel policies.

4. In Authentication → Sign In / Providers → Email, turn off **Confirm email** so sign-up returns a session immediately. Leave it on and the sign-up page will ask the user to confirm by email instead.

5. Start the app.

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000).

## How to try two people

1. Sign up as user A and create a document.
2. In a second browser profile (or an incognito window), sign up as user B.
3. As A, scroll to the Share section and share the document with B's email, choosing "Can edit".
4. As B, refresh the document list. The document appears marked "Shared with you".
5. Type in one window. The other updates without a refresh, and both names appear under "Viewing now".
6. Refresh either window. The text should match what was saved.
7. Sign in as a third user and paste the document's URL. The page says "Document not found", because row level security returns no row.

The same account in two windows also syncs, which is enough to see live updates before sharing with a second account.

## Architecture

```text
Keystroke → React state
         → Realtime Broadcast on private channel document:<id>   (other sessions, instant)
         → debounced UPDATE of documents                          (Postgres, 800ms after typing stops)

Channel reports SUBSCRIBED (first join and every reconnect)
         → push unsaved local edits, or reload the saved row
         → ask peers for any edits they have not saved yet
```

- **Live path.** Each document has one Realtime channel named `document:<uuid>`, joined with `private: true` and `broadcast.self = false`. Policies on `realtime.messages` let anyone who can read the document receive messages, and only an owner or editor broadcast edits. Presence uses the same channel.
- **Durable path.** Title and content are written to `documents` 800ms after the last keystroke, and again when the page is hidden or the component unmounts. A `before update` trigger refreshes `updated_at` and keeps `owner_id` and `created_at` from being changed.
- **Catch-up.** Broadcast is ephemeral, so a client that was disconnected would miss edits. On every `SUBSCRIBED`, the client reloads the saved row unless it has unsaved typing of its own, and it asks other clients to resend anything they have not saved yet. That covers edits made during the gap that are not in the database yet.
- **Conflicts.** Last write wins on the whole title and content strings. Two people typing at the same time can overwrite each other's characters. There is no CRDT.

## Security

- Row level security is enabled on `documents` and `document_members`, and the `anon` role has no grants on either table.
- Select: owner or member. Update: owner or editor. Delete: owner only. Insert: `owner_id` must be `auth.uid()`.
- The access checks live in `SECURITY DEFINER` functions in a `private` schema that is not exposed to the API, which avoids infinite recursion between the two tables' policies.
- `share_document` and `list_document_members` are `SECURITY DEFINER` so they can resolve emails in `auth.users`. Both check `auth.uid()` themselves, and only the owner can share.
- The browser uses the publishable key. The service role is not in client code.
- `proxy.ts` refreshes the auth session with `getClaims()` and sends signed-out visitors to `/login`. This is a convenience redirect; the policies are what protect the data.

## Known limits

- Plain textarea, not rich text
- No comments, version history, or offline editing
- Sharing is invite-by-email, and the other person must already have an account
- Simultaneous typing is last-write-wins; a CRDT such as Yjs would be the next step
- Every keystroke broadcasts the full document text, which is fine for small documents
- Revoking someone's access takes effect for live updates only when their connection drops; they can no longer save
- Typing in the last fraction of a second can be lost if the tab is killed before the debounced save runs

## Layout

| Path | Purpose |
| --- | --- |
| `supabase/migrations/20261201000000_init_syncspace.sql` | Tables, RLS, sharing functions, Realtime policies |
| `lib/supabase/client.ts` | Shared browser Supabase client |
| `lib/types.ts` | Document types and display-name helper |
| `proxy.ts` | Session refresh and route guard |
| `app/login/page.tsx` | Sign in and sign up |
| `app/documents/page.tsx` | Document list and create |
| `app/documents/[id]/page.tsx` | Editor route |
| `app/documents/[id]/document-editor.tsx` | Editor, broadcast, save, presence, catch-up |
| `app/documents/[id]/share-panel.tsx` | Share by email, list and remove members |

## Walkthrough

1. Auth cookies are refreshed in the proxy. The pages read the user with `getUser()`, then query Postgres. Row level security, not the page, decides which rows come back, so a guessed document id returns nothing.
2. The editor keeps React state for instant typing, broadcasts that state on the private channel, and saves the same string after a short debounce.
3. The other session applies the broadcast and shifts the caret so the cursor does not jump. On subscribe, and again after a dropped connection, it reloads the saved row and asks peers for anything not saved yet.
4. Two people typing at once: the later broadcast and the later `UPDATE` win. A CRDT such as Yjs would merge overlapping edits instead of replacing them.

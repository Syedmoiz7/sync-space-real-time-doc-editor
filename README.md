# SyncSpace

A small real-time document editor. Signed-in users create documents, edit them with someone else, and see those edits without refreshing.

## Features

- Email and password sign-up and sign-in (Supabase Auth)
- Document list for documents you own or that were shared with you
- Create, open, and edit a document
- Live text sync over a private Supabase Realtime channel (Broadcast)
- Presence labels for other people in the same document
- Debounced save to Postgres, so a refresh still shows the latest saved text
- Row Level Security so another account cannot open a private document by guessing its id

## Setup

1. Install dependencies.

   ```bash
   npm install
   ```

2. Copy `.env.local.example` to `.env.local`.

   - `NEXT_PUBLIC_SUPABASE_URL` — project URL
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — publishable key, or `NEXT_PUBLIC_SUPABASE_ANON_KEY` if you use the legacy anon key

   The app checks the publishable key first, then the anon key. Do not put the service-role or secret key in either variable. `.env.local` is gitignored.

3. In the Supabase SQL editor for the project in `.env.local`, run:

   `supabase/migrations/20260330100000_syncspace_schema.sql`

   That project does not have `public.documents` yet. The script creates the tables, row level security, Realtime channel policies, and `share_document`. If you run it again, it replaces the SyncSpace policies named in the file.

4. In Authentication → Providers, enable Email. For a local demo, turn off “Confirm email” so sign-up returns a session immediately.

5. Start the app.

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000).

## How to try two people

1. Sign up as user A and create a document.
2. In a second browser profile, sign up as user B.
3. As A, share the document with B’s email. B should see it in the document list and can edit it.
4. Type in one window. The other window updates without a refresh.
5. Refresh either window. The text should match what was saved.
6. While signed in as B, open a document id that B was not given. The page should say the document is not available. The same request against the API returns no row because of RLS.

The same account in two windows also syncs. That is enough to see live updates before you share with a second account.

## Architecture

```text
Keystroke → React state
         → Realtime Broadcast on private channel doc:<id>   (other sessions)
         → debounced UPDATE of documents                     (Postgres, ~600ms)

Channel joins again (including after a reconnect)
         → SELECT the row and apply it if this client has no unsaved typing
```

- **Live path.** Broadcast on `doc:<uuid>` with `private: true` and `broadcast.self = false`. Realtime RLS allows a read-capable user to join, and only an owner or editor to publish edits. Presence uses the same channel.
- **Durable path.** Title and content are written to `documents` after 600ms, and again on blur or when the page is hidden. The `updated_at` trigger bumps the timestamp. `owner_id` cannot be changed by an update.
- **Catch-up.** Broadcast is ephemeral. When the channel reports `SUBSCRIBED`, the client reads the row from Postgres so a missed message or a reconnect does not leave the editor stale. Unsaved local typing is kept until that client’s own save finishes.
- **Conflicts.** Last write wins on the whole title and content strings. Two people typing at once can overwrite each other. There is no CRDT.

## Security

- RLS is enabled on `documents` and `document_members`.
- Select: owner or member. Update: owner or editor. Insert: `owner_id` must be `auth.uid()`.
- `share_document` is `security definer`, checks `auth.uid()`, and only the owner can insert an editor by email.
- The browser uses the publishable key. The service role is not in client code.
- `proxy.ts` refreshes the auth session with `getClaims()` and sends anonymous visitors from `/documents` to `/login`.

## Known limits

- Plain textarea, not rich text
- No comments, history, or offline editing
- Sharing is invite-by-email as an editor, not a full permissions UI
- Simultaneous typing is last-write-wins
- A keystroke in the last fraction of a second can be lost if the tab is killed before the debounced save runs

## Layout

| Path | Purpose |
| --- | --- |
| `supabase/migrations/20260330100000_syncspace_schema.sql` | Tables, RLS, Realtime policies |
| `lib/supabase/` | Browser client, server client, session proxy |
| `proxy.ts` | Session refresh and route guard |
| `app/login/page.tsx` | Sign in |
| `app/signup/page.tsx` | Create an account |
| `app/documents/page.tsx` | Document list and create |
| `components/CollaborativeEditor.tsx` | Editor, broadcast, save, presence |

## Walkthrough

1. Auth cookies are refreshed in the proxy. Pages read the user with `getClaims()`, then query Postgres. RLS, not the page, decides which rows come back.
2. The editor keeps React state for instant typing, broadcasts that state to the private channel, and saves the same string after a short debounce.
3. The other session applies the broadcast. On subscribe, and again after a dropped connection, it reloads the saved row.
4. Two people typing at once: the later broadcast and the later `UPDATE` win. A CRDT such as Yjs would be the next step if overlapping edits need to merge.

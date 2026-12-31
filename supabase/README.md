# Optional Studio accounts

Guest mode uses browser storage. Sign-in is enabled only by a configured static web build. Portable downloads and the optional laptop companion keep their own library. The web app uses the Supabase browser SDK with a publishable key. PostgreSQL row policies and a private Storage bucket restrict each user to their own account.

## Test locally

Install Node 24, Chrome, Docker and the Supabase CLI. From the Studio repository run `npm ci`, then start the local services with `supabase start -x imgproxy,postgres-meta,studio,mailpit,vector,realtime,logflare,edge-runtime,supavisor`. Use a local machine with no public forwarding. This isolated stack uses localhost API port 58321 and database port 58322. Local accounts skip email confirmation for testing. Keep real scores and credentials out of test profiles.

- `npm run preview:accounts` starts a loopback website at [127.0.0.1:8787](http://127.0.0.1:8787/play/studio/). Press Ctrl+C when finished.
- `npm run check` covers the guest site, portable app, shared modules and account connection scenarios with the real browser SDK and a simulated service.
- `npm run test:accounts` tests signup, sign-in, sign-out, multiple browser profiles, two users, concurrent saves, a dropped connection, guest copy and portable backup import. Test accounts are generated and removed locally. Set `STUDIO_TEST_WEBKIT` to the path of an installed Playwright WebKit executable for the second device.
- `supabase db advisors --local` checks the applied schema. The separate `check-access.sql` fixture is for an empty disposable PostgreSQL cluster only. It supplies its own mock Auth and Storage schemas and rolls back.
- When done, stop only this project with `supabase stop --project-id music-practice-studio`.

## Configure a hosted site

1. Create a **dedicated** Supabase project. Review and apply the versioned migration from `supabase/migrations/`. Verify the owner-only policies on `studio_records` and `storage.objects`, and confirm that `studio-scores` is private. The project must have no unrelated storage grants.
2. Set the Auth site URL to the public Studio chooser, including its trailing slash. For this deployment that is `https://musicpracticestudio.vercel.app/play/studio/`. Allow that exact callback and the password recovery URL ending in `/play/studio/?change=password`. Use a separate test project or an explicitly allowed protected preview callback for preview sign-ins. Do not push the local development Auth configuration to a hosted project.
3. Enable email/password authentication, email verification and [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp) for external users. Verify confirmation and reset emails with a test inbox. PKCE links must be opened in the same browser that requested them. An optional Google, Apple or GitHub provider must be configured in Supabase before it is offered.
4. Set these build variables in the intended environment. They are designed to be public. Keep database passwords, secret keys and privileged credentials out of the web build.

| Name | Example or source |
| --- | --- |
| `STUDIO_SUPABASE_URL` | Project URL ending in `.supabase.co` |
| `STUDIO_SUPABASE_PUBLISHABLE_KEY` | A publishable API key beginning with `sb_publishable_` |
| `STUDIO_PROVIDER` | Defaults to `email`. Optionally add `google`, `github` or `apple` |

5. Run `npm run build:web`. Deploy only the static output to a protected preview. Check sign-in, a saved test score and history across two browser profiles before promoting the tested build. Without the URL and key, builds remain guest-only.

## What syncs

Each score is stored in a private object with its original bytes and any attached or reviewed notes. The limit is 32 MiB combined. Practice rounds, finger choices, folders, guitar lessons and theory progress live in user-owned records. Writes compare revisions and retry concurrent progress edits. A newer score version requires reopening before another edit. Account changes reload other tabs and pending piano rounds are isolated per user until acknowledged.

Each sync request has 15 seconds to start receiving a response and 60 seconds total to finish. File uploads and JSON writes of 64 KiB or more get the full 60 seconds to send and receive data. Automatic PostgREST retries are disabled, including waits requested by a 503 response. A library action may involve multiple requests.

When the service can’t renew an expired session, bundled lessons open under the remembered account and rounds wait in its queue. Sign-out checks that the original session is gone from browser storage. A renewal in another tab keeps the same session ID. A new sign-in gets a different ID and is left alone. The logout request has four seconds, including any error response body. Server revocation is best effort, so you can still sign out locally when the service is unavailable.

Guest and backup imports require explicit confirmation, merge records by ID, skip previously deleted scores and leave the source in place. A desktop backup is parsed and verified locally, up to 64 MiB. Microphone recordings, calibration, detector corrections and display settings stay on the device. Signing out returns to the guest library. On a shared computer use a separate browser profile and clear local data when appropriate. Clearing data also removes guest files and unsynced changes.

Deleting a user in Supabase removes their database records. It does not remove the score files in Storage. Delete that user’s folder there as well.

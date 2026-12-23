# Put away for now

Railway and Google Workspace were cancelled in late 2026. Nothing here is broken
and nothing was deleted from the code; these are the pieces that only make sense
while those are paid for, and how to pick them up again.

## Railway: the full site with accounts, comments and the admin panel

- `railway/docker.yml` built the server image after every push to `main`. Move it
  back to `.github/workflows/docker.yml`.
- `railway/railway.json` set the builder and the health check. Move it back to
  the top of the repository.

Then, on Railway:

1. Run the service from the image `ghcr.io/tomo4t/the-jewels:latest`.
2. Give it a **volume mounted at `/data`**. It holds the database and every
   uploaded chapter; without it both are wiped on each deploy.
3. Set `SESSION_SECRET`, and `PUBLIC_ORIGIN` to `https://www.tomojw.com`. The
   optional settings (Resend, Google sign-in, Drive backups) are described in
   `.env.example`.
4. Put the old accounts back, if Railway no longer has them. The site saved
   itself to Google Drive every week, in the folder "The Jewels backups"; the
   last copy is from 28 October 2026, the day it was switched off. Unpack it and
   put `jewels.db` and `content/` in `/data`.
5. Point the `www` record at Railway again, take the custom domain out of the
   repository's Pages settings, and turn off `.github/workflows/pages.yml`.
6. Update the hosting lines in `src/pages/privacy.js`.

Any computer that runs Docker works in place of Railway: see "Docker anywhere
else" in the main README.

## Google Workspace: contact@tomojw.com

The address is off the contact page while nobody receives it. To bring it back,
or to use another one, set `EMAIL` in `src/pages/contact.js`.

"Sign in with Google" and the Google Drive backup are separate from Workspace.
They hide themselves whenever their keys are not set, so nothing had to be moved.

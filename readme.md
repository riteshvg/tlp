This is a repository connected with Netlify which is the hosting provider for my website The Learning Project.

## Reminisce

Reminisce is a private dated journal at `/reminisce/`. The archive groups saved entries by year and month; the calendar's year picker also jumps to years without entries. The compact calendar marks saved memories with a green dot; select a day to read its text and photos or edit it in the side panel (a bottom sheet on mobile). Select multiple photos when editing and open a saved photo to browse the memory's gallery in a lightbox. A Cloudflare Worker validates the existing Google OAuth client and the owner's verified email on every API and photo request. Entries and photos stay in a private S3 bucket, accessed through a bucket-scoped federated AWS role. The Markdown editor saves one entry per date. Removing a photo from an entry does not delete the underlying S3 object.

The local, untracked `wrangler.jsonc` configures the Worker, routes and S3 federation; it must be recreated when deploying from another machine. Set `REMINISCE_OWNER_EMAIL` as a Cloudflare Worker secret. The IAM role trusts only this Worker and permits listing entries and reading or writing entry and photo objects in the private bucket. Keep S3 public access blocked; do not put private entries or photos in Hugo's public content or static directories.

Reminisce responses carry `X-Robots-Tag: noindex, nofollow, noarchive`; the landing page also has a robots meta tag. Keep the public sign-in page crawlable so search engines can see the directive. Private entries and photos remain protected by authentication, not by indexing directives.

Run `node --test tests/reminisce-worker.test.mjs` to check the Worker. The Google OAuth client must allow the site's origin; preview and local origins need separate OAuth configuration.
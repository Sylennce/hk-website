# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Personal portfolio site for Harrison Keen (`harrisonkeen.tech`). Vanilla HTML5 + CSS3 with a little inline vanilla JS — no build tools, no frameworks, no package manager, no dependencies. Every page is a single self-contained `.html` file with its CSS in one `<style>` block.

## Development

No build step. Open `index.html` directly in a browser, or use a local static server:

```bash
python3 -m http.server 8000   # `python` is not on PATH on this machine
```

Prefer the server over `file://` when testing the acting page, so video loading and seeking
behave the way they do in production.

## Deployment

**Host: Cloudflare Workers with static assets** (moved off Netlify 2026-11-20, after Netlify's
free credits ran out and paused production deploys). Pushing to `main` on
`github.com/Sylennce/hk-website` deploys to production via Cloudflare Workers Builds. **There is no
staging environment.** Check locally before pushing. For a manual deploy run `./deploy.sh`. It
deploys `git archive HEAD` and never the working folder, because the checkout holds gitignored
personal files (PDFs, raw photos) that must not go public. Never run a bare `wrangler deploy` here.

| Layer | Provider | Detail |
|---|---|---|
| Registrar | Hostinger | `harrisonkeen.tech`, expires 2027-03-11 |
| DNS | Cloudflare | `damian` / `tara.ns.cloudflare.com` |
| Host | Cloudflare Worker `hk-website` | apex = Workers custom domain (`wrangler.jsonc` `routes`); `www` = proxied CNAME, 301 to apex via a zone Redirect Rule (query string kept); "Always Use HTTPS" on |

How the pieces fit (`wrangler.jsonc`):
- **Static assets** = the repo root, minus whatever `.assetsignore` lists (tooling, drafts, docs, `*.md`,
  personal PDFs except the two CVs, and the acting mp4s). `html_handling: auto-trailing-slash`, so
  `/acting` 307s to `/acting/`. `_redirects` keeps `/acting/cv.pdf` → the CV (301). `_headers` caches
  `acting/resources/web/*` for 30 days.
- **`worker/index.js`** only runs for requests that matched no asset:
  - `POST /api/form` handles both forms. It saves to **D1 `hk-forms`** (table `submissions`, schema in
    `worker/schema.sql`) and emails `OWNER_EMAIL` through **Resend** (secret `RESEND_API_KEY`, same key as
    `../ClientJobs/`; sender `hello@harrisonkeen.tech`; an enquiry's reply-to = the enquirer). It returns
    200 if either the save or the email worked. A filled honeypot gets a fake 200. A foreign `Origin` gets 403.
  - Acting videos (`acting/resources/**/*.mp4`) are over Cloudflare's 25 MiB per-asset limit, so they
    live in **R2 bucket `hk-media`** under the same key as their URL path. They are served with Range
    support so seeking works. **Adding or replacing an acting video means uploading it to R2 as well:**
    `npx wrangler r2 object put "hk-media/<path>" --file "<path>" --content-type video/mp4 --remote`.
  - `/googlef482c8a3045fc8bc.html` goes through the worker (`run_worker_first`) so Search Console
    gets a 200 at the exact `.html` path instead of the assets layer's 307.
  - Free-mockup uploads (`worker/mockup.js`, 2026-12-11): `/api/mockup/*` takes photos/videos/resumes from
    `/mockup/` into the **private R2 bucket `hk-mockups`** (binding `MOCKUPS`, keys `sub/<sid>/<n>-<name>`, 90-day
    lifecycle rule), records them in D1 table `mockup_submissions` (schema `worker/mockup.sql`; multipart videos
    in `mockup_uploads`) and emails him a private **files page** `/mockup/files/<sid>?k=<HMAC>` (noindex,
    `private, no-store`, 404 after 90 days). Links in are signed by the Reel Autopilot Worker with the shared secret
    **`MOCKUP_LINK_SECRET`** (`worker/mockup-link.js` is a byte-identical copy of
    `../ReelAutopilot/worker/src/mockup-link.js`; the cross-repo test vector keeps them in step). File types are
    sniffed from bytes (`worker/sniff.js`), caps are reserved before upload. A daily cron (`17 9 * * *`) emails
    day-old unfinished uploads ("they didn't press send"), retries failed emails and deletes rows past 90 days.
    Pull a submission's files: `bin/pull-mockup.sh '<files link>' <dir>`. Local check: `.dev.vars` (gitignored)
    holds a dev secret; `wrangler d1 execute hk-forms --local --file worker/mockup.sql`, then `wrangler dev`.
- Read submissions: `npx wrangler d1 execute hk-forms --remote --command "SELECT * FROM submissions ORDER BY id DESC LIMIT 20"`.
  Submissions from before 2026-11-20 are still in the Netlify dashboard (project `harmonious-fairy-6fafda` → Forms).
- Tests: `node --test test/*.mjs` (Node 22 won't take the bare `test/` folder).

The old Netlify project still exists, unused, as a fallback. Switching back = delete the Worker
custom domain and re-add the apex `A 75.2.60.5` (DNS only). `netlify.toml` stays only for that reason.
Its builds are **Stopped** (2026-12-14): left Git-linked, every push to `main` also ran a Netlify
production deploy (~15 credits each) and burned half the monthly free credits in two days. Switching
back also means Project configuration → Build & deploy → Build settings → Build status → Active.

## Architecture

### Pages
Nine standalone pages, each its own `index.html`:

- `index.html` — landing page, **"Sky Islands" hub** (live 2026-11-12, replaced the old headshot hero): one painted scene, paths fork to *Acting* (theatre, `/acting/`) and *Websites* (observatory, `/websites/`); WebGL depth parallax, floating words, balloons/birds/butterflies, click = zoom + colour glow, then navigate. Engine is inline; config + art live in `assets/home/` (`worlds.js`, `isles*.{jpg,png}`, `sprites/`). Design source and tools: `drafts/hk-home-g3-sky-islands/` (gitignored); `isles.jpg` is a 2x upscale, coordinates stay in 1376px space. Uses Google Fonts (Cinzel etc.), unlike the old convention below.
- `websites/index.html` — "Websites" page selling portfolio sites for actors (live 2026-11-12, conversion rework 2026-11-13): hero wall where every poster is a looping clip of a real client site + a calm centred pitch over it (problem headline, fix line, one button); "Now showing" player (no URLs) with thumbnail picker; three-question FAQ (details expanders); mono "spec sheet" price panel (**$149 USD all up** since 2026-12-16, was $119 USD from 2026-12-14, $99 USD from 2026-12-04, before that $129 CAD / $119 CAD; domain renewal shown as "about $13 USD a year"; a standard .com included, "price may vary for other custom domains") and the free-mockups-before-you-pay promise under it (reworded 2026-11-26: they see free mockup options, and pay only to go on to the real build) — the $99 up-front "coupon" was removed 2026-11-26; the Black Friday sale framing (2026-11-20) was removed 2026-12-04 — plain "pricing" panel, no sale tag; marquee contact form; floating pill; a fixed menu that slides in after the hero (same build as the acting page's, gold accent, scroll-spy underline). **One CTA label everywhere: "Build my site"** (hero, pill, offer, form button). Audience is actors, singers, performers and other creatives, not actors only. Stills in `websites/images/`, clips in `websites/media/` (`<slug>-s.mp4` 480w for the wall, `-l.mp4` 960w for the player, all exactly 5s, recorded from the live sites from the moment of load, with the still = the clip's last frame; on phones the hero wall is 2 posters a row × 8 rows, each exactly 16:9 (2026-12-12); on iOS every clip (wall + Now showing) plays as `<img src="….mp4">`, because a `<video>` there gets Firefox's pause/±10s/mute overlay (`?heroimg` forces that path in desktop WebKit). **Performance rules (2026-12-12, after lag + iPhone tab reloads):** the wall plays only while the hero is on screen (paused/taken off the page behind Now showing); clips have one keyframe, so never seek into them (start times are staggered instead); desktop wall posters play once, hold the finished site 5s, replay; darkening is a flat overlay, never a CSS `filter` on the clips; dust is a sprite stamped at 30fps; on iOS every Now showing showing needs its own never-used `?p=` URL (reused URLs don't rewind; `blob:` URLs leak memory in WebKit), with the next one preloaded via `new Image()` (not `fetch()`); `_headers` caches `websites/media/*` 30 days, so a re-recorded clip MUST get a new filename. How to re-record: `drafts/hk-websites-page-draft/capture/README.md`). The projector dust canvas is `z-index:0` — it must stay behind every section. Honours `prefers-reduced-motion` (stills, no dust). Google Fonts + CSS custom properties (own look, like `canvas/`). The form posts to the Worker's `/api/form` (`form-name="websites-enquiry"`, honeypot `bot-field`, fields `name`/`email`/`links`/`message` + hidden `source`: the `?r=<tag>` a reel's link carried, remembered in localStorage `hk-src`, else the referring host, else `direct`), posted by `fetch` to `/api/form`; "Message sent" shows only on a 2xx, otherwise an inline error. Submissions land in D1 `hk-forms` and are emailed to him (see Deployment). The live file is ahead of `drafts/hk-websites-page-draft/index.html` — edit the live file.
- `feedback/index.html` — client feedback + testimonial form (2026-11-14), **noindex and linked from no page**: clients reach it only from the go-live email sent by `../ClientJobs/` (a Cloudflare Worker), via `?c=<slug>&n=<First>&i=<Last initial>&s=<domain>`. Websites-page tokens and fonts, phone-first, 560px column. Worker form `form-name="client-feedback"`, honeypot `bot-field`, fields `client`/`site` (hidden, from the URL), `rating` (1–5, required), `loved`, `change`, then four optional price answers (**US$** since 2026-12-16, was C$; a hidden `price_currency=USD` field tags every answer from then on, so an answer without it is C$) (Van Westendorp / Hormozi price questions, 2026-11-15: `price_too_cheap`, `price_bargain`, `price_expensive`, `price_too_expensive`; labels are his four questions **verbatim** — never reword them; website only, not the domain; private, never published), `testimonial`, `display_name` (defaults to "<First> <Initial>., Actor"), `role`, `consent` (checkbox, **pre-ticked** — Harrison's call; copy names what it covers and how to withdraw). Last, `referrals` (textarea, added 2026-12-06; not required, but no "(optional)" tag — his call): "Name 2 people who would benefit from this service" — his wording verbatim; private, not covered by the consent line. URL params reach the DOM only through `textContent`/`.value`. Same fetch-to-`/api/form` submit as the Websites form; thank-you card only on a 2xx.
- `mockup/index.html` — free-mockup upload page (2026-12-11), **noindex, linked from no page**: people reach it from
  the "site" auto-reply's **Upload here** button (`?t=<signed link>`, valid 30 days). Websites-page tokens and fonts,
  phone-first, 560px column like `/feedback/`. Files upload the moment they're picked (XHR, one bar each, × withdraws
  one, videos over 95 MB go in 50 MB parts); "Send it over" only finalises. With no valid link it asks for their
  Instagram handle. **No price anywhere.** URL params reach the DOM only through `textContent`/`.value`. API and
  storage: see Deployment.
- `terms/index.html` + `privacy/index.html` — Terms of Service and Privacy Policy for Harrison Keen Websites
  (live 2026-12-14). Linked from the websites footer, a "By sending, you agree to my Privacy Policy" line under the
  enquiry form and the /mockup/ send button, and the Stripe invoice memo / onboarding email / renewal invoices
  ("By paying this invoice you agree to the terms at harrisonkeen.tech/terms"). Feedback-page tokens and fonts,
  680px reading column, relative `../privacy/`/`../terms/` cross-links. **His rules:** free mock-up first, then
  **no refunds once paid** (build, instalments, renewals); no business-name registration for now. Age to agree = the
  age of majority where the client lives (18 most of the US, 19 BC), not BC's 19 for everyone; younger clients' parent or
  guardian agrees and pays (section 2, carved out of governing law in section 15). When what the
  business collects or which services it uses changes (new form field, new tool, new AI vendor), update the
  Privacy Policy's lists and its date in the same change.
- `acting/index.html` — acting portfolio, **redesigned and live 2026-11-12**: B&W cover hero with camera flashes, Featured work posters, press timeline, Reels, Photos, Credits (three columns that end level), Socials, Casting & bookings. Own look like the home and Websites pages (Google Fonts, CSS custom properties), so the shared `acting/`+`tech/` styling notes below now describe `tech/` only. **Generated file — don't hand-edit:** the source is `drafts/hk-acting-draft-3/` (`index.html` + `shared.js`, gitignored); change it there, then run `python3 drafts/hk-acting-draft-3/build_live.py`, which inlines the script, swaps in live paths and drops the mockup panel. Images it loads are in `acting/resources/web/`. The old page is in git history before this date.
- `tech/index.html` — tech/dev portfolio (364 lines). **Hidden since 2026-10-14**: unlinked from the homepage and acting nav, `noindex`, but still served at `/tech`. Saffra Scripts is likewise unlinked from the homepage. Don't re-link either without being asked.
- `canvas/index.html` — standalone Canvas LMS showcase (512 lines, 1.5 MB), kept as a historical portfolio piece; linked only from the (hidden) tech page

### Styling conventions
`acting/` and `tech/` share one design language — keep them consistent (the home and Websites pages have their own looks, see Pages):
- Dark theme: background `#0a0a14` (`#0d0d1a` on acting), purple/pink accents `#8b5cf6`, `#c084fc`, `#ec4899`
- System font stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`) — no webfonts
- Fluid sizing via `clamp()`/`vw` — hero photos, reel heights and the clip stage all scale with the window rather than sitting at fixed px
- Acting sections centre in a 1200px column via `padding: … max(60px, calc((100% - 1200px) / 2))`; breakpoints at 1000px (tablet: reels stack, 2-col credits/gallery), 760px (hero stacks — three photos need ~700px side by side) and 640px (phone)
- Glow blobs: absolutely positioned divs with `filter: blur()` for ambient lighting
- Gradient text via `-webkit-background-clip: text`
- Literal hex values throughout, **no CSS custom properties** — a colour change means find-and-replace across the file

**Design review lens:** the advisory "Craft principles" in
`../Portfolio Sites/docs/design.md` apply here too. They cover the mirror-test copy, keeping the
accent for clickable things only (60-30-10), front/middle/back depth, motion with a job plus
`prefers-reduced-motion`, and a free sample before the ask. Known gaps as of 2026-11-09: no page
here honours reduced motion yet, and the purple/pink gradient sits on headings and text as well
as on buttons, so the buttons don't stand out.

`canvas/index.html` is deliberately the odd one out: light cream/paper theme, `:root` custom properties, Google Fonts ("Instrument Serif" + "DM Sans"). Keep it visually independent of the other three.

### JavaScript
Small inline IIFEs, no libraries. Both are progressive enhancements — the pages remain usable if they fail:
- `index.html:139` — hero canvas effects: mouse-repelling particle field (`#particle-canvas`), pink→purple cursor trail (`#star-canvas`), handwriting cursor (`#hw-cursor` / `#hw-text`)
- `acting/index.html:793` — video carousel; arrows/dots scroll the CSS scroll-snap track and pause off-screen videos. Without JS the track still scrolls natively.

### Assets
- `HARRISON.jpeg` — hero headshot (1.9 MB, referenced by relative path)
- `acting/HarrisonKeen_ActingCV.pdf` — the acting CV behind *Download CV* (`/acting/cv.pdf` 301s to it via `_redirects`); `harrison_keen_resume.pdf` at the root backs the tech page's Resume link
- `acting/resources/` — 357 MB of headshots, showreels, and clips
- `acting/resources/web/` + `HARRISON-web.jpg` — **what the pages actually load.** Progressive JPEGs resized from the originals (hero 720w, gallery 900w, reel posters 1280w; ~25–200 KB each vs up to 12 MB). The originals stay in the repo but are no longer referenced. Adding or replacing a photo means generating a web copy (Pillow lives in `../Expenses/receipt-agent/venv`; `ImageOps.exif_transpose`, `quality=82, progressive=True`) under a **new filename**, because `_headers` caches `web/*` for 30 days.
- Reels have no `autoplay` attribute: they carry `class="reel-autoplay"`, `preload="none"` and a poster, and a small script plays them only after `window.load` and while on screen, so the 57 MB of reel video doesn't compete with the hero photos.

- `favicon.ico` / `favicon.png` (192) / `apple-touch-icon.png` (180) — **gold "HK" initials on dark plum** (Georgia Bold, `#1b1024` / `rgb(255,196,92)`), linked from all five pages with `?v=2`; this is what Google shows beside the search result. Replaced the headshot crop 2026-11-13 — he does not want his face as the tab icon. Bump the `?v=` when the icon changes (the acting links live in `drafts/hk-acting-draft-3/build_live.py`).
- `googlef482c8a3045fc8bc.html` — Google Search Console ownership file for the `https://harrisonkeen.tech/` property. **Never delete it** — removing it unverifies the property.

**`.gitignore` excludes `*.pdf` except those two.** Any other résumé or cover-letter PDF is deliberately kept off GitHub, so don't add it or write page links that assume it exists.

## Gotchas

**Video is committed straight to git — no LFS.** The checkout is ~790 MB, `.git` alone is 433 MB. Consequences before you touch `acting/resources/`:

- `presidential-rally.mp4` is **93.6 MB against GitHub's 100 MB hard per-file limit**. A slightly larger re-export will be rejected at push time, after the commit exists — compress before committing, not after.
- History already carries duplicate copies of both showreels from earlier replacements. Every swap of a reel adds the new file's full size to history permanently; deleting it later does not shrink the repo.
- If reels grow much further, the fix is Git LFS or moving video to external hosting — not another in-place replacement.

**`docs/` is listed in `.gitignore` but `docs/acting-redesign-spec.md` is tracked anyway** (committed before the ignore rule). Git keeps honouring the existing tracking, so edits to that file *do* show up in `git status`; new files in `docs/` do not.

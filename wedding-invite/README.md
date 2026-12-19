# Anand & Sandhyarani — Royal wedding invitation website

Live: https://anand-weds-sandhyarani.vercel.app

A single-file, English-language royal Indian Buddhist wedding invitation: palace-door opening, maroon velvet and gold foil, Mughal arches, a turning mandala, a Sanchi stupa venue illustration, countdown, events, venue links and a WhatsApp RSVP.

| File | Purpose |
|---|---|
| `index.html` | The whole website (HTML + CSS + JS). All wedding details live in the `CONFIG` block near the bottom. |
| `og-image.jpg` | 1200×630 picture shown in WhatsApp / Facebook link previews. |

## Details used (from the printed card)

- Wedding: **Tuesday 5 January 2027, 6:15 PM** (card: मंगळवार दि. ०५/०१/२७, सायंकाळी ६ वा. १५ मि.)
- Haldi: **Monday 4 January 2027, 7:00 PM**, at the residence (card: सोमवार दि. ०४/०१/२७)
- Bhojan: 7:00 PM to 10:00 PM (the card prints no date or place for it)
- Venue: ईगल लॉन्स, स. नं. ५४, कोंढवा बुद्रुक, बधे नगर, खडी मशीन चौक, पुणे

## Publish free on Vercel (recommended)

1. Sign in at https://vercel.com with your GitHub account.
2. **Add New → Project → Import** this repository.
3. Set **Root Directory** to `wedding-invite`. Framework preset: **Other**. No build command.
4. Click **Deploy**. You get a link like `https://<project-name>.vercel.app`.
   Rename the project (Settings → General) to choose the subdomain, e.g. `anand-weds-sandhyarani`.
5. Every later commit to the connected branch redeploys automatically.

## Or: Netlify Drop (no account setup, about 1 minute)

1. Open https://app.netlify.com/drop
2. Drag the whole `wedding-invite` folder onto the page.
3. Netlify gives you a `https://<random-name>.netlify.app` link; rename it under Site settings.

## After deploying (important for WhatsApp previews)

In `index.html`, replace these two values with your **full** link:

```html
<meta property="og:image" content="https://YOUR-SITE.vercel.app/og-image.jpg">
<meta property="og:url"   content="https://YOUR-SITE.vercel.app/">
```

WhatsApp only shows the picture when `og:image` is an absolute `https://` URL.
WhatsApp caches previews, so test with a fresh link (e.g. add `?v=2` at the end).

## Editing checklist (all in `CONFIG`)

- `rsvpWhatsApp`: family phone number with country code, digits only (e.g. `9198XXXXXXXX`), so RSVPs reach you directly.
- `venue.mapsUrl`: paste the exact Google Maps share link of Eagle Lawns.
- `musicSrc`: optional MP3 next to `index.html` (use music you have the rights to). Empty = built-in synthesised bansuri + tanpura.
- `musicOnOpen`: set to `false` if music should not start when guests open the doors.
- `events[].dress`: add a dress code if the family decides one.
- `vinit` / `swagat`: the card's family lists continue beyond the photo; add the remaining names.

# Put the new Services page live (WordPress + Elementor)

File: `services-block.html` (header and footer are NOT in it, so your theme's real ones stay).

## 1. Prepare the photos (10 min)
You need 9 images. Suggested size: **1600px wide, JPG, under 250 KB each** (use squoosh.app or TinyPNG).

| Slot (in the code) | What to use | Shape |
|---|---|---|
| `--img-hero` | Doctor consulting a patient | portrait-ish, 1000x1100 |
| `--img-rfa` | Cooled RFA procedure / C-arm room | landscape |
| `--img-prp`, `--img-pldd`, `--img-nerve`, `--img-trigger`, `--img-trigem`, `--img-perineural` | One real photo per procedure (or the doctor performing it) | landscape 16:10 |
| `--img-clinic` | Wide shot of clinic / reception | wide landscape |

Use the clinic's own photos where possible. Patient photos need written consent. If you use stock photos, use licensed ones.

## 2. Upload to WordPress
1. WP Admin → **Media → Add New** → drag all 9 images in.
2. Click each image → copy **File URL** (e.g. `https://yoursite.com/wp-content/uploads/2025/06/prp.jpg`).

## 3. Add the page
1. **Pages → Services → Edit with Elementor** (or create a new page named Services).
2. Page Settings (gear, bottom-left) → **Layout: Elementor Full Width** (or "Elementor Canvas" only if you want to lose the header, so use *Full Width*).
3. Add a **Container/Section** → set it to **Full Width** and remove its padding (Advanced → Padding 0). Otherwise the theme boxes the design in.
4. Drag an **HTML** widget into it, paste the entire contents of `services-block.html`.
5. In the pasted code, replace the 9 `https://YOUR-SITE.com/...` URLs at the top with your Media Library URLs. Nothing else needs editing.
6. **Update/Publish**.

(No Elementor? Gutenberg: add a **Custom HTML** block, paste, publish. Classic theme: set the page template to Full Width if your theme offers it.)

## 4. Check it
- View on phone + desktop. If the design looks narrow, step 3's Full Width setting is missing.
- If a photo does not show, a teal gradient with a plus sign appears instead: the URL is wrong (check it opens in the browser, and uses `https`).
- Clear caches (WP Rocket / LiteSpeed / Cloudflare) if you do not see the changes.
- Menu "Services" link and header/footer come from the theme, so nothing to do.

## 5. Things you may want to change
- Phone / WhatsApp number: search for `919347164263`.
- Wording: edit the text inside the HTML widget directly.
- The "Book a Call" popup is part of the theme, so the buttons here call the clinic directly. If you want them to open the popup, give me the popup's trigger link (Elementor popup ID) and I will wire it.
- Medical claims: the text keeps the original cautious wording (Emerging / Investigational). Have the doctor approve before publishing.

## Option: editable by the client later
In Elementor you can re-create sections as native widgets later. This pasted block is the fastest route; text edits are made inside the HTML widget.

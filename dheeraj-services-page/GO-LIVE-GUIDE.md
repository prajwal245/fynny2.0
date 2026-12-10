# Put the new Services page live (Elementor, Royal Elementor Kit theme)

`services-block.html` is the whole Services section (hero to CTA). The theme's own header and footer stay as they are.
All images are the clinic's own files already in your Media Library (doctor photo, procedure room, clinic interiors, Coolief, PLDD, knee-injection images, and your existing condition icons). **There is nothing to replace.**

## Publish (5 minutes)
1. **Back up first:** WP Admin → Pages → Services (`/services-2/`) → Elementor → menu (☰) → *Save as Template*, or duplicate the page and work on the copy.
2. Open the Services page in Elementor. Delete the old sections (or hide them) so only your header/footer remain.
3. Add a **Container** → set **Content Width: Full Width**, **Padding: 0** (Layout and Advanced tabs). Without this, Elementor boxes the design in.
4. Drag an **HTML** widget into the container and paste the entire contents of `services-block.html`.
5. Page Settings (gear, bottom-left) → Layout: **Elementor Full Width** or Default, and hide the page title if shown.
6. **Update**. Clear caches (Elementor → Tools → Regenerate CSS, plus your cache plugin / Cloudflare).

## Check
- Desktop, tablet and phone (Elementor responsive buttons at the bottom).
- Hero doctor photo, 3 procedure photos, wellness lounge photo, 4 clinic photos all show.
- FAQ items open/close. Buttons go to `/contact/`, call `+91 934 716 4263`, and WhatsApp.
- The theme's "Book Appointment" popup stays in the header, unchanged.

## What was matched to your site
- Fonts Poppins (headings) and Montserrat (body), already loaded by your theme.
- Cyan `#00CAE0` buttons, navy `#153D77` (from the logo), light-blue hero.
- All copy is taken from the live Services page (conditions, 8 procedures, wellness, Why Choose Us, FAQ). Two things were added: short descriptions for the wellness therapies (kept cautious, with *Emerging* / *Investigational* labels) and a short "Where your care happens" photo section.
- A FAQPage structured-data block is included for Google. If you use a plugin that already outputs FAQ schema for this page, delete the final `<script type="application/ld+json">` line.

## Tips
- Edit wording directly in the HTML widget.
- Swap a photo: change the `src="…"` URL in the HTML to another Media Library URL.
- Images load from your own site, so don't delete those files from Media.
- Please have Dr. Dheeraj approve the medical wording before publishing.

---
name: Resvg WebP rendering limitation
description: @resvg/resvg-js silently ignores data:image/webp URIs in SVG <image> elements
---

`@resvg/resvg-js` only renders PNG and JPEG data URIs in SVG `<image>` elements; it silently skips `data:image/webp;base64,...`, leaving whatever background sits underneath (such as an empty dark avatar circle) while also suppressing any null-avatar fallback.

**Why:** Advertising `image/webp` in the `Accept` header caused CDNs like DexScreener (`format=auto`) to serve WebP images, which passed validation and rendered blank black circles on the PnL card.

**How to apply:** When fetching remote images for Resvg-rendered SVGs, send `Accept: image/png,image/jpeg`, rewrite CDN `format=auto`/`webp` query params to `format=png`, and reject `image/webp` responses so fallback sources or initials render instead.

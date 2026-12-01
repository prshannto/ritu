# Animated ASCII Portrait

A glowing, interactive, mobile-responsive **Animated ASCII / Dot-Matrix Portrait** website built with HTML5 Canvas, CSS, and Vanilla JavaScript. Drop as many photos as you want into `images/` and it automatically transitions between them every **4 seconds** with smooth ASCII morph effects.

## Adding Photos (As Many As You Want)

1. Put any number of photos (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`) into the `images/` folder.
2. When deploying to **Vercel**, `vercel.json` automatically runs `node sync-images.mjs` on every push — so every photo in `images/` is mapped automatically with zero manual steps.
3. For local preview, run `./update-images.sh` (or `./start.sh`, which syncs automatically).

### Optional: Customize Title, Captions & Timing

Edit `images/manifest.json` to customize the header text, timing, or add per-photo romantic captions:

```json
{
  "title": "Every Pixel Is You",
  "subtitle": "Made with code & a whole lot of love",
  "intervalMs": 4000,
  "images": [
    { "src": "photo1.jpg", "caption": "My favorite smile" },
    { "src": "photo2.jpg", "caption": "Still my best day" },
    "photo3.jpg",
    "photo4.jpg"
  ]
}
```

## Preview Locally

```bash
./start.sh
```
Open `http://localhost:4173` on your browser.

## Deploy on Vercel & Share

1. Push your photos + changes to GitHub (`git@github.com:prshannto/ritu.git`).
2. Import the repository at [vercel.com/new](https://vercel.com/new) and click **Deploy**.
3. Every time you add new images to `images/` and `git push`, Vercel automatically rebuilds the image map and updates your live link.

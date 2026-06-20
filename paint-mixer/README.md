# PaintMix 🎨

A phone-friendly web app that helps you mix the exact paint color you need from
the paints you actually own. Upload the art/photo you're painting, eyedrop a
target color, and get a recipe — *how many parts of each of your paints* to
combine to reach it.

Built for the part of painting that exhausts beginners the fastest: color mixing.

## What it does

1. **My Paints** — Photograph swatches of every paint you own, brushed out *in
   the light you'll paint in*. Tap each swatch to teach the app its real-world
   color and give it a name. Your palette is saved on your device.
2. **Target** — Upload your reference image and eyedrop the color you want
   (with a magnifier loupe for precision).
3. **Mix** — Get ranked recipes showing the parts/percentages of each paint,
   a side-by-side target-vs-predicted swatch, and a match-quality rating.

## How the color math works

- Paint mixing is **subtractive**, not like mixing light. PaintMix models it
  with **single-constant Kubelka–Munk theory**: each paint color is converted
  to a K/S (absorption/scatter) value, mixes combine linearly in K/S space
  weighted by concentration, then convert back to a visible color.
- Candidate mixes are matched to your target in the perceptual **CIELAB** space
  using the **CIEDE2000** color-difference metric (ΔE).
- A projected-gradient optimizer over the probability simplex (with random
  restarts) searches paint combinations of 2–4 colors and returns the best few.

ΔE rating: `< 2` excellent · `< 5` very close · `< 10` close (tweak by eye) ·
otherwise approximate.

> It's guidance to get you ~90% of the way there fast. Trust your eyes for the
> final nudge — and remember a swatch dries slightly different than it looks wet.

## Run it

It's a static, dependency-free PWA. Any static host works.

**Locally:**
```bash
cd paint-mixer
python3 -m http.server 8000
# open http://localhost:8000 on your computer,
# or http://<your-computer-ip>:8000 on your phone (same Wi-Fi)
```

**GitHub Pages:** enable Pages for this repo, then visit
`https://<user>.github.io/<repo>/paint-mixer/`.

**On your phone:** open the URL, then *Share → Add to Home Screen*. It installs
as a standalone app and works offline after the first load.

## Tips for accuracy

- Brush real strokes (not thin washes) and let them dry before photographing.
- Shoot in consistent, even light — the same light you'll paint under.
- Always include your **white** and a **dark** (black or burnt umber); they do
  most of the heavy lifting in value and they make matches far more accurate.
- Avoid glare/specular highlights on the swatches when sampling.

## Files

| File | Purpose |
|------|---------|
| `index.html` | App shell & UI |
| `style.css` | Mobile-first styling |
| `app.js` | Color math, eyedropper, KM mixing solver |
| `manifest.json`, `sw.js` | PWA install + offline support |
| `icons/` | App icons |

No backend, no accounts, no data leaves your device.

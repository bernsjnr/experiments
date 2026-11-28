# Shrink

Video compressor that runs in your phone's browser. Installable as a home-screen app. Nothing is uploaded; encoding happens on-device with the hardware H.264 encoder (WebCodecs, via [Mediabunny](https://mediabunny.dev), vendored in this folder).

## Use on your phone
It must be served over HTTPS (or localhost) for WebCodecs and the install prompt to work.

- **GitHub Pages:** push this folder, enable Pages for the branch, open the URL on your phone.
- **Any static host** (Netlify, Cloudflare Pages, Vercel): point it at `video-compressor/`.
- **Local test:** `python3 -m http.server 8000` in this folder, open `http://localhost:8000`.

Then: Share/Menu > **Add to Home Screen**. After the first load it works offline.

## Presets
| Preset | Max size | Video bitrate |
|---|---|---|
| Light | 1080p | 6 Mbps |
| Balanced | 720p | 2.5 Mbps |
| Small | 480p | 1 Mbps |

Bitrate is capped to the source's own bitrate, and nothing is upscaled. Edit `PRESETS` in `app.js` to tune.

## Support
Chrome / Edge on Android, Safari 17+ on iPhone, desktop Chrome / Edge / Safari. Output is MP4 (H.264 + AAC where the device has an AAC encoder).

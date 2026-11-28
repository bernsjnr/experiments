# vget

Small CLI for downloading video or audio from most sites (YouTube, Vimeo, X, Instagram, TikTok, news sites, and the 1000+ others yt-dlp supports). Needs Python 3.9+ and ffmpeg.

```bash
pip install -r requirements.txt
python vget.py "https://example.com/watch?v=..."
```

Common use:

```bash
python vget.py URL -q 1080            # cap at 1080p
python vget.py URL -a                 # mp3 only
python vget.py URL -a --audio-format m4a
python vget.py URL -p                 # whole playlist
python vget.py URL -s en              # with English subs
python vget.py URL --list             # show formats
python vget.py URL --cookies-from chrome   # login-gated videos you can already watch
```

Files land in `./downloads`. Change with `-o`.

Only download what you have the right to: your own content, public domain, or where the site's terms allow it. DRM-protected streams (Netflix, Disney+ etc.) won't work and this doesn't try to bypass them.

Sites change often. If one breaks, `pip install -U yt-dlp` fixes it most of the time.

# Grab

Paste a link, get the video. Same look as Shrink, but it needs a small server because browsers can't fetch from other sites directly.

```bash
pip install -r requirements.txt   # plus ffmpeg on your PATH
python server.py
```

Open http://localhost:8787. To use it from your phone on the same wifi:

```bash
GRAB_TOKEN=pickapasscode python server.py --host 0.0.0.0
```

Then open `http://<your-computer-ip>:8787` on the phone and Add to Home Screen. Away from home, run it on a home server or small VPS behind HTTPS (and keep the passcode on).

- Presets: best, 1080p, 720p, audio only (MP3). Playlists are ignored, single video only.
- Login-gated videos you can already watch: `GRAB_COOKIES_FROM=chrome python server.py`.
- Finished files live in a temp folder on the server and are deleted after an hour.
- DRM streams won't work. Only grab what you have the right to.
- When a site breaks: `pip install -U yt-dlp`.

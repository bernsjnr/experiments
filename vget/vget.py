#!/usr/bin/env python3
"""vget: download video or audio from almost any site (built on yt-dlp)."""
import argparse
import sys

try:
    import yt_dlp
except ImportError:
    sys.exit("yt-dlp is missing. Run: pip install -r requirements.txt")

QUALITIES = {
    "best": "bv*+ba/b",
    "2160": "bv*[height<=2160]+ba/b[height<=2160]",
    "1440": "bv*[height<=1440]+ba/b[height<=1440]",
    "1080": "bv*[height<=1080]+ba/b[height<=1080]",
    "720": "bv*[height<=720]+ba/b[height<=720]",
    "480": "bv*[height<=480]+ba/b[height<=480]",
}


def build_opts(a):
    o = {
        "outtmpl": f"{a.output}/%(title).150B [%(id)s].%(ext)s",
        "noplaylist": not a.playlist,
        "merge_output_format": a.format,
        "restrictfilenames": False,
        "quiet": a.quiet,
        "no_warnings": a.quiet,
        "retries": 10,
        "fragment_retries": 10,
        "continuedl": True,
    }
    if a.audio:
        o["format"] = "ba/b"
        o["postprocessors"] = [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": a.audio_format,
            "preferredquality": "0",
        }]
    else:
        o["format"] = QUALITIES[a.quality]
    if a.subs:
        o.update(writesubtitles=True, writeautomaticsub=True,
                 subtitleslangs=[s.strip() for s in a.subs.split(",")])
    if a.cookies_from:
        o["cookiesfrombrowser"] = (a.cookies_from,)
    if a.cookies:
        o["cookiefile"] = a.cookies
    if a.proxy:
        o["proxy"] = a.proxy
    if a.limit:
        o["ratelimit"] = a.limit
    return o


def main():
    p = argparse.ArgumentParser(prog="vget", description=__doc__)
    p.add_argument("urls", nargs="+", help="page URL(s) containing a video")
    p.add_argument("-o", "--output", default="downloads", help="output folder (default: downloads)")
    p.add_argument("-q", "--quality", choices=QUALITIES, default="best", help="max resolution")
    p.add_argument("-f", "--format", default="mp4", help="container for merged video (mp4, mkv, webm)")
    p.add_argument("-a", "--audio", action="store_true", help="audio only")
    p.add_argument("--audio-format", default="mp3", help="mp3, m4a, opus, flac, wav")
    p.add_argument("-p", "--playlist", action="store_true", help="download whole playlist if URL is one")
    p.add_argument("-s", "--subs", metavar="LANGS", help="grab subtitles, e.g. en,es")
    p.add_argument("--cookies-from", metavar="BROWSER", help="use your browser's login, e.g. chrome, firefox")
    p.add_argument("--cookies", metavar="FILE", help="Netscape cookies.txt")
    p.add_argument("--proxy", help="e.g. socks5://127.0.0.1:1080")
    p.add_argument("--limit", type=int, metavar="BYTES/S", help="rate limit")
    p.add_argument("--list", action="store_true", help="list available formats and exit")
    p.add_argument("--quiet", action="store_true")
    a = p.parse_args()

    opts = build_opts(a)
    if a.list:
        opts["listformats"] = True
        opts["skip_download"] = True

    failed = 0
    with yt_dlp.YoutubeDL(opts) as ydl:
        for url in a.urls:
            try:
                ydl.download([url])
            except yt_dlp.utils.DownloadError as e:
                failed += 1
                print(f"failed: {url}\n  {e}", file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()

import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

import instaloader


def fail(message):
    print(message, file=sys.stderr)
    return 1


def main():
    metadata_only = len(sys.argv) == 3 and sys.argv[1] == "--metadata"
    if metadata_only:
        reel_url = sys.argv[2]
        target_path = None
    elif len(sys.argv) == 3:
        reel_url = sys.argv[1]
        target_path = Path(sys.argv[2]).resolve()
    else:
        return fail("Usage: instagram_reels.py [--metadata] <reel_url> [target_mp4_path]")

    match = re.search(r"/reel/([^/?#]+)/?", reel_url)
    if not match:
        return fail("Invalid Instagram Reel URL.")

    shortcode = match.group(1)
    if target_path:
        target_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="ig-reel-") as temp_dir:
        loader = instaloader.Instaloader(
            dirname_pattern=temp_dir,
            save_metadata=False,
            download_comments=False,
            download_video_thumbnails=False,
            compress_json=False,
            quiet=True,
        )

        username = os.getenv("IG_USERNAME")
        password = os.getenv("IG_PASSWORD")
        if username and password:
            loader.login(username, password)

        post = instaloader.Post.from_shortcode(loader.context, shortcode)
        if not post.is_video:
            return fail("That Instagram post is not a video Reel.")

        caption = post.caption or ""
        owner_username = post.owner_username or ""

        if not metadata_only:
            loader.download_post(post, target="")
            videos = sorted(Path(temp_dir).glob("*.mp4"), key=lambda path: path.stat().st_mtime)
            if not videos:
                return fail("No video file was downloaded for that Reel.")

            shutil.move(str(videos[-1]), str(target_path))

    print(json.dumps({
        "targetPath": str(target_path) if target_path else None,
        "caption": caption,
        "ownerUsername": owner_username,
    }))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        raise SystemExit(fail(str(error)))

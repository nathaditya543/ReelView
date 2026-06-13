# ReelView

ReelView is a small full-stack app for submitting public reel-style video links, downloading media through the backend when the source allows it, and playing the saved copy in the browser.

## Run

Install the Python provider dependency once:

```powershell
python -m pip install -r requirements.txt
```

Set Instagram credentials in `.env` if your public Reel downloads need login:

```text
IG_USERNAME=your_username
IG_PASSWORD=your_password
PYTHON_BIN=python
```

```powershell
npm start
```

Then open:

```text
http://localhost:4173
```

## Provider behavior

- Direct public media URLs ending in `.mp4`, `.webm`, `.mov`, or `.m4v` are downloaded and served from the local backend.
- Instagram Reel URLs are downloaded through `providers/instagram_reels.py`, which uses `instaloader`. Credentials are read from `.env` and are not committed.

Use this only for public Reels you have permission to download.

## Local cache

Downloaded video files are stored in `downloads/`. Queue metadata is stored in `data/reels.json`.

Ready downloads are cached for 24 hours. Expired downloads are removed from both local storage and the queue when the server starts and then once per hour while it is running. You can also remove a reel manually from the queue, which deletes its stored video file immediately.

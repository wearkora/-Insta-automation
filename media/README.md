# WearKora Instagram media folders

Place assets here before Graph publishing:

| Folder | Use |
| --- | --- |
| `content/` | Catalog / campaign stills (PNG/JPEG/WebP; converted to JPEG for IG) |
| `worn/` | On-body / fit photos (preferred for carousels) |
| `video/` | Reel sources (MP4/MOV; prepared to H.264 + AAC) |
| `prepared/` | Auto-generated IG-ready outputs (gitignored) |

Instagram Graph still requires a **public HTTPS URL** for `image_url` / `video_url` (or resumable upload for local video). Set `IG_MEDIA_PUBLIC_BASE_URL` so local files under this tree map to fetchable URLs.

Dry-run (default):

```bash
node scripts/ig-publish-media.js --format=image --dry-run
node scripts/ig-publish-media.js --format=reel --dry-run
node scripts/ig-publish-media.js --format=carousel --dry-run
```

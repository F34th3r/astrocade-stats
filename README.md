# Astrocade stats collector

Collects public play counts from astrocade.com on a schedule with GitHub Actions:

- every 30 minutes: the category charts and one creator's games
- every 2 hours: all public games of every creator

Each run stores one gzip JSON-lines file in the `data` release (kept for 10 days).

## Access codes

The dashboard (https://f34th3r.github.io/astrocade-stats/) is locked. Its data is encrypted on
every build; only a valid access code opens it. Codes are created from Claude with `/access --60`
(minutes), or by hand:

    python3 -m tracker.access grant --minutes 60 --label "for Max"
    python3 -m tracker.access list
    python3 -m tracker.access revoke <id>

then commit and push `access/grants/`. The push rebuilds the website in 1-2 minutes. Expired codes
are removed by the next build. Everything this repo publishes (website data, raw files in the
"data" release, database backup and cache) is encrypted with keys derived from the `DATA_KEY`
secret, so reading or copying the repo gives no data. Details: `tracker/access.py`.

Your PC tracker reads the encrypted raw files when `data/pc_key.txt` holds the value of the `PC_KEY`
secret (a key you chose; the workflow encrypts the raw files with it).

## Astro Squad

`squad/` is a second website, public and without a code: https://f34th3r.github.io/astrocade-stats/squad/
It follows the creators in `squad/config.json`. Every run of the workflow writes their history
(`squad/build.py`), and the page itself asks Astrocade for live numbers once a minute. Only public
numbers of those creators may go into it, and nothing about individual players.

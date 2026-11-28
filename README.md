# Astrocade stats collector

Collects public play counts from astrocade.com on a schedule with GitHub Actions:

- every 30 minutes: the category charts and one creator's games
- every 2 hours: all public games of every creator

Each run stores one gzip JSON-lines file in the `data` release (kept for 10 days).

#!/bin/sh
# Overnight transcription: newest Dalyot episodes first, then the rabbi's. Stops itself after 7 hours. Safe to re-run (finished episodes are cached).
cd "$(dirname "$0")/.."
timeout 7h sh -c 'python3 tools/build_index.py --show dalyot --no-captions --limit 12; python3 tools/build_index.py --show abraham --no-captions --limit 12'

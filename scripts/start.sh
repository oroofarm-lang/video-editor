#!/bin/bash
# Start the editor and open it in the browser. Checks for updates first.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/update.sh || echo "בדיקת העדכון נכשלה. ממשיכים עם הגרסה הקיימת."
scripts/setup.sh
url="$(.venv/bin/python -B installer/start.py)"
open "$url"
printf '\nהעורך פתוח בדפדפן בכתובת %s\nאפשר לסגור את החלון הזה.\n' "$url"

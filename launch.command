#!/bin/zsh
set -eu
cd -- "${0:A:h}"
url=http://127.0.0.1:7867
if ! curl --silent --fail --max-time 2 "$url/api/settings" >/dev/null; then
  nohup .venv/bin/python app.py >>server.log 2>&1 </dev/null &
  server=$!
  for attempt in {1..100}; do
    curl --silent --fail --max-time 2 "$url/api/settings" >/dev/null && break
    if ! kill -0 "$server" 2>/dev/null; then
      tail -15 server.log
      echo 'השרת לא עלה. הפרטים מופיעים בקובץ server.log.'
      exit 1
    fi
    sleep .3
  done
fi
if ! curl --silent --fail --max-time 2 "$url/api/settings" >/dev/null; then
  echo 'השרת עדיין לא זמין. הפרטים מופיעים בקובץ server.log.'
  exit 1
fi
open "$url"
